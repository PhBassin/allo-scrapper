/**
 * Behaviour tests for the orphan sweep of `allo-scrapper-scraper-protocol`
 * against a real PostgreSQL. They live here because that package has no
 * PostgreSQL client.
 *
 * They run only when SCRAPER_TEST_DATABASE_URL points at a server where the
 * test may create and drop databases (see theater-queries.pg.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { resumedNothingSql, sweepOrphanReports, type AttemptStatus } from 'allo-scrapper-scraper-protocol';
import type { DB } from '../../../src/db/client.js';
import { createMigratedDatabase, type TestDatabase } from '../../_helpers/pg-database.js';

const databaseUrl = process.env.SCRAPER_TEST_DATABASE_URL;
const NOTHING = { interrupted: [], lost: [], failures: [] };

describe.skipIf(!databaseUrl)('orphan sweep (PostgreSQL)', () => {
  let database: TestDatabase;
  /** Two more connections, as two containers have. */
  let containerA: DB;
  let containerB: DB;

  beforeAll(async () => {
    database = await createMigratedDatabase(databaseUrl!, 'test_scraper_sweep');
    containerA = await database.connect();
    containerB = await database.connect();
    await database.client.query(`INSERT INTO theaters (id, name) VALUES ('C0072', 'Le Grand Rex')`);
  }, 60_000);

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(async () => {
    await database.client.query('TRUNCATE scrape_attempts, scrape_reports RESTART IDENTITY CASCADE');
  });

  /** Ages are PostgreSQL intervals, counted back from now. */
  async function insertReport(report: {
    status: string; startedAgo: string; heartbeatAgo?: string; errors?: unknown; parent?: number;
  }): Promise<number> {
    const { rows } = await database.client.query(
      `INSERT INTO scrape_reports (started_at, heartbeat_at, status, trigger_type, errors, parent_report_id)
       VALUES (NOW() - $1::interval, NOW() - $2::interval, $3, 'manual', $4, $5) RETURNING id`,
      [
        report.startedAgo, report.heartbeatAgo ?? null, report.status,
        report.errors === undefined ? null : JSON.stringify(report.errors), report.parent ?? null,
      ]
    );
    return rows[0].id;
  }

  async function insertAttempts(reportId: number, statuses: AttemptStatus[], attemptedAgo = '1 minute') {
    for (const [i, status] of statuses.entries()) {
      await database.client.query(
        `INSERT INTO scrape_attempts (report_id, theater_id, date, status, attempted_at)
         VALUES ($1, 'C0072', $2, $3, NOW() - $4::interval)`,
        [reportId, `2026-03-${10 + i}`, status, attemptedAgo]
      );
    }
  }

  async function reportRow(id: number) {
    const { rows } = await database.client.query(
      `SELECT *, completed_at = heartbeat_at AS ended_at_heartbeat, completed_at = started_at AS ended_at_start,
              completed_at = (SELECT MAX(attempted_at) FROM scrape_attempts WHERE report_id = id) AS ended_at_attempt,
              completed_at > NOW() - INTERVAL '1 minute' AS ended_now
       FROM scrape_reports WHERE id = $1`,
      [id]
    );
    return rows[0];
  }

  async function attemptRows(id: number) {
    const { rows } = await database.client.query(
      'SELECT status, error_type FROM scrape_attempts WHERE report_id = $1 ORDER BY date', [id]
    );
    return rows;
  }

  async function resumedNothing(id: number): Promise<boolean> {
    const { rows } = await database.client.query(
      `SELECT (${resumedNothingSql('r')}) IS TRUE AS nothing FROM scrape_reports r WHERE id = $1`, [id]
    );
    return rows[0].nothing;
  }

  async function waitForLockWaiters(count: number) {
    await vi.waitFor(async () => {
      const { rowCount } = await database.client.query(
        `SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
      );
      expect(rowCount).toBe(count);
    }, 5_000);
  }

  const interruptedEntry = expect.objectContaining({
    theater_name: 'System', theater_id: 'system', error_type: 'interrupted',
  });

  describe('a running report', () => {
    it('without a sign of life for 5 minutes is closed, its pending attempts interrupted', async () => {
      const id = await insertReport({ status: 'running', startedAgo: '1 hour', heartbeatAgo: '6 minutes' });
      await insertAttempts(id, ['success', 'pending', 'not_attempted']);

      expect(await sweepOrphanReports(containerA)).toEqual({ ...NOTHING, interrupted: [id] });

      expect(await attemptRows(id)).toEqual([
        { status: 'success', error_type: null },
        { status: 'failed', error_type: 'interrupted' },
        { status: 'not_attempted', error_type: null },
      ]);
      expect(await reportRow(id)).toMatchObject({
        status: 'partial_success', ended_at_heartbeat: true, errors: [interruptedEntry],
      });
      expect(await resumedNothing(id)).toBe(false);
    });

    it.each<[string, AttemptStatus[]]>([
      ['rate_limited', ['success', 'rate_limited', 'not_attempted']],
      ['success', ['success', 'success']],
      ['failed', ['pending', 'not_attempted']],
      ['partial_success', ['partial', 'not_attempted']],
      ['failed', []],
    ])('ends %s with the attempts %j', async (status, attempts) => {
      const id = await insertReport({ status: 'running', startedAgo: '1 hour', heartbeatAgo: '6 minutes' });
      await insertAttempts(id, attempts);

      await sweepOrphanReports(containerA);

      expect(await reportRow(id)).toMatchObject({ status, errors: [interruptedEntry] });
      expect(await resumedNothing(id)).toBe(attempts.length === 0);
    });

    it('keeps the errors it already had', async () => {
      const known = { theater_name: 'Le Grand Rex', error: 'HTTP 503' };
      const id = await insertReport({
        status: 'running', startedAgo: '1 hour', heartbeatAgo: '6 minutes', errors: [known],
      });

      await sweepOrphanReports(containerA);

      expect((await reportRow(id)).errors).toEqual([known, interruptedEntry]);
    });

    it('with a fresh heartbeat is untouched, however old it is', async () => {
      const id = await insertReport({ status: 'running', startedAgo: '3 hours', heartbeatAgo: '4 minutes' });
      await insertAttempts(id, ['pending'], '10 minutes');

      expect(await sweepOrphanReports(containerA)).toEqual(NOTHING);

      expect(await reportRow(id)).toMatchObject({ status: 'running', completed_at: null, errors: null });
      expect(await attemptRows(id)).toEqual([{ status: 'pending', error_type: null }]);
    });

    it('without any heartbeat counts from its start', async () => {
      const young = await insertReport({ status: 'running', startedAgo: '4 minutes' });
      const withAttempts = await insertReport({ status: 'running', startedAgo: '9 days' });
      await insertAttempts(withAttempts, ['success', 'pending'], '8 days');
      const withoutAttempts = await insertReport({ status: 'running', startedAgo: '9 days' });

      expect(await sweepOrphanReports(containerA)).toEqual({
        ...NOTHING, interrupted: [withAttempts, withoutAttempts],
      });

      expect(await reportRow(young)).toMatchObject({ status: 'running' });
      expect(await reportRow(withAttempts)).toMatchObject({ status: 'partial_success', ended_at_attempt: true });
      expect(await reportRow(withoutAttempts)).toMatchObject({ status: 'failed', ended_at_start: true });
    });
  });

  describe('a queued report', () => {
    it('younger than 1 hour is untouched', async () => {
      const id = await insertReport({ status: 'queued', startedAgo: '59 minutes' });

      expect(await sweepOrphanReports(containerA)).toEqual(NOTHING);

      expect(await reportRow(id)).toMatchObject({ status: 'queued', completed_at: null });
    });

    it('older than 1 hour is lost', async () => {
      const id = await insertReport({ status: 'queued', startedAgo: '61 minutes' });

      expect(await sweepOrphanReports(containerA)).toEqual({ ...NOTHING, lost: [id] });

      expect(await reportRow(id)).toMatchObject({
        status: 'failed',
        ended_now: true,
        errors: [expect.objectContaining({ theater_name: 'System', error_type: 'lost' })],
      });
      expect(await resumedNothing(id)).toBe(true);
    });

    // Its run started, but the scraper could not write `running`.
    it('that has attempts is an interrupted run, not a lost job', async () => {
      const id = await insertReport({ status: 'queued', startedAgo: '61 minutes' });
      await insertAttempts(id, ['success', 'pending']);

      expect(await sweepOrphanReports(containerA)).toEqual({ ...NOTHING, interrupted: [id] });

      expect(await reportRow(id)).toMatchObject({ status: 'partial_success', errors: [interruptedEntry] });
      expect(await resumedNothing(id)).toBe(false);
    });
  });

  it('never touches a finished report', async () => {
    const statuses = ['success', 'partial_success', 'failed', 'rate_limited'];
    for (const status of statuses) await insertReport({ status, startedAgo: '9 days' });

    expect(await sweepOrphanReports(containerA)).toEqual(NOTHING);

    const { rows } = await database.client.query('SELECT status FROM scrape_reports ORDER BY id');
    expect(rows.map((r) => r.status)).toEqual(statuses);
  });

  it('does not take a report that its own run failed for a swept one', async () => {
    const id = await insertReport({ status: 'failed', startedAgo: '1 hour' });
    const other = await insertReport({ status: 'failed', startedAgo: '1 hour', errors: [{ error: 'Job lost' }] });

    expect(await resumedNothing(id)).toBe(false);
    expect(await resumedNothing(other)).toBe(false);
  });

  describe('with several containers', () => {
    it.each([
      ['a heartbeat', 'running', `UPDATE scrape_reports SET heartbeat_at = NOW() WHERE id = $1`],
      ['a pickup', 'queued', `UPDATE scrape_reports SET status = 'running', heartbeat_at = NOW() WHERE id = $1`],
    ])('leaves a report alone when %s lands before the lock', async (_case, status, sign) => {
      const id = await insertReport({ status, startedAgo: '2 hours' });

      await containerB.query('BEGIN');
      await containerB.query(sign, [id]);
      const sweep = sweepOrphanReports(containerA);
      await waitForLockWaiters(1);
      await containerB.query('COMMIT');

      expect(await sweep).toEqual(NOTHING);
      expect(await reportRow(id)).toMatchObject({ status: 'running', completed_at: null, errors: null });
    });

    it('makes a second sweep wait, then see the swept report', async () => {
      const id = await insertReport({ status: 'running', startedAgo: '1 hour', heartbeatAgo: '6 minutes' });
      await insertAttempts(id, ['pending']);
      let commit!: () => void;
      const gate = new Promise<void>((resolve) => { commit = resolve; });
      const paused = {
        query: containerA.query,
        transaction: <T>(fn: (tx: never) => Promise<T>) =>
          containerA.transaction(async (tx) => {
            const result = await fn(tx as never);
            await gate;
            return result;
          }),
      };

      const first = sweepOrphanReports(paused as never);
      await vi.waitFor(async () => {
        const { rowCount } = await database.client.query(
          `SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction'`
        );
        expect(rowCount).toBe(1);
      }, 5_000);
      const second = sweepOrphanReports(containerB).then(async (result) => ({
        result,
        seen: (await containerB.query('SELECT status FROM scrape_reports WHERE id = $1', [id])).rows[0].status,
      }));
      await waitForLockWaiters(1);
      commit();

      expect(await first).toEqual({ ...NOTHING, interrupted: [id] });
      expect(await second).toEqual({ result: NOTHING, seen: 'failed' });
      expect((await reportRow(id)).errors).toHaveLength(1);
    });
  });
});
