/**
 * Scraping a date against a real PostgreSQL, with the ids the parser gives.
 *
 * It runs only when SCRAPER_TEST_DATABASE_URL points at a server where the
 * test may create and drop databases (see theater-queries.pg.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { upsertMovie } from '../../../src/db/movie-queries.js';
import { upsertShowtimes } from '../../../src/db/showtime-queries.js';
import { parseShowtimesJson } from '../../../src/scraper/theater-json-parser.js';
import { AllocineScraperStrategy } from '../../../src/scraper/strategies/AllocineScraperStrategy.js';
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

/** A page with one movie and the given showtime groups. */
function moviePage(showtimes: Record<string, unknown[]>) {
  return { results: [{ movie: { internalId: 100, title: 'Film' }, showtimes }] };
}

const at = (time: string) => ({ startsAt: `${DATE}T${time}:00`, projection: ['DIGITAL'] });

// Showtimes the source lists several times with the same time, version and format.
const TWO_ROOMS = moviePage({ original: [at('14:00'), at('20:00'), at('20:00')] });
const VOST_TWICE = moviePage({ original_st: [at('20:00')], original_st_sme: [at('20:00')] });

describe.skipIf(!databaseUrl)('scraping a date (PostgreSQL)', () => {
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

  it.each([
    ['two rooms at the same time', TWO_ROOMS, [['14:00', 'VO'], ['20:00', 'VO']]],
    ['VOST and VOST for the hard of hearing', VOST_TWICE, [['20:00', 'VOST']]],
  ])('saves every distinct showtime: %s', async (_name, json, expected) => {
    await scrape(json);

    expect((await stored()).map((s) => [s.time, s.version])).toEqual(expected);
  });

  it.each([
    ['two rooms at the same time', TWO_ROOMS, 2],
    ['VOST and VOST for the hard of hearing', VOST_TWICE, 1],
  ])('reports no failed movie and counts the saved showtimes, twice in a row: %s', async (_name, json, saved) => {
    const transport = {
      fetchPage: async (url: string) => ({ html: url.includes('/_/showtimes/') ? JSON.stringify(json) : '<html></html>' }),
    };
    const strategy = new AllocineScraperStrategy(transport, transport, async () => {});
    const emit = vi.fn();
    const theater = { id: 'C0072', name: 'Le Grand Rex', url: 'https://www.allocine.fr/seance/salle_gen_csalle=C0072.html' };

    for (let run = 1; run <= 2; run++) {
      emit.mockClear();
      const result = await strategy.scrapeTheater(database.db, theater, DATE, 0, { emit });

      // No failed movie: the ScrapeRun ends the attempt `success`, not `partial`.
      expect(result).toEqual({ moviesCount: 1, showtimesCount: saved, moviesFound: 1, failedMovies: [] });
      expect(emit).toHaveBeenCalledWith({ type: 'movie_completed', movie_title: 'Film', showtimes_count: saved });
      expect(await stored()).toHaveLength(saved);
    }
  });
});
