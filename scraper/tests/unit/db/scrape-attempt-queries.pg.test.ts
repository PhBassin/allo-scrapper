/**
 * Behaviour tests for the scrape attempt queries against a real PostgreSQL.
 *
 * They run only when SCRAPER_TEST_DATABASE_URL points at a server where the
 * test may create and drop databases (see theater-queries.pg.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import {
  createAttemptPlan,
  createScrapeAttempt,
  deleteUnpublishedAttempts,
  getScrapeAttempt,
  getScrapeAttemptsByReport,
  updateScrapeAttempt,
} from '../../../src/db/scrape-attempt-queries.js';
import { createMigratedDatabase, type TestDatabase } from '../../_helpers/pg-database.js';

const databaseUrl = process.env.SCRAPER_TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)('scrape attempts (PostgreSQL)', () => {
  let database: TestDatabase;
  let reportId: number;

  beforeAll(async () => {
    database = await createMigratedDatabase(databaseUrl!, 'test_scraper_attempts');
    await database.client.query(`INSERT INTO theaters (id, name) VALUES ('C0072', 'Le Grand Rex')`);
    const report = await database.client.query(
      `INSERT INTO scrape_reports (started_at, status, trigger_type) VALUES (NOW(), 'running', 'manual') RETURNING id`
    );
    reportId = report.rows[0].id;
  }, 60_000);

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(async () => {
    await database.client.query('TRUNCATE scrape_attempts');
  });

  const DATE = '2026-12-28';
  const createPending = () =>
    createScrapeAttempt(database.db, { report_id: reportId, theater_id: 'C0072', date: DATE });
  const stored = () => getScrapeAttempt(database.db, reportId, 'C0072', DATE);

  it('reads back a partial attempt with its failed movies', async () => {
    const failed_movies = [
      { movie_id: 1, title: `L'Été "froid"`, error: 'value too long' },
      { movie_id: 2, title: 'Amélie {1,2}', error: 'connection reset' },
    ];

    await updateScrapeAttempt(database.db, await createPending(), {
      status: 'partial', movies_found: 14, movies_scraped: 12, showtimes_scraped: 40, failed_movies,
    });

    const expected = { status: 'partial', movies_found: 14, movies_scraped: 12, showtimes_scraped: 40, failed_movies };
    expect(await stored()).toMatchObject(expected);
    expect(await getScrapeAttemptsByReport(database.db, reportId)).toMatchObject([expected]);
  });

  it('leaves both columns null on an attempt that never set them', async () => {
    await updateScrapeAttempt(database.db, await createPending(), { status: 'failed' });

    expect(await stored()).toMatchObject({ status: 'failed', failed_movies: null, movies_found: null });
  });

  it('clears the failed movies of an attempt that ends success', async () => {
    const id = await createPending();
    await updateScrapeAttempt(database.db, id, {
      status: 'partial', failed_movies: [{ movie_id: 1, title: 'Film', error: 'boom' }],
    });

    await updateScrapeAttempt(database.db, id, { status: 'success', failed_movies: null });

    // `IS NULL`: a JSON null would read back as null too.
    const { rows } = await database.client.query(
      'SELECT status, failed_movies IS NULL AS cleared FROM scrape_attempts WHERE id = $1', [id]
    );
    expect(rows).toEqual([{ status: 'success', cleared: true }]);
  });

  it('stores a failed movie whose text holds characters JSONB refuses', async () => {
    await updateScrapeAttempt(database.db, await createPending(), {
      status: 'partial',
      failed_movies: [{ movie_id: 1, title: 'Fi\u0000lm \ud83d 🎬', error: 'bad \udc00 byte \u0000' }],
    });

    expect(await stored()).toMatchObject({
      status: 'partial',
      failed_movies: [{ movie_id: 1, title: 'Fi\ufffdlm \ufffd 🎬', error: 'bad \ufffd byte \ufffd' }],
    });
  });

  describe('the plan of a run', () => {
    const PLAN = ['2026-12-28', '2026-12-29', '2026-12-30'].map((date) => ({ theater_id: 'C0072', date }));
    const statuses = async () =>
      (await getScrapeAttemptsByReport(database.db, reportId)).map((a) => `${a.date}:${a.status}`);

    it('is inserted as not_attempted, in one statement', async () => {
      const query = vi.fn(database.db.query);

      await createAttemptPlan({ query } as never, reportId, PLAN);

      expect(await statuses()).toEqual(PLAN.map(({ date }) => `${date}:not_attempted`));
      expect(query).toHaveBeenCalledTimes(1);
    });

    it('leaves the attempts already there as they are', async () => {
      await updateScrapeAttempt(database.db, await createPending(), { status: 'success' });

      await createAttemptPlan(database.db, reportId, PLAN);

      expect((await statuses())[0]).toBe('2026-12-28:success');
    });

    it('asks nothing of the database when it is empty', async () => {
      const query = vi.fn();

      await createAttemptPlan({ query } as never, reportId, []);

      expect(query).not.toHaveBeenCalled();
    });

    it('moves a pair from not_attempted to pending when its date starts', async () => {
      await createAttemptPlan(database.db, reportId, PLAN);
      await database.client.query(`UPDATE scrape_attempts SET attempted_at = NOW() - INTERVAL '1 hour'`);

      await createPending();

      expect(await statuses()).toEqual(['2026-12-28:pending', '2026-12-29:not_attempted', '2026-12-30:not_attempted']);
      const { rows } = await database.client.query(
        `SELECT attempted_at > NOW() - INTERVAL '1 minute' AS restamped FROM scrape_attempts ORDER BY date LIMIT 1`
      );
      expect(rows[0].restamped).toBe(true);
    });

    it('loses only the unpublished dates not attempted yet', async () => {
      await createAttemptPlan(database.db, reportId, PLAN);
      await updateScrapeAttempt(database.db, await createPending(), { status: 'success' });

      await deleteUnpublishedAttempts(database.db, reportId, 'C0072', ['2026-12-28', '2026-12-30']);
      await deleteUnpublishedAttempts(database.db, reportId, 'C9999', ['2026-12-29']);

      expect(await statuses()).toEqual(['2026-12-28:success', '2026-12-29:not_attempted']);
    });
  });

  describe('an attempt that already has an error', () => {
    const ERROR = { error_type: 'http_5xx', error_message: 'HTTP 503', http_status_code: 503 };
    const NO_ERROR = { error_type: null, error_message: null, http_status_code: null };

    it('loses it when its date starts again', async () => {
      await updateScrapeAttempt(database.db, await createPending(), { status: 'failed', ...ERROR });

      await createPending();

      expect(await stored()).toMatchObject({ status: 'pending', ...NO_ERROR });
    });

    it('can be cleared by an update', async () => {
      const id = await createPending();
      await updateScrapeAttempt(database.db, id, { status: 'failed', ...ERROR });

      await updateScrapeAttempt(database.db, id, { status: 'success', ...NO_ERROR });

      expect(await stored()).toMatchObject({ status: 'success', ...NO_ERROR });
    });
  });
});
