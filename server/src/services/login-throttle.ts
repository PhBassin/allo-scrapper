import { createHash } from 'crypto';
import { ipKeyGenerator } from 'express-rate-limit';
import { getRedisClient } from './redis-client.js';
import { TooManyRequestsError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { parseStrictInt } from '../utils/number.js';

export const LOGIN_THROTTLED_MESSAGE = 'Too many failed login attempts, please try again later.';

/** Failures of one account from one IP before the first delay (`LOGIN_THROTTLE_IP_MAX`). */
const DEFAULT_IP_MAX = 5;
/** First delay; it doubles with each new failure, up to the maximum. */
const BASE_DELAY_MS = 60 * 1_000;
const MAX_DELAY_MS = 15 * 60 * 1_000;
/** An IP's failures are forgotten this long after the last one: longer than any delay, or it would never grow. */
const IP_MEMORY_MS = 60 * 60 * 1_000;

/**
 * Failures of one account from all IPs in one window (`LOGIN_THROTTLE_ACCOUNT_MAX`).
 * Much looser: whoever reaches it locks the real user out too, until the window ends.
 */
const DEFAULT_ACCOUNT_MAX = 50;
const ACCOUNT_WINDOW_MS = 60 * 60 * 1_000;

/** How long a login waits for Redis before going on without the throttle. */
const REDIS_TIMEOUT_MS = 1_000;

/**
 * Counts one login attempt, before its password is checked: counting only once
 * it has failed would let any number of parallel guesses through. Returns 0,
 * or the milliseconds to wait when the attempt is refused (it is then not
 * counted, so retrying while blocked does not extend the delay).
 *
 * KEYS: failures and block of the account + IP, failures of the account.
 * ARGV: IP max, first delay, maximum delay, memory of the IP's failures,
 *       account max, account window (durations in ms).
 */
export const RESERVE_SCRIPT = `
local wait = redis.call('PTTL', KEYS[2])
if tonumber(redis.call('GET', KEYS[3]) or '0') >= tonumber(ARGV[5]) then
  wait = math.max(wait, redis.call('PTTL', KEYS[3]))
end
if wait >= 0 then return math.max(wait, 1) end

redis.call('INCR', KEYS[3])
-- Fixed window: only the first failure sets its end
if redis.call('PTTL', KEYS[3]) < 0 then redis.call('PEXPIRE', KEYS[3], ARGV[6]) end

local failures = redis.call('INCR', KEYS[1])
redis.call('PEXPIRE', KEYS[1], ARGV[4])
local over = failures - tonumber(ARGV[1])
if over >= 0 then
  local delay = math.min(tonumber(ARGV[2]) * 2 ^ over, tonumber(ARGV[3]))
  redis.call('SET', KEYS[2], '1', 'PX', string.format('%d', delay))
end
return 0
`;

/**
 * Takes a successful attempt back: the account + IP starts afresh, the account
 * keeps its other failures (an attacker's guesses do not vanish because the
 * real user logged in).
 *
 * KEYS: as in RESERVE_SCRIPT.
 */
export const RELEASE_SCRIPT = `
redis.call('DEL', KEYS[1], KEYS[2])
-- Its window may have ended meanwhile: never create a counter here
if redis.call('EXISTS', KEYS[3]) == 1 and redis.call('DECR', KEYS[3]) <= 0 then
  redis.call('DEL', KEYS[3])
end
return 0
`;

/** A counted login attempt, let through to the password check. */
export interface LoginAttempt {
  /** The password was right: this attempt was not a failure after all. */
  succeeded(): Promise<void>;
}

/** A threshold below 1 would refuse every login, so it counts as invalid. */
function thresholdFromEnv(name: string, defaultValue: number): number {
  const value = parseStrictInt(process.env[name]);
  return value >= 1 ? value : defaultValue;
}

function throttleKeys(username: string, ip: string): string[] {
  // Hashed: the username is whatever the request carries, of any length
  const account = createHash('sha256').update(username.trim().toLowerCase()).digest('hex');
  // IPv6 grouped by subnet, as in the HTTP rate limiters: one client owns a whole range
  const client = ipKeyGenerator(ip);
  return [
    `login-throttle:ip:${account}:${client}`,
    `login-throttle:block:${account}:${client}`,
    `login-throttle:account:${account}`,
  ];
}

/** `answer`, or a rejection once Redis has been silent for too long. */
async function inTime<T>(answer: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Redis did not answer in time')), REDIS_TIMEOUT_MS);
  });
  try {
    return await Promise.race([answer, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function warnUnavailable(message: string, error: unknown): void {
  logger.warn(message, { error: error instanceof Error ? error.message : String(error) });
}

/**
 * Count a login attempt on `username` from `ip`, or throw a
 * `TooManyRequestsError` when it must wait. Call it before checking the
 * password, for unknown usernames too: the answer must not tell them apart.
 *
 * Without a working Redis the attempt is let through: an outage must not lock
 * everyone out, and `authLimiter` (per IP, in memory) still applies.
 */
export async function reserveLoginAttempt(username: string, ip: string): Promise<LoginAttempt> {
  const redis = getRedisClient();
  const keys = throttleKeys(username, ip);
  const release = () => redis.runScript(RELEASE_SCRIPT, keys, []);
  const reservation = redis
    .runScript(RESERVE_SCRIPT, keys, [
      thresholdFromEnv('LOGIN_THROTTLE_IP_MAX', DEFAULT_IP_MAX),
      BASE_DELAY_MS,
      MAX_DELAY_MS,
      IP_MEMORY_MS,
      thresholdFromEnv('LOGIN_THROTTLE_ACCOUNT_MAX', DEFAULT_ACCOUNT_MAX),
      ACCOUNT_WINDOW_MS,
    ])
    .then(Number);

  let waitMs: number;
  try {
    waitMs = await inTime(reservation);
  } catch (error) {
    warnUnavailable('Login throttle unavailable, login attempt not counted', error);
    return {
      // Redis may still count the attempt later: take it back then, without holding the login
      async succeeded() {
        reservation.then((lateWaitMs) => (lateWaitMs > 0 ? undefined : release())).catch(() => {});
      },
    };
  }
  if (waitMs > 0) throw new TooManyRequestsError(LOGIN_THROTTLED_MESSAGE, Math.ceil(waitMs / 1_000));

  return {
    async succeeded() {
      try {
        await inTime(release());
      } catch (error) {
        warnUnavailable('Login throttle unavailable, login failures not reset', error);
      }
    },
  };
}
