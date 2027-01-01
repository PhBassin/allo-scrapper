import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import path from 'path';
import { fileURLToPath } from 'url';
import { Registry, collectDefaultMetrics } from 'prom-client';
import { createHash, timingSafeEqual } from 'crypto';
import cookieParser from 'cookie-parser';
import fs from 'fs';

import { getAuthCorsDelegate, getCorsOptions } from './utils/cors-config.js';
import { parseTrustProxy, warnOnceOnUntrustedForwardedFor } from './utils/trust-proxy.js';
import { logger } from './utils/logger.js';
import { generalLimiter, healthCheckLimiter } from './middleware/rate-limit.js';
import { requireAuth } from './middleware/auth.js';
import { generateThemeCSS } from './services/theme-generator.js';
import { errorHandler } from './middleware/error-handler.js';
import type { DB } from './db/index.js';

// Import routes
import moviesRouter from './routes/movies.js';
import theatersRouter from './routes/theaters.js';
import scraperRouter from './routes/scraper.js';
import scraperSchedulesRouter from './routes/scraper-schedules.js';
import reportsRouter from './routes/reports.js';
import authRouter from './routes/auth.js';
import settingsRouter from './routes/settings.js';
import usersRouter from './routes/users.js';
import systemRouter from './routes/system.js';
import rolesRouter from './routes/roles.js';
import rateLimitsRouter from './routes/admin/rate-limits.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ---------------------------------------------------------------------------
// Prometheus registry for the backend
// ---------------------------------------------------------------------------
const serverRegistry = new Registry();
collectDefaultMetrics({ register: serverRegistry, prefix: 'ics_web_' });

/**
 * Double-submit check: true when the CSRF cookie and header hold the same
 * non-empty string, compared in constant time.
 *
 * timingSafeEqual throws on different lengths, so non-strings (e.g. a cookie
 * that cookie-parser decoded from JSON) and length mismatches are rejected
 * first. Empty strings are rejected too: two of them would compare equal.
 */
function csrfTokensEqual(cookieToken: unknown, headerToken: unknown): boolean {
  if (typeof cookieToken !== 'string' || typeof headerToken !== 'string') return false;
  if (!cookieToken || !headerToken) return false;
  const cookieBuf = Buffer.from(cookieToken);
  const headerBuf = Buffer.from(headerToken);
  return cookieBuf.length === headerBuf.length && timingSafeEqual(cookieBuf, headerBuf);
}

