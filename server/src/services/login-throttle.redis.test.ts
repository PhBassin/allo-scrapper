/**
 * The login throttle's Lua scripts against a real Redis: a mock cannot prove
 * them. Same behaviour as in `login-throttle.test.ts`, plus what only a real
 * Redis shows (every key expires).
 *
 * They run only when SERVER_TEST_REDIS_URL points at a throwaway Redis: the
 * tests rewrite the expiry of every `login-throttle:*` key, and delete them.
 *
 *   docker run -d --rm --name throttle-redis -p 127.0.0.1:56379:6379 redis:7-alpine
 *   SERVER_TEST_REDIS_URL=redis://127.0.0.1:56379 \
 *     npx vitest run src/services/login-throttle.redis.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Redis from 'ioredis';
import { RedisClient } from './redis-client.js';
import { attempt, describeLoginThrottle } from '../test-utils/login-throttle.js';

const redisUrl = process.env.SERVER_TEST_REDIS_URL;
let client: RedisClient;

vi.mock('./redis-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./redis-client.js')>()),
  getRedisClient: () => client,
}));

describe.skipIf(!redisUrl)('login throttle scripts', () => {
  let admin: Redis;
  const throttleKeys = () => admin.keys('login-throttle:*');

  /** Redis has no clock to move: bring every expiry closer instead. */
  async function elapse(ms: number): Promise<void> {
    for (const key of await throttleKeys()) {
      const left = (await admin.pttl(key)) - ms;
      if (left > 0) await admin.pexpire(key, left);
      else await admin.del(key);
    }
  }

  beforeAll(async () => {
    admin = new Redis(redisUrl!);
    client = new RedisClient(redisUrl!);
    await client.isAvailable(5_000);
  });

  afterAll(async () => {
    const keys = await throttleKeys();
    if (keys.length > 0) await admin.del(...keys);
    await Promise.all([admin.quit(), client.disconnect()]);
  });

  describeLoginThrottle('real Redis', elapse);

  it('gives every key an expiry', async () => {
    for (let i = 0; i < 6; i++) await attempt('expiring', '203.0.113.7');

    const keys = await throttleKeys();
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(await admin.pttl(key)).toBeGreaterThan(0);
  });
});
