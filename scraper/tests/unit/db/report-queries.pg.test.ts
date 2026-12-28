/**
 * Behaviour tests for the report queries against a real PostgreSQL.
 *
 * They run only when SCRAPER_TEST_DATABASE_URL points at a server where the
 * test may create and drop databases (see theater-queries.pg.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createScrapeReport, pickUpScrapeReport, touchHeartbeat } from '../../../src/db/report-queries.js';
import type { DB } from '../../../src/db/client.js';
import { createMigratedDatabase, type TestDatabase } from '../../_helpers/pg-database.js';

const databaseUrl = process.env.SCRAPER_TEST_DATABASE_URL;
const LOST = JSON.stringify([{ theater_name: 'System', error: 'Job lost', error_type: 'lost' }]);

describe.skipIf(!databaseUrl)('scrape reports (PostgreSQL)', () => {
  let database: TestDatabase;
  let scraper: DB;

  beforeAll(async () => {
    database = await createMigratedDatabase(databaseUrl!, 'test_scraper_reports');
    scraper = await database.connect();
  }, 60_000);

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(async () => {
    await database.client.query('TRUNCATE scrape_attempts, scrape_reports RESTART IDENTITY CASCADE');
  });

  async function insertReport(status: string, parent: number | null = null): Promise<number> {
    const { rows } = await database.client.query(
      `INSERT INTO scrape_reports (started_at, status, trigger_type, parent_report_id)
       VALUES (NOW() - INTERVAL '2 hours', $1, 'manual', $2) RETURNING id`,
      [status, parent]
    );
    return rows[0].id;
  }

  async function insertLost(parent: number | null = null): Promise<number> {
    const id = await insertReport('failed', parent);
    await database.client.query('UPDATE scrape_reports SET completed_at = NOW(), errors = $2 WHERE id = $1', [id, LOST]);
    return id;
  }

  async function reportRow(id: number) {
    const { rows } = await database.client.query(
      `SELECT status, completed_at, errors, heartbeat_at,
              heartbeat_at > NOW() - INTERVAL '1 minute' AS alive,
              started_at < NOW() - INTERVAL '1 hour' AS keeps_its_start
       FROM scrape_reports WHERE id = $1`,
      [id]
    );
    return rows[0];
  }

  const RUNNING = { status: 'running', alive: true, completed_at: null, errors: null };

  it('creates the report of a cron or direct run as running, with a heartbeat', async () => {
    const id = await createScrapeReport(scraper, 'cron');

    expect(await reportRow(id)).toMatchObject(RUNNING);
  });

  describe('touchHeartbeat', () => {
    it('refreshes a running report', async () => {
      const id = await insertReport('running');

      await touchHeartbeat(scraper, id);

      expect(await reportRow(id)).toMatchObject({ alive: true });
    });

    it.each(['queued', 'success', 'failed'])('leaves a %s report alone', async (status) => {
      const id = await insertReport(status);

      await touchHeartbeat(scraper, id);

      expect(await reportRow(id)).toMatchObject({ status, heartbeat_at: null });
    });
  });

  describe('pickUpScrapeReport', () => {
    // `running`: created by a server that does not write `queued` yet.
    it.each(['queued', 'running'])('sets a %s report running, with a heartbeat', async (status) => {
      const id = await insertReport(status);

      expect(await pickUpScrapeReport(scraper, id)).toBe(true);

      expect(await reportRow(id)).toMatchObject({ ...RUNNING, keeps_its_start: true });
    });

    it('runs a job whose report is missing, as before', async () => {
      expect(await pickUpScrapeReport(scraper, 999)).toBe(true);
    });

    it.each([
      ['without parent', async () => null],
      ['whose parent has no other child', () => insertReport('failed')],
    ])('revives a lost report %s', async (_case, parent) => {
      const id = await insertLost(await parent());

      expect(await pickUpScrapeReport(scraper, id)).toBe(true);

      expect(await reportRow(id)).toMatchObject(RUNNING);
    });

    it.each(['queued', 'running', 'success', 'failed'])(
      'refuses a lost report whose parent was resumed by a %s child since',
      async (status) => {
        const parent = await insertReport('failed');
        const id = await insertLost(parent);
        await insertReport(status, parent);
        const before = await reportRow(id);

        expect(await pickUpScrapeReport(scraper, id)).toBe(false);

        expect(await reportRow(id)).toEqual(before);
      }
    );

    it('runs only one of two lost children of a parent', async () => {
      const parent = await insertReport('failed');
      const first = await insertLost(parent);
      const second = await insertLost(parent);

      expect(await pickUpScrapeReport(scraper, first)).toBe(true);
      expect(await pickUpScrapeReport(scraper, second)).toBe(false);
    });

    it('runs one of two lost children picked up together', async () => {
      const parent = await insertReport('failed');
      const children = [await insertLost(parent), await insertLost(parent)];
      const other = await database.connect();

      const picked = await Promise.all([
        pickUpScrapeReport(scraper, children[0]),
        pickUpScrapeReport(other, children[1]),
      ]);

      expect(picked.sort()).toEqual([false, true]);
    });

    it('sees the child that a concurrent resume is creating', async () => {
      const parent = await insertReport('failed');
      const id = await insertLost(parent);

      // What a resume does: it locks the parent, then creates the child.
      const { client } = database;
      await client.query('BEGIN');
      await client.query('SELECT id FROM scrape_reports WHERE id = $1 FOR UPDATE', [parent]);
      await insertReport('queued', parent);
      const pickup = pickUpScrapeReport(scraper, id);
      try {
        await vi.waitFor(async () => {
          const waiting = await client.query(
            `SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
          );
          expect(waiting.rowCount).toBe(1);
        }, 5_000);
      } finally {
        await client.query('COMMIT');
      }

      expect(await pickup).toBe(false);
      expect(await reportRow(id)).toMatchObject({ status: 'failed' });
    });
  });
});
