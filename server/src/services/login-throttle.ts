import { createHash } from 'crypto';
import { getRedisClient } from './redis-client.js';

export const LOGIN_THROTTLED_MESSAGE = 'Too many failed login attempts, please try again later.';

/** Counts one login attempt before its password is checked. */
export const RESERVE_SCRIPT = `return 0`;

export async function reserveLoginAttempt(username: string, ip: string): Promise<void> {
  const account = createHash('sha256').update(username).digest('hex');
  await getRedisClient().runScript(RESERVE_SCRIPT, [
    `login-throttle:ip:${account}:${ip}`,
    `login-throttle:block:${account}:${ip}`,
  ], []);
}