export function createApp() {
  const app = express();

  // Which proxies may set X-Forwarded-For: req.ip keys every IP-based rate limiter
  const trustProxy = parseTrustProxy(process.env.TRUST_PROXY);
  app.set('trust proxy', trustProxy);
  if (trustProxy === false) app.use(warnOnceOnUntrustedForwardedFor());

  // Middleware
  // Security: Helmet with strict CSP (no unsafe-inline/unsafe-eval in script-src)
  // Note: style-src keeps unsafe-inline for React inline styles in 3 components
  // (ScrapeProgress, ColorPicker, FontSelector use dynamic inline styles)
  // HSTS + upgradeInsecureRequests are production-only (behind an HTTPS reverse proxy).
  const isProduction = process.env.NODE_ENV === 'production';
  app.use(helmet({
      strictTransportSecurity: isProduction,
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"], // Removed unsafe-inline and unsafe-eval
          styleSrc: ["'self'", "'unsafe-inline'"], // Keep for React inline styles
          styleSrcElem: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
          imgSrc: ["'self'", "data:", "https://*.acsta.net", "https://*.allocine.fr"],
          connectSrc: ["'self'"],
          fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
          objectSrc: ["'none'"], // Prevent Flash/Java applets
          baseUri: ["'self'"], // Prevent <base> tag injection
          formAction: ["'self'"], // Restrict form submissions
          frameAncestors: ["'none'"], // Prevent clickjacking (like X-Frame-Options)
          upgradeInsecureRequests: isProduction ? [] : null,
        },
      },
    })
  );
  app.use(morgan('combined'));
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.use(cookieParser());

  // CSRF protection: double-submit cookie pattern, inline for CodeQL.
  // CodeQL's js/missing-token-validation flags cookieParser() unless a
  // middleware passes req.cookies.csrf_token, unchanged, to an equality test
  // or to a call whose name contains check/verify/valid/equal. So hand the raw
  // values to csrfTokensEqual: wrapping the cookie first (Buffer.from, a
  // variable built from it) hides the check and brings the alert back.
  app.use((req, res, next) => {
    // Skip CSRF for test environment, login, and refresh endpoints
    if (process.env.NODE_ENV === 'test') return next();
    // Express matches routes case-insensitively, so the path checks must too
    const csrfPath = req.path.toLowerCase();
    if (csrfPath === '/api/auth/login' || csrfPath === '/api/auth/refresh' || csrfPath === '/api/auth/logout') return next();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    if (!csrfPath.startsWith('/api/')) return next();
    if (!csrfTokensEqual(req.cookies?.csrf_token, req.headers['x-csrf-token'])) {
      return res.status(403).json({
        success: false,
        error: 'CSRF token missing or invalid.',
      });
    }
    next();
  });

  // Health check endpoint with database connectivity check
  // Cached for 5 seconds to prevent database connection pool exhaustion
  // Registered before the general limiter: Kubernetes probes, which come from the
  // node's IP, would use up its quota. Any request this route does not match
  // goes on to the general limiter.
  // Rate limited to 10 req/min per IP (loopback exempt, for the Docker health check)
  let cachedHealthStatus: {
    healthy: boolean;
    lastCheck: number;
  } = { healthy: true, lastCheck: 0 };
  
  const HEALTH_CACHE_TTL = 5000; // 5 seconds

  app.get('/api/health', healthCheckLimiter, cors(getCorsOptions()), async (req, res) => {
    const db: DB | undefined = req.app.get('db');
    
    // Fallback to simple health check if db is not available
    if (!db) {
      return res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        name: process.env.APP_NAME ?? 'Allo-Scrapper'
      });
    }

    try {
      const now = Date.now();
      
      // Use cached status if recent
      if (now - cachedHealthStatus.lastCheck < HEALTH_CACHE_TTL) {
        return res.status(cachedHealthStatus.healthy ? 200 : 503).json({
          status: cachedHealthStatus.healthy ? 'healthy' : 'unhealthy',
          database: cachedHealthStatus.healthy ? 'connected' : 'disconnected',
          timestamp: new Date().toISOString(),
          cached: true,
        });
      }

      // Perform actual health check
      await db.query('SELECT 1');
      cachedHealthStatus = { healthy: true, lastCheck: now };
      
      return res.json({
        status: 'healthy',
        database: 'connected',
        timestamp: new Date().toISOString(),
        cached: false,
      });
    } catch (error) {
      cachedHealthStatus = { healthy: false, lastCheck: Date.now() };
      return res.status(503).json({
        status: 'unhealthy',
        database: 'disconnected',
        timestamp: new Date().toISOString(),
        cached: false,
      });
    }
  });

  // Rate limiting for all other API routes
  app.use('/api', generalLimiter);

  // Auth routes use the strict Auth CORS rule (getAuthCorsDelegate, CONTEXT.md):
  // an allowed Origin passes; Origin null (sandboxed iframe, issue #1096) or
  // unknown is rejected; with no Origin, Sec-Fetch-Site decides (same-origin
  // only), and with neither header only GET/HEAD pass (issue #1384: browsers
  // send no Origin on the app's own GET /me). A rejection is a static 403.
  app.use('/api/auth', cors(getAuthCorsDelegate()), authRouter);

  // All other API routes use lenient CORS (allows curl/mobile requests without Origin header)
  app.use('/api', cors(getCorsOptions()));
  app.use('/api/movies', moviesRouter);
  app.use('/api/theaters', theatersRouter);
  app.use('/api/scraper', scraperRouter);
  app.use('/api/scraper', scraperSchedulesRouter);
  app.use('/api/reports', reportsRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/system', systemRouter);
  app.use('/api/roles', rolesRouter);
  app.use('/api/admin/rate-limits', rateLimitsRouter);

  // Theme CSS endpoint (public, with ETag caching)
  app.get('/api/theme.css', async (req, res) => {
    try {
      const db = req.app.get('db');
      
      if (!db) {
        logger.error('Database connection not found in app context');
        res.set('Content-Type', 'text/css; charset=utf-8');
        return res.send(':root { --color-primary: #FECC00; --color-secondary: #1F2937; }');
      }
      
      const css = await generateThemeCSS(db);
      
      // Generate ETag from CSS content (SHA-256 hash)
      const etag = createHash('sha256').update(css, 'utf8').digest('hex');
      
      // Check If-None-Match header for HTTP caching
      const clientEtag = req.headers['if-none-match'];
      if (clientEtag && clientEtag === etag) {
        // Client has latest version, return 304 Not Modified
        return res.status(304).end();
      }
      
      // Set caching headers
      res.set({
        'Content-Type': 'text/css; charset=utf-8',
        // Revalidated with the ETag on each load, so saved settings show after a reload
        'Cache-Control': 'public, no-cache',
        'ETag': etag,
      });
      
      return res.send(css);
    } catch (err) {
      logger.error('Error serving theme CSS', { error: err });
      
      // Return minimal fallback CSS on error (don't fail hard)
      res.set('Content-Type', 'text/css; charset=utf-8');
      return res.send(':root { --color-primary: #FECC00; --color-secondary: #1F2937; }');
    }
  });

  // Prometheus metrics endpoint (rate-limited + requires auth)
  app.get('/metrics', generalLimiter, requireAuth, async (_req, res) => {
    try {
      res.set('Content-Type', serverRegistry.contentType);
      res.end(await serverRegistry.metrics());
    } catch (err) {
      logger.error('Error generating metrics', { error: err });
      res.status(500).end('Internal server error');
    }
  });

  // 404 handler for API routes (must be BEFORE SPA fallback)
  app.use('/api/{*splat}', (_req, res) => {
    res.status(404).json({
      success: false,
      error: 'API endpoint not found',
    });
  });

  // Serve React static files when the built client is present (public/index.html)
  // This is independent of NODE_ENV — the built assets exist in Docker images
  // and after local production builds regardless of runtime mode.
  const publicPath = path.join(__dirname, '../public');
  const indexPath = path.join(publicPath, 'index.html');
  if (fs.existsSync(indexPath)) {
    // Vite 8.x adds crossorigin on <script type=module> tags, which triggers
    // CORS even on same-origin requests when accessed via a real hostname
    // (browsers treat localhost specially). Add the required CORS header.
    app.use(express.static(publicPath, {
      setHeaders: (res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
      }
    }));

    // Serve index.html for all non-API routes (SPA support)
    app.get('{*splat}', generalLimiter, (_req, res) => {
      res.sendFile(indexPath);
    });
  }

  // Error handler
  app.use(errorHandler);

  return app;
}
