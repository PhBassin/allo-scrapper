import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { errorHandler } from '../middleware/error-handler.js';
import schedulesRouter from './scraper-schedules.js';

const redis = vi.hoisted(() => ({
  publishScheduleChange: vi.fn(),
  publishJob: vi.fn(),
}));

vi.mock('../services/redis-client.js', () => ({ getRedisClient: () => redis }));

vi.mock('../middleware/rate-limit.js', () => ({
  protectedLimiter: (_req: any, _res: any, next: any) => next(),
}));

const TOKEN_VERSION_QUERY = 'SELECT token_version FROM users';
const SCHEDULE = {
  id: 1, name: 'Nightly', cron_expression: '0 3 * * *', enabled: true, target_theaters: null,
};

const LIST = 'scraper:schedules:list';
const CREATE = 'scraper:schedules:create';
const UPDATE = 'scraper:schedules:update';
const DELETE = 'scraper:schedules:delete';

type Method = 'get' | 'post' | 'put' | 'delete';
const ROUTES: Array<{ method: Method; path: string; permission: string; status: number; body?: object }> = [
  { method: 'get', path: '/schedules', permission: LIST, status: 200 },
  { method: 'get', path: '/schedules/1', permission: LIST, status: 200 },
  { method: 'post', path: '/schedules', permission: CREATE, status: 201, body: { name: 'Nightly', cron_expression: '0 3 * * *' } },
  { method: 'put', path: '/schedules/1', permission: UPDATE, status: 200, body: { enabled: false } },
  { method: 'delete', path: '/schedules/1', permission: DELETE, status: 204 },
  { method: 'post', path: '/schedules/1/trigger', permission: UPDATE, status: 200 },
];

// The real requireAuth, requirePermission, service and queries run: only the
// answers of PostgreSQL and Redis are simulated.
describe('Routes - Scrape schedules', () => {
  const query = vi.fn();
  let app: express.Express;

  beforeEach(() => {
    vi.clearAllMocks();
    query.mockImplementation(async (sql: string) =>
      sql.includes(TOKEN_VERSION_QUERY) ? { rows: [{ token_version: 1 }] } : { rows: [SCHEDULE] });
    redis.publishJob.mockResolvedValue(1);
    app = express();
    app.use(express.json());
    app.set('db', { query });
    app.use('/api/scraper', schedulesRouter);
    app.use(errorHandler);
  });

  function send(route: { method: Method; path: string; body?: object }, user?: { permissions: string[]; admin?: boolean }) {
    const req = request(app)[route.method](`/api/scraper${route.path}`);
    if (user) {
      const token = jwt.sign({
        id: 7,
        username: 'alice',
        role_name: user.admin ? 'admin' : 'custom',
        is_system_role: user.admin ?? false,
        permissions: user.permissions,
        ver: 1,
      }, process.env.JWT_SECRET!);
      req.set('Authorization', `Bearer ${token}`);
    }
    return req.send(route.body);
  }

  function expectNothingDone() {
    const queries = query.mock.calls.map(([sql]) => sql as string);
    expect(queries.filter((sql) => !sql.includes(TOKEN_VERSION_QUERY))).toEqual([]);
    expect(redis.publishScheduleChange).not.toHaveBeenCalled();
    expect(redis.publishJob).not.toHaveBeenCalled();
  }

  describe.each(ROUTES)('$method $path', (route) => {
    it('answers 401 without a login', async () => {
      const response = await send(route);

      expect(response.status).toBe(401);
      expectNothingDone();
    });

    it.each([
      ['no permission', []],
      ['the other schedule permissions', [LIST, CREATE, UPDATE, DELETE].filter((p) => p !== route.permission)],
      ['the scrape permissions', ['scraper:trigger', 'scraper:trigger_single']],
    ])('answers 403 and does nothing with %s', async (_case, permissions) => {
      const response = await send(route, { permissions });

      expect(response.status).toBe(403);
      expect(response.body).toEqual({ success: false, error: 'Permission denied' });
      expectNothingDone();
    });

    it(`is allowed with ${route.permission}`, async () => {
      expect((await send(route, { permissions: [route.permission] })).status).toBe(route.status);
    });

    it('is allowed for the administrator', async () => {
      expect((await send(route, { permissions: [], admin: true })).status).toBe(route.status);
    });
  });

  describe('a name already taken', () => {
    const user = { permissions: [CREATE, UPDATE] };

    // The code is what identifies the error: PostgreSQL translates its messages
    it.each([
      ['POST', ROUTES[2], 'INSERT INTO scrape_schedules'],
      ['PUT', { ...ROUTES[3], body: { name: 'Nightly' } }, 'UPDATE scrape_schedules'],
    ] as const)('answers 400 to %s and publishes nothing', async (_method, route, failing) => {
      query.mockImplementation(async (sql: string) => {
        if (sql.includes(TOKEN_VERSION_QUERY)) return { rows: [{ token_version: 1 }] };
        if (sql.includes(failing)) throw Object.assign(new Error('clé dupliquée'), { code: '23505' });
        return { rows: [SCHEDULE] };
      });

      const response = await send(route, user);

      expect(response.status).toBe(400);
      expect(response.body).toEqual({ success: false, error: 'Schedule name already exists' });
      expect(redis.publishScheduleChange).not.toHaveBeenCalled();
    });

    it('still answers 500 to POST when the database fails for another reason', async () => {
      query.mockImplementation(async (sql: string) => {
        if (sql.includes(TOKEN_VERSION_QUERY)) return { rows: [{ token_version: 1 }] };
        throw new Error('connection lost');
      });

      const response = await send(ROUTES[2], user);

      expect(response.status).toBe(500);
      expect(redis.publishScheduleChange).not.toHaveBeenCalled();
    });
  });
});
