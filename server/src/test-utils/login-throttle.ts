/**
 * Test helpers for the login throttle (`../services/login-throttle.js`).
 *
 * `FakeThrottleRedis` answers its Lua scripts from memory, with a clock the
 * test moves. A fake proves nothing about the Lua itself, so the behaviour is
 * written once, in `describeLoginThrottle`, and run against both: the fake in
 * `login-throttle.test.ts`, a real Redis in `login-throttle.redis.test.ts`.
 */
import { randomUUID } from 'crypto';
import { describe, it, expect } from 'vitest';
import { RELEASE_SCRIPT, RESERVE_SCRIPT, reserveLoginAttempt } from '../services/login-throttle.js';
import { TooManyRequestsError } from '../utils/errors.js';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

export class FakeThrottleRedis {
  private now = 0;
  private entries = new Map<string, { value: number; expiresAt: number }>();

  elapse(ms: number): void {
    this.now += ms;
  }

  clear(): void {
    this.entries.clear();
  }

  runScript = async (script: string, keys: string[], args: (string | number)[]): Promise<unknown> => {
    if (script === RESERVE_SCRIPT) return this.reserve(keys, args.map(Number));
    if (script === RELEASE_SCRIPT) return this.release(keys);
    throw new Error('Unknown script');
  };

  private get(key: string): { value: number; expiresAt: number } | undefined {
    const entry = this.entries.get(key);
    return entry && entry.expiresAt > this.now ? entry : undefined;
  }

  private reserve(
    [failures, block, account]: string[],
    [ipMax, baseDelay, maxDelay, memory, accountMax, accountWindow]: number[],
  ): number {
    const blocks = [this.get(block)];
    const accountEntry = this.get(account);
    if (accountEntry && accountEntry.value >= accountMax) blocks.push(accountEntry);
    const wait = Math.max(0, ...blocks.map((entry) => (entry ? entry.expiresAt - this.now : 0)));
    if (wait > 0) return wait;

    this.entries.set(account, {
      value: (accountEntry?.value ?? 0) + 1,
      expiresAt: accountEntry?.expiresAt ?? this.now + accountWindow,
    });
    const count = (this.get(failures)?.value ?? 0) + 1;
    this.entries.set(failures, { value: count, expiresAt: this.now + memory });
    if (count >= ipMax) {
      const delay = Math.min(baseDelay * 2 ** (count - ipMax), maxDelay);
      this.entries.set(block, { value: 1, expiresAt: this.now + delay });
    }
    return 0;
  }

  private release([failures, block, account]: string[]): number {
    this.entries.delete(failures);
    this.entries.delete(block);
    const entry = this.get(account);
    if (entry && --entry.value <= 0) this.entries.delete(account);
    return 0;
  }
}

/** Seconds to wait, or 0 when the attempt is let through. */
export async function attempt(username: string, ip: string): Promise<number> {
  try {
    await reserveLoginAttempt(username, ip);
    return 0;
  } catch (error) {
    if (error instanceof TooManyRequestsError) return error.retryAfterSeconds;
    throw error;
  }
}

async function logIn(username: string, ip: string): Promise<void> {
  await (await reserveLoginAttempt(username, ip)).succeeded();
}

async function fail(times: number, username: string, ip: string): Promise<void> {
  for (let i = 0; i < times; i++) expect(await attempt(username, ip)).toBe(0);
}

/** Failures spread over IPs that each stay under their own threshold. */
async function failFromManyIps(times: number, username: string): Promise<void> {
  for (let i = 0; i < times; i++) await fail(1, username, `198.51.100.${i}`);
}

/**
 * The behaviour of the throttle, whatever answers its scripts. `elapse` makes
 * the stored state older by `ms`.
 */
