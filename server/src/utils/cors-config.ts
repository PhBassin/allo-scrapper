import type { CorsOptions, CorsOptionsDelegate, CorsRequest } from 'cors';
import { AppError } from './errors.js';
import { logger } from './logger.js';

export interface CorsConfigOptions {
  strict?: boolean;
}

const getAllowedOrigins = (): string[] => {
  const allowedOriginsEnv = process.env.ALLOWED_ORIGINS;
  return allowedOriginsEnv
    ? allowedOriginsEnv.split(',').map((origin) => origin.trim())
    : ['http://localhost:5173']; // Default to Vite dev server
};

const sharedCorsOptions = {
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token'],
} satisfies CorsOptions;

export const getCorsOptions = (opts: CorsConfigOptions = {}): CorsOptions => {
  const { strict = false } = opts;
  const allowedOrigins = getAllowedOrigins();

  return {
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      // Strict mode: block requests with no origin (prevents sandboxed iframe attacks)
      if (strict && (!origin || origin === 'null')) {
        return callback(
          new Error(
            `CORS blocked request with no or null origin in strict mode. ` +
            `Requests to this endpoint must include a valid Origin header.`
          )
        );
      }

      // Lenient mode: allow requests with no origin (mobile apps or curl requests)
      if (!origin) {
        return callback(null, true);
      }

      if (allowedOrigins.indexOf(origin) !== -1) {
        return callback(null, true);
      } else {
        return callback(
          new Error(
            `CORS blocked request from origin '${origin}'. ` +
            `Add this origin to ALLOWED_ORIGINS in your .env file. ` +
            `Current ALLOWED_ORIGINS: ${allowedOrigins.join(',')}. ` +
            `See docs/guides/deployment/networking.md for details.`
          )
        );
      }
    },
    ...sharedCorsOptions,
  };
};

/** Response body text of every Auth CORS rule rejection: static, so it never echoes the origin or ALLOWED_ORIGINS. */
export const CORS_REJECTED_MESSAGE = 'Cross-origin request blocked.';

/** An Auth CORS rule rejection: the error handler answers it 403 with its static message. */
export class CorsRejectedError extends AppError {
  constructor() {
    super(CORS_REJECTED_MESSAGE, 403);
  }
}

const SAFE_METHODS_WITHOUT_ORIGIN = ['GET', 'HEAD'];

/**
 * The Auth CORS rule (issue #1384, see CONTEXT.md). Allowed:
 * - an Origin listed in ALLOWED_ORIGINS (never "null" nor empty);
 * - no Origin, with `Sec-Fetch-Site: same-origin` (the app's own requests);
 * - neither header, for GET and HEAD only (non-browser clients, old browsers).
 * Everything else is rejected, `Origin: null` from a sandboxed iframe included (issue #1096).
 */
const isAllowedByAuthCorsRule = (req: CorsRequest, allowedOrigins: string[]): boolean => {
  const { origin, 'sec-fetch-site': secFetchSite } = req.headers;

  if (origin !== undefined) {
    return origin !== '' && origin !== 'null' && allowedOrigins.includes(origin);
  }
  if (secFetchSite !== undefined) {
    return secFetchSite === 'same-origin';
  }
  return req.method !== undefined && SAFE_METHODS_WITHOUT_ORIGIN.includes(req.method);
};

/**
 * CORS options delegate of the auth routes. Unlike an `origin` callback, it sees
 * the whole request, so it can read Sec-Fetch-Site and the method.
 */
export const getAuthCorsDelegate = (): CorsOptionsDelegate<CorsRequest> => {
  const allowedOrigins = getAllowedOrigins();

  return (req, callback) => {
    if (!isAllowedByAuthCorsRule(req, allowedOrigins)) {
      // The response stays static: what the rule looked at only goes to the log
      logger.warn('Auth CORS rule rejected a request (if this origin is legitimate, add it to ALLOWED_ORIGINS)', {
        origin: req.headers.origin,
        secFetchSite: req.headers['sec-fetch-site'],
        method: req.method,
      });
      return callback(new CorsRejectedError());
    }
    // The origin, if any, is already checked: reflect it
    callback(null, { origin: true, ...sharedCorsOptions });
  };
};
