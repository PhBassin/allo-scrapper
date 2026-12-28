import { parseStrictInt } from '../utils/number.js';
import express, { Response, NextFunction } from 'express';
import type { ApiResponse } from '../types/api.js';
import type { DB } from '../db/index.js';
import { requireAuth, isAdminUser, type AuthRequest } from '../middleware/auth.js';
import { scraperLimiter } from '../middleware/rate-limit.js';
import { ScraperService } from '../services/scraper-service.js';
import { attachProgressStream } from '../services/sse-bridge.js';
import { progressTracker } from '../services/progress-tracker.js';
import { AuthError, ValidationError } from '../utils/errors.js';
import type { PermissionName } from '../types/role.js';

/**
 * Scraper lifecycle routes: trigger / resume / status / progress.
 * Schedule CRUD lives in `routes/scraper-schedules.ts` and shares the same
 * `/api/scraper` mount prefix in `app.ts`.
 */
const router = express.Router();

/**
 * Build a {@link ScraperService} from the request's app-bound DB connection.
 * Every route in this file needs the same one-liner.
 */
function scraperServiceFromRequest(req: AuthRequest): ScraperService {
  const dbConn: DB = req.app.get('db');
  return new ScraperService(dbConn);
}

/** Throw a 403 unless the user is the administrator or has one of the permissions. */
function ensureAnyPermission(req: AuthRequest, ...permissions: PermissionName[]): void {
  if (isAdminUser(req.user)) return;
  const userPermissions = new Set(req.user?.permissions || []);
  if (!permissions.some((permission) => userPermissions.has(permission))) {
    throw new AuthError('Permission denied', 403);
  }
}

// POST /api/scraper/trigger - Start a manual scrape (delegates to Redis microservice)
router.post('/trigger', scraperLimiter, requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const scraperService = scraperServiceFromRequest(req);

    // Extract and validate theaterId and movieId from request body
    const { theaterId, movieId } = (req.body ?? {}) as { theaterId?: string; movieId?: number };

    // scraper:trigger allows any scrape, scraper:trigger_single only that of one theater.
    // Same truthiness test as the service: an empty theaterId means all theaters.
    if (theaterId) {
      ensureAnyPermission(req, 'scraper:trigger_single', 'scraper:trigger');
    } else {
      ensureAnyPermission(req, 'scraper:trigger');
    }

    const { reportId, queueDepth } = await scraperService.triggerScrape({ theaterId, movieId });

    const response: ApiResponse = {
      success: true,
      data: {
        reportId,
        message: 'Scrape job queued for microservice',
        queueDepth,
      },
    };
    res.json(response);
  } catch (error) {
    next(error);
  }
});

// POST /api/scraper/resume/:reportId - Resume a finished report, at most once
router.post('/resume/:reportId', scraperLimiter, requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const scraperService = scraperServiceFromRequest(req);

    const reportId = parseStrictInt(req.params.reportId);

    if (isNaN(reportId)) {
      return next(new ValidationError('Invalid report ID'));
    }

    // Permission check: resuming requires scraper:trigger permission
    ensureAnyPermission(req, 'scraper:trigger');

    const { reportId: newReportId, queueDepth, pendingAttempts } = await scraperService.triggerResume(reportId);

    const response: ApiResponse = {
      success: true,
      data: {
        reportId: newReportId,
        parentReportId: reportId,
        pendingAttempts,
        message: 'Resume job queued for microservice',
        queueDepth,
      },
    };
    res.json(response);
  } catch (error: any) {
    next(error);
  }
});

// GET /api/scraper/status - Get current scrape status
router.get('/status', scraperLimiter, requireAuth, async (req, res, next) => {
  try {
    const scraperService = scraperServiceFromRequest(req as AuthRequest);

    const statusData = await scraperService.getStatus();

    const response: ApiResponse = {
      success: true,
      data: statusData,
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// GET /api/scraper/progress - SSE endpoint for real-time progress
router.get('/progress', scraperLimiter, (req, res, next) => {
  try {
    const cleanup = attachProgressStream(res, progressTracker, () => {
      // Optional additional cleanup on route level if needed
    });

    req.on('close', cleanup);
  } catch (error) {
    next(error);
  }
});

export default router;