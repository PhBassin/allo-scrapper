/**
 * Behaviour tests for the resume chain and the life of a report (queued,
 * orphan, lost) against a real PostgreSQL: the routes, the service and the queries run for real; only authentication, rate limits
 * and Redis are replaced.
 *
 * They run only when SERVER_TEST_DATABASE_URL points at a server where the
 * test may create and drop databases (see src/db/migrations.pg.test.ts).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';
import net, { type AddressInfo } from 'net';
import type Redis from 'ioredis';
import pg from 'pg';
import type { DB } from '../db/index.js';
import type { ScrapeReport } from '../db/report-queries.js';
import type { ScrapeAttempt } from '../db/scrape-attempt-queries.js';
import { connectClient, dropTestDatabase } from '../test-utils/pg-database.js';

const databaseUrl = process.env.SERVER_TEST_DATABASE_URL;
const publishJob = vi.fn();
const publishAddTheaterJob = vi.fn();
const healthyRedis = { publishJob, publishAddTheaterJob, isAvailable: async () => true };
let redisClient: object = healthyRedis;

vi.mock('../middleware/auth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../middleware/auth.js')>()),
  requireAuth: (req: any, _res: unknown, next: () => void) => {
    req.user = { id: 1, username: 'admin', role_name: 'admin', is_system_role: true, permissions: [] };
    next();
  },
}));
vi.mock('../middleware/permission.js', () => ({
  requirePermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/rate-limit.js', () => ({
  scraperLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  protectedLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../services/redis-client.js', () => ({ getRedisClient: () => redisClient }));
vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

describe.skipIf(!databaseUrl)('resume chain (PostgreSQL)', () => {
  const databaseName = `test_resume_${process.pid}_${Date.now()}`;
  let admin: pg.Client;
  /** A connection of the test's own, outside the server's pool. */
  let client: pg.Client;
  let db: DB;
  let app: Express;

  beforeAll(async () => {
    admin = await connectClient(databaseUrl!);
    await admin.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${databaseName}`;
    client = new pg.Client({ connectionString: url.toString() });
    await client.connect();

    // The pool reads its connection settings when internal/client.js loads.
    vi.stubEnv('DATABASE_URL', url.toString());
    vi.resetModules();
    ({ db } = await import('../db/internal/client.js'));
    vi.unstubAllEnvs();
    const { runMigrations } = await import('../db/migrations.js');
    await db.withSession((session) => runMigrations(session as unknown as DB));

    const { default: scraperRouter } = await import('./scraper.js');
    const { default: reportsRouter } = await import('./reports.js');
    const { errorHandler } = await import('../middleware/error-handler.js');
    app = express();
    app.set('db', db);
    app.use('/api/scraper', scraperRouter);
    app.use('/api/reports', reportsRouter);
    app.use(errorHandler);
  }, 60_000);

  afterAll(async () => {
    try {
      await dropTestDatabase(admin, databaseName, [db, client]);
    } finally {
      await admin?.end();
    }
  });

  beforeEach(async () => {
    publishJob.mockReset().mockResolvedValue(1);
    await client.query('TRUNCATE scrape_attempts, scrape_reports, theaters RESTART IDENTITY CASCADE');
    await client.query(`INSERT INTO theaters (id, name) VALUES ('C0001', 'Le Champo'), ('C0002', 'Reflet Médicis')`);
  });

  async function insertReport(status: ScrapeReport['status'], parentReportId: number | null = null): Promise<number> {
    const result = await client.query(
      `INSERT INTO scrape_reports (started_at, status, trigger_type, parent_report_id)
       VALUES (NOW(), $1, 'manual', $2) RETURNING id`,
      [status, parentReportId]
    );
    return result.rows[0].id;
  }

  async function insertAttempt(reportId: number, theaterId: string, date: string, status: ScrapeAttempt['status']) {
    await client.query(
      'INSERT INTO scrape_attempts (report_id, theater_id, date, status) VALUES ($1, $2, $3, $4)',
      [reportId, theaterId, date, status]
    );
  }

  /** A finished report with one success and one pair left to resume. */
  async function insertResumableReport(parentReportId: number | null = null): Promise<number> {
    const id = await insertReport('partial_success', parentReportId);
    await insertAttempt(id, 'C0001', '2026-03-10', 'success');
    await insertAttempt(id, 'C0001', '2026-03-11', 'failed');
    return id;
  }

  async function childrenOf(reportId: number): Promise<number[]> {
    const result = await client.query('SELECT id FROM scrape_reports WHERE parent_report_id = $1 ORDER BY id', [reportId]);
    return result.rows.map((r) => r.id);
  }

  async function reportRow(id: number): Promise<ScrapeReport & { heartbeat_at: Date | null }> {
    return (await client.query('SELECT * FROM scrape_reports WHERE id = $1', [id])).rows[0];
  }

  /** A `running` report whose scraper died 6 minutes ago, in the middle of its run. */
  async function insertKilledReport(): Promise<number> {
    const id = await insertReport('running');
    await client.query(
      `UPDATE scrape_reports SET started_at = NOW() - INTERVAL '1 hour', heartbeat_at = NOW() - INTERVAL '6 minutes' WHERE id = $1`,
      [id]
    );
    await insertAttempt(id, 'C0001', '2026-03-10', 'success');
    await insertAttempt(id, 'C0001', '2026-03-11', 'pending');
    await insertAttempt(id, 'C0002', '2026-03-10', 'not_attempted');
    return id;
  }

  /** A child whose job has waited in the queue for more than 1 hour. */
  async function insertStaleQueuedChild(parentReportId: number): Promise<number> {
    const id = await insertReport('queued', parentReportId);
    await client.query(`UPDATE scrape_reports SET started_at = NOW() - INTERVAL '61 minutes' WHERE id = $1`, [id]);
    return id;
  }

  /** A child whose scraper died before it recorded any attempt. */
  async function insertChildKilledAtOnce(parentReportId: number): Promise<number> {
    const id = await insertReport('running', parentReportId);
    await client.query(`UPDATE scrape_reports SET heartbeat_at = NOW() - INTERVAL '6 minutes' WHERE id = $1`, [id]);
    return id;
  }

  const resume = (reportId: number) => request(app).post(`/api/scraper/resume/${reportId}`);

  it('resumes a report into one child holding the parent link', async () => {
    const parent = await insertResumableReport();

    const response = await resume(parent);

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ parentReportId: parent, pendingAttempts: 1, queueDepth: 1 });
    expect(await childrenOf(parent)).toEqual([response.body.data.reportId]);
  });

  it.each(['queued', 'running', 'success', 'partial_success', 'failed', 'rate_limited'] as const)(
    'answers 409 with the child id when the child is %s',
    async (childStatus) => {
      const parent = await insertResumableReport();
      const child = await insertReport(childStatus, parent);

      const response = await resume(parent);

      expect(response.status).toBe(409);
      expect(response.body).toEqual({
        success: false,
        error: 'Report already resumed',
        details: [{ resumedByReportId: child }],
      });
      expect(await childrenOf(parent)).toEqual([child]);
      expect(publishJob).not.toHaveBeenCalled();
    }
  );

  it('names the most recent child of a report resumed several times before the chain rule', async () => {
    const parent = await insertResumableReport();
    await insertReport('failed', parent);
    const latest = await insertReport('success', parent);

    const response = await resume(parent);

    expect(response.status).toBe(409);
    expect(response.body.details).toEqual([{ resumedByReportId: latest }]);
  });

  it('answers 409 without a child id while the report is still running', async () => {
    const parent = await insertReport('running');
    await insertAttempt(parent, 'C0001', '2026-03-10', 'failed');

    const response = await resume(parent);

    expect(response.status).toBe(409);
    expect(response.body).toEqual({ success: false, error: 'Report is still running' });
    expect(await childrenOf(parent)).toEqual([]);
  });

  it('answers 409 without a child id while the report is still queued', async () => {
    const parent = await insertReport('queued');

    const response = await resume(parent);

    expect(response.status).toBe(409);
    expect(response.body).toEqual({ success: false, error: 'Report is still queued' });
    expect(await childrenOf(parent)).toEqual([]);
  });

  it('answers 404 for an unknown report', async () => {
    expect((await resume(999)).status).toBe(404);
  });

  it('gives two concurrent resumes one child, one 409 and one job', async () => {
    const parent = await insertResumableReport();

    // Hold the parent row so that both requests are in flight, each on its own
    // connection and past every check it makes without the lock, before either
    // may go on: the outcome does not depend on their timing.
    await client.query('BEGIN');
    await client.query('SELECT id FROM scrape_reports WHERE id = $1 FOR UPDATE', [parent]);
    const inFlight = Promise.all([resume(parent), resume(parent)]);
    try {
      await vi.waitFor(async () => {
        const waiting = await admin.query(
          `SELECT pid FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'`,
          [databaseName]
        );
        expect(waiting.rowCount).toBe(2);
      }, 5_000);
    } finally {
      await client.query('COMMIT');
    }
    const responses = await inFlight;

    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    const created = responses.find((r) => r.status === 200)!.body.data.reportId;
    const refused = responses.find((r) => r.status === 409)!;
    expect(refused.body.details).toEqual([{ resumedByReportId: created }]);
    expect(await childrenOf(parent)).toEqual([created]);
    expect(publishJob).toHaveBeenCalledTimes(1);
  });

  it("carries only the last link's resumable attempts", async () => {
    const root = await insertReport('rate_limited');
    await insertAttempt(root, 'C0001', '2026-03-10', 'failed');
    await insertAttempt(root, 'C0001', '2026-03-11', 'rate_limited');
    await insertAttempt(root, 'C0002', '2026-03-10', 'not_attempted');
    const last = await insertReport('partial_success', root);
    await insertAttempt(last, 'C0001', '2026-03-10', 'success');
    await insertAttempt(last, 'C0001', '2026-03-11', 'failed');
    await insertAttempt(last, 'C0002', '2026-03-10', 'success');

    const response = await resume(last);

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ parentReportId: last, pendingAttempts: 1 });
    expect(publishJob.mock.calls[0][0].options).toEqual({
      resumeMode: true,
      pendingAttempts: [{ theater_id: 'C0001', date: '2026-03-11' }],
    });
  });

  it('resumes a report whose only problem is a partial date', async () => {
    const parent = await insertReport('partial_success');
    await insertAttempt(parent, 'C0001', '2026-03-10', 'success');
    await insertAttempt(parent, 'C0001', '2026-03-11', 'partial');

    const response = await resume(parent);

    expect(response.status).toBe(200);
    expect(publishJob.mock.calls[0][0].options.pendingAttempts).toEqual([
      { theater_id: 'C0001', date: '2026-03-11' },
    ]);
  });

  it('leaves the report resumable when the job cannot be published', async () => {
    const parent = await insertResumableReport();
    publishJob.mockRejectedValueOnce(new Error('Redis down'));

    expect((await resume(parent)).status).toBe(500);
    expect(await childrenOf(parent)).toEqual([]);

    expect((await resume(parent)).status).toBe(200);
  });

  it('answers 503 and creates no child while Redis is down', async () => {
    const parent = await insertResumableReport();
    // The real client, on a port nothing listens on.
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    const { RedisClient } = await vi.importActual<typeof import('../services/redis-client.js')>(
      '../services/redis-client.js'
    );
    const downRedis = new RedisClient(`redis://127.0.0.1:${port}`);
    const connections = Object.values(downRedis) as Redis[];
    connections.forEach((connection) => connection.on('error', () => {}));
    redisClient = downRedis;
    try {
      const response = await resume(parent);

      expect(response.status).toBe(503);
      expect(response.body).toEqual({ success: false, error: 'Job queue unavailable' });
      expect(await childrenOf(parent)).toEqual([]);
    } finally {
      redisClient = healthyRedis;
      connections.forEach((connection) => connection.disconnect());
    }

    expect((await resume(parent)).status).toBe(200);
  });

  it.each([
    ['has an attempt', (id: number) => insertAttempt(id, 'C0001', '2026-03-11', 'success')],
    ['is already running', (id: number) => client.query(`UPDATE scrape_reports SET status = 'running' WHERE id = $1`, [id])],
    ['is already finished', (id: number) => client.query(`UPDATE scrape_reports SET status = 'failed' WHERE id = $1`, [id])],
  ])('keeps a child whose publish failed but which %s', async (_label, startRun) => {
    const parent = await insertResumableReport();
    // Redis took the job, the scraper started on it, then the reply was lost.
    publishJob.mockImplementationOnce(async ({ reportId }: { reportId: number }) => {
      await startRun(reportId);
      throw new Error('Connection is closed.');
    });

    expect((await resume(parent)).status).toBe(500);

    const [child, ...others] = await childrenOf(parent);
    expect(child).toBeDefined();
    expect(others).toEqual([]);
    expect((await resume(parent)).body.details).toEqual([{ resumedByReportId: child }]);
  });

  it('rolls back and gives the connection back when the child cannot be created', async () => {
    const parent = await insertResumableReport();
    await client.query('ALTER TABLE scrape_reports ADD CONSTRAINT no_child CHECK (parent_report_id IS NULL)');
    try {
      // More failures than the pool has connections (10): a leak would hang.
      for (let i = 0; i < 12; i++) {
        expect((await resume(parent)).status).toBe(500);
      }
    } finally {
      await client.query('ALTER TABLE scrape_reports DROP CONSTRAINT no_child');
    }

    expect(publishJob).not.toHaveBeenCalled();
    expect((await resume(parent)).status).toBe(200);
  });

  describe('a report whose job goes to Redis', () => {
    it.each([
      ['a trigger', async () => (await request(app).post('/api/scraper/trigger')).body.data.reportId],
      ['a resume', async () => (await resume(await insertResumableReport())).body.data.reportId],
      ['an added theater', async () => {
        const { TheaterService } = await import('../services/theater-service.js');
        await new TheaterService(db).addTheaterViaUrl('https://www.allocine.fr/seance/salle_gen_csalle=C0072.html');
        return publishAddTheaterJob.mock.lastCall![0];
      }],
    ])('is created queued, without heartbeat, by %s', async (_case, create) => {
      const id = await create();

      expect(await reportRow(id)).toMatchObject({ status: 'queued', heartbeat_at: null, completed_at: null });
    });
  });

  describe('a run killed in the middle', () => {
    it('is resumable, for its unfinished pairs only', async () => {
      const killed = await insertKilledReport();

      const response = await resume(killed);

      expect(response.status).toBe(200);
      expect(publishJob.mock.calls[0][0].options.pendingAttempts).toEqual([
        { theater_id: 'C0001', date: '2026-03-11' },
        { theater_id: 'C0002', date: '2026-03-10' },
      ]);
      expect(await childrenOf(killed)).toEqual([response.body.data.reportId]);
    });

    it.each<[string, (id: number) => string, (data: any, id: number) => unknown]>([
      ['the list', () => '/api/reports', (data, id) => data.items.find((r: ScrapeReport) => r.id === id).status],
      ['the report', (id) => `/api/reports/${id}`, (data) => data.status],
      ['the details', (id) => `/api/reports/${id}/details`, (data) => data.report.status],
      ['the scraper status', () => '/api/scraper/status', (data) => data.latestReport.status],
    ])('is closed before %s is read', async (_case, path, status) => {
      const killed = await insertKilledReport();

      const response = await request(app).get(path(killed));

      expect(response.status).toBe(200);
      expect(status(response.body.data, killed)).toBe('partial_success');
    });

    it('shows its interrupted date and its resumable dates in the details', async () => {
      const killed = await insertKilledReport();

      const { data } = (await request(app).get(`/api/reports/${killed}/details`)).body;

      expect(data.resumable_count).toBe(2);
      expect(data.summary).toMatchObject({ successful: 1, failed: 1, not_attempted: 1, pending: 0 });
      expect(data.attempts.C0001[1]).toMatchObject({ status: 'failed', error_type: 'interrupted' });
    });

    it('is still readable when it cannot be closed', async () => {
      const killed = await insertKilledReport();
      await client.query(`ALTER TABLE scrape_reports ADD CONSTRAINT no_end CHECK (completed_at IS NULL)`);
      try {
        const response = await request(app).get(`/api/reports/${killed}`);

        expect(response.status).toBe(200);
        expect(response.body.data.status).toBe('running');
      } finally {
        await client.query('ALTER TABLE scrape_reports DROP CONSTRAINT no_end');
      }
    });
  });

  it.each([['queued', true], ['running', true], ['success', false]] as const)(
    'says whether a scrape is running when the latest report is %s',
    async (status, isRunning) => {
      await insertReport(status);

      const response = await request(app).get('/api/scraper/status');

      expect(response.body.data).toMatchObject({ isRunning, latestReport: { status } });
    }
  );

  it.each([
    [true, 'a report runs behind a more recent, finished one', ['running', 'success']],
    [true, 'a report waits behind a more recent, finished one', ['queued', 'success']],
    [false, 'every report is finished', ['partial_success', 'success']],
    [false, 'there is no report', []],
  ] as const)('answers isRunning %s when %s', async (isRunning, _case, statuses) => {
    for (const status of statuses) await insertReport(status);

    const { data } = (await request(app).get('/api/scraper/status')).body;

    expect(data.isRunning).toBe(isRunning);
    expect(data.latestReport?.status).toBe(statuses.at(-1));
  });

  it('still counts a resume that ran to its end without anything to scrape', async () => {
    const parent = await insertResumableReport();
    const child = await insertReport('failed', parent);
    await client.query('UPDATE scrape_reports SET errors = $2 WHERE id = $1', [
      child, JSON.stringify([{ theater_name: 'System', theater_id: 'system', error: 'Resume recorded no attempt' }]),
    ]);

    expect((await resume(parent)).body.details).toEqual([{ resumedByReportId: child }]);
  });

  it('still counts a child interrupted after its first attempt', async () => {
    const parent = await insertResumableReport();
    const child = await insertChildKilledAtOnce(parent);
    await insertAttempt(child, 'C0001', '2026-03-11', 'pending');

    expect((await resume(parent)).body.details).toEqual([{ resumedByReportId: child }]);
  });

  describe('with a child that resumed nothing', () => {
    it.each([
      ['lost', insertStaleQueuedChild],
      ['interrupted before its first attempt', insertChildKilledAtOnce],
    ])('resumes the parent again, and links it to the new child: %s', async (_case, insertChild) => {
      const parent = await insertResumableReport();
      const lost = await insertChild(parent);

      const response = await resume(parent);

      expect(response.status).toBe(200);
      const child = response.body.data.reportId;
      expect(await childrenOf(parent)).toEqual([lost, child]);
      expect(await reportRow(lost)).toMatchObject({ status: 'failed' });
      expect((await request(app).get(`/api/reports/${parent}`)).body.data.resumed_by_report_id).toBe(child);
      expect((await resume(parent)).body.details).toEqual([{ resumedByReportId: child }]);
    });

    it('names the other child when it is the older one', async () => {
      const parent = await insertResumableReport();
      const finished = await insertReport('success', parent);
      await insertStaleQueuedChild(parent);

      expect((await resume(parent)).body.details).toEqual([{ resumedByReportId: finished }]);
      expect((await request(app).get(`/api/reports/${parent}`)).body.data.resumed_by_report_id).toBe(finished);
    });

    it('refuses the resume when the scraper takes the lost job meanwhile', async () => {
      const parent = await insertResumableReport();
      const child = await insertStaleQueuedChild(parent);
      await request(app).get('/api/reports');
      expect(await reportRow(child)).toMatchObject({ status: 'failed' });

      // What a pickup does: it locks the parent, then its own report.
      await client.query('BEGIN');
      await client.query('SELECT id FROM scrape_reports WHERE id = $1 FOR UPDATE', [parent]);
      const inFlight = resume(parent).then((response) => response);
      try {
        await vi.waitFor(async () => {
          const waiting = await admin.query(
            `SELECT pid FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'`,
            [databaseName]
          );
          expect(waiting.rowCount).toBe(1);
        }, 5_000);
        await client.query(
          `UPDATE scrape_reports SET status = 'running', heartbeat_at = NOW(), completed_at = NULL, errors = NULL WHERE id = $1`,
          [child]
        );
      } finally {
        await client.query('COMMIT');
      }

      const response = await inFlight;
      expect(response.status).toBe(409);
      expect(response.body.details).toEqual([{ resumedByReportId: child }]);
      expect(await childrenOf(parent)).toEqual([child]);
    });
  });

  describe('parent and child links in the report API', () => {
    async function linksFrom(path: string, pick: (data: any) => any) {
      const response = await request(app).get(path);
      expect(response.status).toBe(200);
      const { parent_report_id, resumed_by_report_id } = pick(response.body.data);
      return { parent_report_id, resumed_by_report_id };
    }

    /** The links of a report as each of the three endpoints returns them. */
    async function linksOf(id: number) {
      return {
        list: await linksFrom('/api/reports', (data) => data.items.find((r: ScrapeReport) => r.id === id)),
        report: await linksFrom(`/api/reports/${id}`, (data) => data),
        details: await linksFrom(`/api/reports/${id}/details`, (data) => data.report),
      };
    }

    function everywhere(parent_report_id: number | null, resumed_by_report_id: number | null) {
      const links = { parent_report_id, resumed_by_report_id };
      return { list: links, report: links, details: links };
    }

    it('gives each link of a chain its parent and its child, null when none', async () => {
      const root = await insertReport('failed');
      const middle = await insertReport('failed', root);
      const last = await insertReport('success', middle);

      expect(await linksOf(root)).toEqual(everywhere(null, middle));
      expect(await linksOf(middle)).toEqual(everywhere(root, last));
      expect(await linksOf(last)).toEqual(everywhere(middle, null));
    });

    it('names the most recent child of a report resumed several times, and lists it once', async () => {
      const root = await insertReport('failed');
      await insertReport('failed', root);
      const latest = await insertReport('success', root);

      expect(await linksOf(root)).toEqual(everywhere(null, latest));
      const list = await request(app).get('/api/reports');
      expect(list.body.data.items).toHaveLength(3);
      expect(list.body.data.total).toBe(3);
    });

    it('ignores a lost child', async () => {
      const root = await insertReport('failed');
      const lost = await insertStaleQueuedChild(root);

      expect(await linksOf(root)).toEqual(everywhere(null, null));
      expect(await linksOf(lost)).toEqual(everywhere(root, null));
    });

    it('finds the child even when the filters or the page leave it out of the list', async () => {
      const root = await insertReport('failed');
      const child = await insertReport('success', root);

      const filtered = await request(app).get('/api/reports?status=failed&triggerType=manual');

      expect(filtered.body.data.items).toHaveLength(1);
      expect(filtered.body.data.items[0]).toMatchObject({ id: root, resumed_by_report_id: child });
    });
  });
});
