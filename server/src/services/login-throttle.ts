import { createHash } from 'crypto';
import { getRedisClient } from './redis-client.js';
import { TooManyRequestsError } from '../utils/errors.js';

export const LOGIN_THROTTLED_MESSAGE = 'Too many failed login attempts, please try again later.';

/** Failures of one account from one IP before the first delay. */
const IP_MAX = 5;
/** First delay; it doubles with each new failure, up to the maximum. */
const BASE_DELAY_MS = 60 * 1_000;
const MAX_DELAY_MS = 15 * 60 * 1_000;
/** An IP's failures are forgotten this long after the last one: longer than any delay, or it would never grow. */
const IP_MEMORY_MS = 60 * 60 * 1_000;

/**
 * Counts one login attempt, before its password is checked: counting only once
 * it has failed would let any number of parallel guesses through. Returns 0,
 * or the milliseconds to wait when the attempt is refused (it is then not
 * counted, so retrying while blocked does not extend the delay).
 *
 * KEYS: failures and block of the account + IP.
 * ARGV: IP max, first delay, maximum delay, memory of the IP's failures (ms).
 */
export const RESERVE_SCRIPT = `
local blocked = redis.call('PTTL', KEYS[2])
if blocked >= 0 then return math.max(blocked, 1) end

local failures = redis.call('INCR', KEYS[1])
redis.call('PEXPIRE', KEYS[1], ARGV[4])
local over = failures - tonumber(ARGV[1])
if over >= 0 then
  local delay = math.min(tonumber(ARGV[2]) * 2 ^ over, tonumber(ARGV[3]))
  redis.call('SET', KEYS[2], '1', 'PX', string.format('%d', delay))
end
return 0
`;

function throttleKeys(username: string, ip: string): string[] {
  // Hashed: the username is whatever the request carries, of any length
  const account = createHash('sha256').update(username).digest('hex');
  return [`login-throttle:ip:${account}:${ip}`, `login-throttle:block:${account}:${ip}`];
}

/**
 * Count a login attempt on `username` from `ip`, or throw a
 * `TooManyRequestsError` when it must wait. Call it before checking the
 * password, for unknown usernames too: the answer must not tell them apart.
 */
export async function reserveLoginAttempt(username: string, ip: string): Promise<void> {
  const waitMs = Number(
    await getRedisClient().runScript(RESERVE_SCRIPT, throttleKeys(username, ip), [
      IP_MAX,
      BASE_DELAY_MS,
      MAX_DELAY_MS,
      IP_MEMORY_MS,
    ]),
  );
  if (waitMs > 0) throw new TooManyRequestsError(LOGIN_THROTTLED_MESSAGE, Math.ceil(waitMs / 1_000));
}
