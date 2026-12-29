/**
 * The e2e seed against a real PostgreSQL holding the real schema.
 *
 * Runs only when SERVER_TEST_DATABASE_URL points at a server where the test may
 * create and drop databases (see src/db/migrations.pg.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type pg from 'pg';
import type { DB } from '../src/db/index.js';
import { getMoviesByDate, getWeeklyMovies, searchMovies } from '../src/db/movie-queries.js';
import { getValidationConstraints } from '../src/db/rate-limit-queries.js';
import { getScrapeReports } from '../src/db/report-queries.js';
import { getTheaterConfigs } from '../src/db/theater-queries.js';
import { getUserByUsername } from '../src/db/user-queries.js';
import { DEFAULT_CONFIG } from '../src/services/rate-limit-source.js';
import { connectClient, dropTestDatabase } from '../src/test-utils/pg-database.js';
import { comparePassword } from '../src/utils/password.js';
import { seedE2e } from './e2e-seed.js';

const databaseUrl = process.env.SERVER_TEST_DATABASE_URL;

vi.mock('../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A Monday: its seven days span two weeks of programs, which start on Wednesdays. */
const TODAY = '2026-03-23';
const DATES = ['2026-03-23', '2026-03-24', '2026-03-25', '2026-03-26', '2026-03-27', '2026-03-28', '2026-03-29'];
const THEATER_IDS = ['C9001', 'C9002', 'C9003'];

describe.skipIf(!databaseUrl)('e2e seed (PostgreSQL)', () => {
  const databaseName = `test_seed_${process.pid}_${Date.now()}_e2e`;
  let admin: pg.Client;
  let db: DB;

  beforeAll(async () => {
    admin = await connectClient(databaseUrl!);
    await admin.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${databaseName}`;

    // The pool reads its connection settings when internal/client.js loads.
    vi.stubEnv('DATABASE_URL', url.toString());
    vi.resetModules();
    ({ db } = await import('../src/db/internal/client.js'));
    vi.unstubAllEnvs();
    const { initializeDatabase } = await import('../src/db/schema.js');
    await initializeDatabase();

    await seedE2e(db, TODAY);
  }, 60_000);

  afterAll(async () => {
    try {
      await dropTestDatabase(admin, databaseName, [db]);
    } finally {
      await admin?.end();
    }
  });

  /** Every seeded row, without what differs between two runs (password salt, serial timestamps). */
  const seededRows = async () => {
    const rows: Record<string, unknown[]> = {};
    for (const [table, order] of Object.entries({
      theaters: 'id', movies: 'id', showtimes: 'id', weekly_programs: 'id', scrape_reports: 'id', scrape_attempts: 'id',
    })) {
      rows[table] = (await db.query(`SELECT * FROM ${table} ORDER BY ${order}`)).rows;
    }
    return rows;
  };

  it('lets admin log in with the password admin', async () => {
    const user = await getUserByUsername(db, 'admin');

    expect(await comparePassword('admin', user!.password_hash)).toBe(true);
  });

  it('sets the most permissive rate limits the schema accepts', async () => {
    const { rows: [row] } = await db.query('SELECT * FROM rate_limit_configs WHERE id = 1');
    const limits = getValidationConstraints();

    expect(row).toMatchObject({
      window_ms: limits.windowMs.min,
      general_max: limits.generalMax.max,
      auth_max: limits.authMax.max,
      register_max: limits.registerMax.max,
      register_window_ms: limits.registerWindowMs.min,
      protected_max: limits.protectedMax.max,
      scraper_max: limits.scraperMax.max,
      public_max: limits.publicMax.max,
      health_max: limits.healthMax.max,
    });
    expect(row.general_max).toBeGreaterThan(DEFAULT_CONFIG.generalMax);
  });

  it('replaces the default theaters with the fixture ones, which keep a URL', async () => {
    // Without any URL the server would seed its default theaters again at its next start
    const theaters = await getTheaterConfigs(db);

    expect(theaters.map((theater) => theater.id).sort()).toEqual(THEATER_IDS);
    expect((await db.query('SELECT id FROM theaters')).rows).toHaveLength(THEATER_IDS.length);
  });

  it('programs every movie in every theater, for both weeks the seven days span', async () => {
    for (const weekStart of ['2026-03-18', '2026-03-25']) {
      const movies = await getWeeklyMovies(db, weekStart);

      expect(movies.length).toBeGreaterThanOrEqual(3);
      for (const movie of movies) {
        expect(movie.theaters.map((theater) => theater.id).sort()).toEqual(THEATER_IDS);
      }
    }
  });

  it('gives showtimes to each of the next seven days, in the right week', async () => {
    const { rows } = await db.query('SELECT DISTINCT date, week_start FROM showtimes ORDER BY date');

    expect(rows).toEqual(DATES.map((date) => ({ date, week_start: date < '2026-03-25' ? '2026-03-18' : '2026-03-25' })));
    expect(await getMoviesByDate(db, TODAY, '2026-03-18')).not.toHaveLength(0);
  });

  it.each(['Matrix', 'mar', 'mat', 'the'])('has a movie to find for the search "%s" of the specs', async (query) => {
    const movies = await searchMovies(db, query);

    const titles = movies.map((movie) => `${movie.title} ${movie.original_title ?? ''}`.toLowerCase());
    expect(titles.some((title) => title.includes(query.toLowerCase()))).toBe(true);
  });

  it('has finished reports, on more than one page, with counters that match their attempts', async () => {
    const { reports, total } = await getScrapeReports(db, { limit: 100, offset: 0 });

    expect(total).toBeGreaterThan(20);
    expect(new Set(reports.map((report) => report.status))).toEqual(new Set(['success', 'partial_success']));
    const { rows } = await db.query(`
      SELECT report_id, SUM(showtimes_scraped)::int AS showtimes,
             COUNT(DISTINCT theater_id) FILTER (WHERE status = 'failed')::int AS failed_theaters
      FROM scrape_attempts GROUP BY report_id`);
    expect(rows).toHaveLength(total);
    for (const report of reports) {
      expect(new Date(report.started_at).getTime()).toBeLessThan(Date.parse(TODAY));
      expect(rows.find((row) => row.report_id === report.id)).toMatchObject({
        showtimes: report.total_showtimes_scraped,
        failed_theaters: report.failed_theaters,
      });
    }
  });

  it('gives the same rows when run again, whatever was added in between', async () => {
    const before = await seededRows();
    await db.query(`INSERT INTO theaters (id, name) VALUES ('C9999', 'Leftover')`);
    await db.query(`DELETE FROM showtimes WHERE date = $1`, [TODAY]);

    await seedE2e(db, TODAY);

    expect(before.showtimes).not.toHaveLength(0);
    expect(await seededRows()).toEqual(before);
  });

  it('fails without changing anything when the admin user is missing', async () => {
    const before = await seededRows();
    await db.query(`UPDATE users SET username = 'renamed' WHERE username = 'admin'`);

    await expect(seedE2e(db, '2026-04-01')).rejects.toThrow(/no "admin" user/);

    expect(await seededRows()).toEqual(before);
    await db.query(`UPDATE users SET username = 'admin' WHERE username = 'renamed'`);
  });
});
