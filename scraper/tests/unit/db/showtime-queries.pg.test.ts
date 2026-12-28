/**
 * Re-scraping a date against a real PostgreSQL, with the ids the parser gives.
 *
 * It runs only when SCRAPER_TEST_DATABASE_URL points at a server where the
 * test may create and drop databases (see theater-queries.pg.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { upsertMovie } from '../../../src/db/movie-queries.js';
import { upsertShowtimes } from '../../../src/db/showtime-queries.js';
import { parseShowtimesJson } from '../../../src/scraper/theater-json-parser.js';
import { createMigratedDatabase, type TestDatabase } from '../../_helpers/pg-database.js';

const databaseUrl = process.env.SCRAPER_TEST_DATABASE_URL;
const DATE = '2026-12-28';

/** The page of a date; `internalId` changes on every request of the source. */
function page(firstInternalId: number, tags: string[]) {
  return {
    results: [
      {
        movie: { internalId: 100, title: 'Film' },
        showtimes: {
          original: [
            { internalId: firstInternalId, startsAt: `${DATE}T14:00:00`, projection: ['DIGITAL'], tags },
            // No projection: a showtime without format.
            { internalId: firstInternalId + 1, startsAt: `${DATE}T20:00:00`, tags },
          ],
          multiple: [
            { internalId: firstInternalId + 2, startsAt: `${DATE}T20:00:00`, tags },
          ],
        },
      },
    ],
  };
}

describe.skipIf(!databaseUrl)('re-scraping a date (PostgreSQL)', () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createMigratedDatabase(databaseUrl!, 'test_scraper_showtimes');
    await database.client.query(`INSERT INTO theaters (id, name) VALUES ('C0072', 'Le Grand Rex')`);
  }, 60_000);

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(async () => {
    await database.client.query('TRUNCATE movies CASCADE');
  });

  async function scrape(json: unknown) {
    for (const { movie, showtimes } of parseShowtimesJson(json, 'C0072', DATE)) {
      await upsertMovie(database.db, movie);
      await upsertShowtimes(database.db, showtimes);
    }
  }

  const stored = async () =>
    (await database.client.query('SELECT id, time, version, format, experiences FROM showtimes ORDER BY id')).rows;

  it('updates the same rows, a showtime without format included', async () => {
    await scrape(page(1, ['before']));
    const first = await stored();

    await scrape(page(9001, ['after']));

    const second = await stored();
    expect(first.map((s) => [s.time, s.version, s.format])).toEqual([
      ['14:00', 'VO', 'DIGITAL'],
      ['20:00', 'VF', null],
      ['20:00', 'VO', null],
    ]);
    expect(second.map((s) => s.id)).toEqual(first.map((s) => s.id));
    expect(first.map((s) => s.experiences)).toEqual(Array(3).fill('["before"]'));
    expect(second.map((s) => s.experiences)).toEqual(Array(3).fill('["after"]'));
  });
});
