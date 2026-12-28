/**
 * Behaviour tests for the scrape attempt queries against a real PostgreSQL.
 *
 * They run only when SCRAPER_TEST_DATABASE_URL points at a server where the
 * test may create and drop databases (see theater-queries.pg.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  createScrapeAttempt,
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
});
