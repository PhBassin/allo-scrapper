/**
 * Behaviour tests for the scrape attempt queries against a real PostgreSQL.
 *
 * They run only when SERVER_TEST_DATABASE_URL points at a server where the
 * test may create and drop databases (see migrations.pg.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import type { DB } from './index.js';
import { runMigrations } from './migrations.js';
import {
  createScrapeAttempt,
  getPendingScrapeAttempts,
  getScrapeAttempt,
  getScrapeAttemptsByReport,
  updateScrapeAttempt,
} from './scrape-attempt-queries.js';

const databaseUrl = process.env.SERVER_TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)('scrape attempts (PostgreSQL)', () => {
  const databaseName = `test_server_attempts_${process.pid}_${Date.now()}`;
  let admin: pg.Client;
  let client: pg.Client;
  let db: DB;
  let reportId: number;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${databaseName}`;
    client = new pg.Client({ connectionString: url.toString() });
    await client.connect();
    db = { query: (text: string, params?: unknown[]) => client.query(text, params) } as unknown as DB;
    await runMigrations(db);
    await client.query(`INSERT INTO theaters (id, name) VALUES ('C0072', 'Le Grand Rex')`);
    const report = await client.query(
      `INSERT INTO scrape_reports (started_at, status, trigger_type) VALUES (NOW(), 'running', 'manual') RETURNING id`
    );
    reportId = report.rows[0].id;
  }, 60_000);

  afterAll(async () => {
    await client?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await admin?.end();
  });

  beforeEach(async () => {
    await client.query('TRUNCATE scrape_attempts');
  });

  const create = (date: string, status?: 'pending' | 'success' | 'partial' | 'failed') =>
    createScrapeAttempt(db, { report_id: reportId, theater_id: 'C0072', date, status });

  it('reads back a partial attempt with its failed movies', async () => {
    const partial = {
      status: 'partial' as const,
      movies_found: 14,
      movies_scraped: 12,
      showtimes_scraped: 40,
      failed_movies: [
        { movie_id: 1, title: `L'Été "froid"`, error: 'value too long' },
        { movie_id: 2, title: 'Amélie {1,2}', error: 'connection reset' },
      ],
    };

    await updateScrapeAttempt(db, await create('2026-12-28'), partial);

    expect(await getScrapeAttempt(db, reportId, 'C0072', '2026-12-28')).toMatchObject(partial);
    expect(await getScrapeAttemptsByReport(db, reportId)).toMatchObject([
      { ...partial, theater_name: 'Le Grand Rex' },
    ]);
  });

  it('clears the failed movies of an attempt that ends success', async () => {
    const id = await create('2026-12-28');
    await updateScrapeAttempt(db, id, {
      status: 'partial', failed_movies: [{ movie_id: 1, title: 'Film', error: 'boom' }],
    });

    await updateScrapeAttempt(db, id, { status: 'success', failed_movies: null });

    // `IS NULL`: a JSON null would read back as null too.
    const { rows } = await client.query(
      'SELECT status, failed_movies IS NULL AS cleared FROM scrape_attempts WHERE id = $1', [id]
    );
    expect(rows).toEqual([{ status: 'success', cleared: true }]);
  });

  it('lists a partial attempt among those to resume, but not a success', async () => {
    await create('2026-12-26', 'success');
    await create('2026-12-27', 'partial');
    await create('2026-12-28', 'failed');

    const pending = await getPendingScrapeAttempts(db, reportId);

    expect(pending.map((a) => `${a.date}:${a.status}`)).toEqual(['2026-12-27:partial', '2026-12-28:failed']);
  });

  it('stores a failed movie whose text holds characters JSONB refuses', async () => {
    await updateScrapeAttempt(db, await create('2026-12-28'), {
      status: 'partial',
      failed_movies: [{ movie_id: 1, title: 'Fi\u0000lm \ud83d 🎬', error: 'bad \udc00 byte \u0000' }],
    });

    expect(await getScrapeAttempt(db, reportId, 'C0072', '2026-12-28')).toMatchObject({
      status: 'partial',
      failed_movies: [{ movie_id: 1, title: 'Fi\ufffdlm \ufffd 🎬', error: 'bad \ufffd byte \ufffd' }],
    });
  });
});
