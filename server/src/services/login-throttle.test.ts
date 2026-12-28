import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakeThrottleRedis, attempt, describeLoginThrottle } from '../test-utils/login-throttle.js';
import { reserveLoginAttempt } from './login-throttle.js';

let redis: { runScript: FakeThrottleRedis['runScript'] };

vi.mock('./redis-client.js', () => ({ getRedisClient: () => redis }));
vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const fake = new FakeThrottleRedis();
const ip = '203.0.113.7';

beforeEach(() => {
  fake.clear();
  redis = fake;
});

describeLoginThrottle('fake Redis', (ms) => fake.elapse(ms));

describe('login throttle keys', () => {
  const runScript = vi.fn(fake.runScript);

  beforeEach(() => {
    runScript.mockClear();
    redis = { runScript };
  });

  async function keysFor(username: string, address: string): Promise<string[]> {
    await reserveLoginAttempt(username, address);
    return runScript.mock.lastCall![1];
  }

  it.each(['ADMIN', '  admin ', '\tAdmin\n'])('counts %j as the same account as "admin"', async (username) => {
    expect(await keysFor(username, ip)).toEqual(await keysFor('admin', ip));
  });

  it('keeps keys short, and the username out of them, whatever its length', async () => {
    for (const key of await keysFor('secret'.repeat(10_000), ip)) {
      expect(key.length).toBeLessThan(150);
      expect(key).not.toContain('secret');
    }
  });

  it('groups IPv6 addresses by subnet, and maps IPv4-mapped ones to IPv4', async () => {
    const account = 'admin';
    expect(await keysFor(account, '2001:db8:1:2::1')).toEqual(await keysFor(account, '2001:db8:1:2:ffff::9'));
    expect(await keysFor(account, '2001:db8:1:2::1')).not.toEqual(await keysFor(account, '2001:db8:2:2::1'));
    expect(await keysFor(account, `::ffff:${ip}`)).toEqual(await keysFor(account, ip));
  });
});