export function describeLoginThrottle(name: string, elapse: (ms: number) => void | Promise<void>): void {
  describe(`login throttle (${name})`, () => {
    const ip = '203.0.113.7';
    /** A username no other test uses: nothing to clean up between tests. */
    const newUsername = () => `user-${randomUUID()}`;

    it('blocks an account from one IP after 5 failures, for one minute', async () => {
      const username = newUsername();
      await fail(5, username, ip);

      const wait = await attempt(username, ip);
      expect(wait).toBeGreaterThan(58);
      expect(wait).toBeLessThanOrEqual(60);

      await elapse(30 * SECOND);
      const later = await attempt(username, ip);
      expect(later).toBeGreaterThan(28);
      expect(later).toBeLessThanOrEqual(30);

      await elapse(30 * SECOND);
      expect(await attempt(username, ip)).toBe(0);
    });

    it('doubles the delay with each new failure, up to 15 minutes', async () => {
      const username = newUsername();
      await fail(4, username, ip);

      for (const minutes of [1, 2, 4, 8, 15, 15]) {
        await fail(1, username, ip);
        const wait = await attempt(username, ip);
        expect(wait).toBeGreaterThan(minutes * 60 - 2);
        expect(wait).toBeLessThanOrEqual(minutes * 60);
        await elapse(minutes * MINUTE);
      }
    });

    it('forgets the failures of an IP one hour after the last one', async () => {
      const username = newUsername();
      await fail(4, username, ip);
      await elapse(59 * MINUTE);
      await fail(1, username, ip);
      expect(await attempt(username, ip)).toBeGreaterThan(0);

      await elapse(60 * MINUTE);
      await fail(5, username, ip);
    });

    it('lets only 5 of 20 simultaneous attempts through', async () => {
      const username = newUsername();
      const waits = await Promise.all(Array.from({ length: 20 }, () => attempt(username, ip)));
      expect(waits.filter((wait) => wait === 0)).toHaveLength(5);
    });

    it('leaves other accounts and other IPs alone', async () => {
      const username = newUsername();
      await fail(5, username, ip);
      expect(await attempt(username, ip)).toBeGreaterThan(0);

      await fail(5, newUsername(), ip);
      await fail(5, username, '203.0.113.8');
    });

    it('blocks an account from every IP after 50 failures in an hour', async () => {
      const username = newUsername();
      await failFromManyIps(50, username);

      const wait = await attempt(username, ip);
      expect(wait).toBeGreaterThan(3_600 - 5);
      expect(wait).toBeLessThanOrEqual(3_600);
      expect(await attempt(newUsername(), ip)).toBe(0);
    });

    it('counts the hour from the first failure, blocked attempts included', async () => {
      const username = newUsername();
      await failFromManyIps(1, username);
      await elapse(30 * MINUTE);
      await failFromManyIps(49, username);

      expect(await attempt(username, ip)).toBeLessThanOrEqual(1_800);
      await elapse(20 * MINUTE);
      const wait = await attempt(username, ip);
      expect(wait).toBeGreaterThan(0);
      expect(wait).toBeLessThanOrEqual(600);

      await elapse(10 * MINUTE);
      expect(await attempt(username, ip)).toBe(0);
    });

    it('does not count against the account the attempts its IP block refuses', async () => {
      const username = newUsername();
      await fail(5, username, ip);
      for (let i = 0; i < 50; i++) expect(await attempt(username, ip)).toBeGreaterThan(0);

      expect(await attempt(username, '203.0.113.8')).toBe(0);
    });

    it('forgets the failures of the IP, and its block, on success', async () => {
      const username = newUsername();
      await fail(4, username, ip);
      // The fifth attempt sets the block before its password is known
      await logIn(username, ip);

      await fail(5, username, ip);
      expect(await attempt(username, ip)).toBeLessThanOrEqual(60);
    });

    it('keeps the failures of the other IPs on success', async () => {
      const username = newUsername();
      await fail(5, username, '203.0.113.8');
      await logIn(username, ip);
      expect(await attempt(username, '203.0.113.8')).toBeGreaterThan(0);
    });

    it('does not count successes against the account, nor reset its failures', async () => {
      const username = newUsername();
      await failFromManyIps(49, username);
      for (let i = 0; i < 3; i++) await logIn(username, ip);

      await fail(1, username, ip);
      expect(await attempt(username, '203.0.113.8')).toBeGreaterThan(0);
    });

    it('starts no window on a success', async () => {
      const username = newUsername();
      await logIn(username, ip);
      await elapse(30 * MINUTE);
      await failFromManyIps(50, username);
      expect(await attempt(username, ip)).toBeGreaterThan(1_800);
    });

    it('does not lend a failure to the next window when a success outlives its own', async () => {
      const username = newUsername();
      const slow = await reserveLoginAttempt(username, ip);
      await elapse(60 * MINUTE);
      await slow.succeeded();

      await failFromManyIps(50, username);
      expect(await attempt(username, ip)).toBeGreaterThan(0);
    });
  });
}
