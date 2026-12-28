import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakeThrottleRedis, attempt, describeLoginThrottle } from '../test-utils/login-throttle.js';
import { RELEASE_SCRIPT, RESERVE_SCRIPT, reserveLoginAttempt } from './login-throttle.js';
import { logger } from '../utils/logger.js';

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

describe('login throttle thresholds', () => {
  afterEach(() => vi.unstubAllEnvs());

  /** Attempts let through before the first refusal. */
  async function countAllowed(nextIp: (i: number) => string): Promise<number> {
    let allowed = 0;
    while (allowed < 100 && (await attempt('admin', nextIp(allowed))) === 0) allowed++;
    return allowed;
  }

  it.each([
    ['2', 2],
    ['12', 12],
    [undefined, 5],
    ['', 5],
    ['0', 5],
    ['-3', 5],
    ['3abc', 5],
    ['1.5', 5],
  ])('LOGIN_THROTTLE_IP_MAX=%j allows %i failures from one IP', async (value, expected) => {
    vi.stubEnv('LOGIN_THROTTLE_IP_MAX', value);
    expect(await countAllowed(() => ip)).toBe(expected);
  });

  it.each([
    ['3', 3],
    [undefined, 50],
    ['', 50],
    ['0', 50],
    ['many', 50],
  ])('LOGIN_THROTTLE_ACCOUNT_MAX=%j allows %i failures on one account', async (value, expected) => {
    vi.stubEnv('LOGIN_THROTTLE_ACCOUNT_MAX', value);
    expect(await countAllowed((i) => `198.51.100.${i}`)).toBe(expected);
  });
});

describe('login throttle without a working Redis', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  const settle = (promise: Promise<unknown>) => promise.then(() => 'let through', (error: Error) => error.message);
  const warnings = () => vi.mocked(logger.warn).mock.calls;

  it('lets the attempt through, with a warning, when Redis refuses the script', async () => {
    redis = { runScript: vi.fn().mockRejectedValue(new Error('Redis is not ready')) };

    expect(await settle(reserveLoginAttempt('admin', ip))).toBe('let through');
    expect(warnings()).toHaveLength(1);
    expect(JSON.stringify(warnings())).not.toContain('admin');
  });

  it('lets the attempt through after one second when Redis does not answer', async () => {
    redis = { runScript: vi.fn(() => new Promise(() => {})) };
    let outcome: string | undefined;
    void settle(reserveLoginAttempt('admin', ip)).then((value) => (outcome = value));

    await vi.advanceTimersByTimeAsync(900);
    expect(outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(outcome).toBe('let through');
    expect(warnings()).toHaveLength(1);
  });

  it.each([
    ['fails', () => Promise.reject(new Error('Connection is closed.'))],
    ['stays silent', () => new Promise(() => {})],
  ])('does not fail a successful login when its release %s', async (_label, release) => {
    redis = {
      runScript: vi.fn((script, ...rest) => (script === RELEASE_SCRIPT ? release() : fake.runScript(script, ...rest))),
    };
    const loginAttempt = await reserveLoginAttempt('admin', ip);

    const outcome = settle(loginAttempt.succeeded());
    await vi.advanceTimersByTimeAsync(1_100);

    expect(await outcome).toBe('let through');
    expect(warnings()).toHaveLength(1);
  });

  describe('when the reservation is answered too late', () => {
    async function lateReservation(answer: number) {
      let answerNow = () => {};
      const runScript = vi.fn((script: string) =>
        script === RESERVE_SCRIPT ? new Promise((resolve) => (answerNow = () => resolve(answer))) : Promise.resolve(0),
      );
      redis = { runScript };
      const pending = reserveLoginAttempt('admin', ip);
      await vi.advanceTimersByTimeAsync(1_100);
      const loginAttempt = await pending;
      const released = () => runScript.mock.calls.some(([script]) => script === RELEASE_SCRIPT);
      return { loginAttempt, answerNow: () => answerNow(), released };
    }

    it('releases it then, without holding the login', async () => {
      const { loginAttempt, answerNow, released } = await lateReservation(0);

      await loginAttempt.succeeded();
      expect(released()).toBe(false);

      answerNow();
      await vi.advanceTimersByTimeAsync(0);
      expect(released()).toBe(true);
    });

    it('releases nothing when it was refused: nothing was counted', async () => {
      const { loginAttempt, answerNow, released } = await lateReservation(30_000);

      await loginAttempt.succeeded();
      answerNow();
      await vi.advanceTimersByTimeAsync(0);
      expect(released()).toBe(false);
    });
  });
});
