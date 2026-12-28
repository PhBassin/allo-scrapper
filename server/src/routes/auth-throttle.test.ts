/**
 * POST /api/auth/login under the per-account login throttle: the route, the
 * services and the error handler run for real; the database is replaced and
 * Redis is the in-memory fake (its Lua is proven in login-throttle.redis.test.ts).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import express from 'express';
import request, { type Response } from 'supertest';
import authRouter from './auth.js';
import { errorHandler } from '../middleware/error-handler.js';
import * as queries from '../db/user-queries.js';
import * as passwordUtils from '../utils/password.js';
import { FakeThrottleRedis } from '../test-utils/login-throttle.js';

const fake = vi.hoisted(() => ({ redis: undefined as unknown as FakeThrottleRedis }));

vi.mock('../services/redis-client.js', () => ({ getRedisClient: () => fake.redis }));
vi.mock('../db/user-queries.js');
vi.mock('../db/role-queries.js', () => ({ getPermissionNamesByRoleId: vi.fn().mockResolvedValue([]) }));
vi.mock('../repositories/refresh-token-repository.js', () => ({
  generateRefreshToken: vi.fn().mockResolvedValue('refresh'),
  parseRefreshTokenExpiry: () => 1_000,
}));
vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const PASSWORD = 'correct horse battery';
const THROTTLED = { success: false, error: 'Too many failed login attempts, please try again later.' };

const app = express();
app.set('trust proxy', true);
app.set('db', {});
app.use(express.json());
app.use('/api/auth', authRouter);
app.use(errorHandler);

/** Each test gets its own IPs: `authLimiter` counts per IP across the file. */
let testNumber = 0;
const ipOf = (client: number) => `10.0.${testNumber}.${client}`;

function login(username: unknown, password: unknown, ip = ipOf(1)): Promise<Response> {
  return request(app).post('/api/auth/login').set('X-Forwarded-For', ip).send({ username, password }).then((res) => res);
}

async function failLogins(times: number, username: string, ip = ipOf(1)): Promise<void> {
  for (let i = 0; i < times; i++) expect((await login(username, 'wrong', ip)).status).toBe(401);
}

describe('login throttling', () => {
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await passwordUtils.hashPassword(PASSWORD);
  });

  beforeEach(() => {
    testNumber++;
    fake.redis = new FakeThrottleRedis();
    vi.mocked(queries.getUserByUsername).mockImplementation(async (_db, username) =>
      ['alice', 'bob'].includes(username)
        ? ({ id: 1, username, password_hash: passwordHash, role_id: 1, role_name: 'admin', is_system_role: true, token_version: 1 } as any)
        : undefined,
    );
  });

  it('refuses even the right password after 5 failures, until the delay has passed', async () => {
    await failLogins(5, 'alice');

    const blocked = await login('alice', PASSWORD);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual(THROTTLED);
    expect(blocked.headers['retry-after']).toBe('60');
    expect(blocked.headers['set-cookie']).toBeUndefined();

    fake.redis.elapse(60_000);
    expect((await login('alice', PASSWORD)).status).toBe(200);
  });

  it('does not check the password of a refused attempt', async () => {
    await failLogins(5, 'alice');
    const compare = vi.spyOn(passwordUtils, 'comparePassword');

    await login('alice', PASSWORD);

    expect(compare).not.toHaveBeenCalled();
    compare.mockRestore();
  });

  it('leaves other accounts, and other IPs on the same account, alone', async () => {
    await failLogins(5, 'alice');
    expect((await login('alice', PASSWORD)).status).toBe(429);

    expect((await login('bob', PASSWORD)).status).toBe(200);
    expect((await login('alice', PASSWORD, ipOf(2))).status).toBe(200);
  });

  it('refuses every IP once the account has failed 50 times', async () => {
    await Promise.all(Array.from({ length: 10 }, (_, i) => failLogins(5, 'alice', ipOf(i + 1))));

    const blocked = await login('alice', PASSWORD, ipOf(99));
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual(THROTTLED);
    expect(blocked.headers['retry-after']).toBe('3600');
  });

  it('answers the same for an existing and an unknown username', async () => {
    const answers = async (username: string, ip: string) => {
      const seen = [];
      for (let i = 0; i < 6; i++) {
        const { status, body, headers } = await login(username, 'wrong', ip);
        seen.push({ status, body, headers: { ...headers, date: undefined } });
      }
      return seen;
    };

    const existing = await answers('alice', ipOf(1));
    const unknown = await answers('nobody', ipOf(2));

    expect(existing.map(({ status }) => status)).toEqual([401, 401, 401, 401, 401, 429]);
    expect(unknown).toEqual(existing);
  });

  it('starts afresh after a successful login', async () => {
    await failLogins(4, 'alice');
    expect((await login('alice', PASSWORD)).status).toBe(200);
    await failLogins(5, 'alice');
    expect((await login('alice', PASSWORD)).status).toBe(429);
  });

  it('counts the spellings of a username together', async () => {
    for (const spelling of ['alice', 'ALICE', ' alice ', 'Alice', 'aLiCe']) await failLogins(1, spelling);
    expect((await login('alice', PASSWORD)).status).toBe(429);
  });

  it('checks at most 5 of the passwords sent at the same time', async () => {
    const statuses = (await Promise.all(Array.from({ length: 12 }, () => login('alice', 'wrong')))).map((r) => r.status);
    expect(statuses.filter((status) => status === 401)).toHaveLength(5);
    expect(statuses.filter((status) => status === 429)).toHaveLength(7);
  });

  it.each([[['alice']], [{ name: 'alice' }], [42], [true]])('answers 400 to a username that is no string (%j)', async (username) => {
    const response = await login(username, 'wrong');
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ success: false, error: 'Username must be a string' });
  });

  it('counts a password that is no string as a failure', async () => {
    for (let i = 0; i < 5; i++) expect((await login('alice', ['wrong'])).status).toBe(401);
    expect((await login('alice', PASSWORD)).status).toBe(429);
  });

  it('counts neither missing credentials nor a database outage', async () => {
    for (let i = 0; i < 5; i++) expect((await login('alice', '')).status).toBe(400);
    vi.mocked(queries.getUserByUsername).mockRejectedValue(new Error('Connection refused'));
    for (let i = 0; i < 5; i++) expect((await login('alice', PASSWORD)).status).toBe(500);

    vi.mocked(queries.getUserByUsername).mockResolvedValue(undefined);
    expect((await login('alice', 'wrong')).status).toBe(401);
  });

  it('still logs in when Redis is down', async () => {
    fake.redis.runScript = async () => {
      throw new Error('Redis is not ready');
    };
    await failLogins(6, 'alice');
    expect((await login('alice', PASSWORD)).status).toBe(200);
  });
});
