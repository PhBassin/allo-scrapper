import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  upsertShowtimes: vi.fn(),
  upsertWeeklyPrograms: vi.fn(),
  upsertMovie: vi.fn(),
  getMovie: vi.fn(),
  parseShowtimesJson: vi.fn(),
  parseMoviePage: vi.fn(),
  delay: vi.fn(),
  browserTransportFetchPage: vi.fn(),
  fetchTransportFetchPage: vi.fn(),
}));

vi.mock('../../db/showtime-queries.js', () => ({
  upsertShowtimes: mocks.upsertShowtimes,
  upsertWeeklyPrograms: mocks.upsertWeeklyPrograms,
}));

vi.mock('../../db/movie-queries.js', () => ({
  upsertMovie: mocks.upsertMovie,
  getMovie: mocks.getMovie,
}));

vi.mock('../theater-json-parser.js', () => ({
  parseShowtimesJson: mocks.parseShowtimesJson,
}));

vi.mock('../movie-parser.js', () => ({
  parseMoviePage: mocks.parseMoviePage,
}));

import {
  AllocineScraperStrategy,
  shouldRefreshMovieDetails,
} from './AllocineScraperStrategy.js';
import type { Transport } from '../transports/transport.js';

const browserTransport: Transport = {
  fetchPage: mocks.browserTransportFetchPage,
};
const fetchTransport: Transport = {
  fetchPage: mocks.fetchTransportFetchPage,
};

function makeStrategy() {
  return new AllocineScraperStrategy(
    browserTransport,
    fetchTransport,
    mocks.delay,
  );
}

describe('shouldRefreshMovieDetails', () => {
  it('returns true when existing movie is missing', () => {
    expect(shouldRefreshMovieDetails(null)).toBe(true);
  });

  it('returns true when trailer_url is missing', () => {
    expect(
      shouldRefreshMovieDetails({
        duration_minutes: 120,
        director: 'Director',
        screenwriters: ['Writer'],
      })
    ).toBe(true);
  });

  it('returns false when all required details exist', () => {
    expect(
      shouldRefreshMovieDetails({
        duration_minutes: 120,
        director: 'Director',
        screenwriters: ['Writer'],
        trailer_url: 'https://www.allocine.fr/video/player_gen_cmedia=99&cfilm=123.html',
      })
    ).toBe(false);
  });
});

describe('AllocineScraperStrategy scrapeTheater detail refresh fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // fetchTransport returns the JSON blob the showtimes API would yield.
    // The strategy does JSON.parse + parseShowtimesJson; the parser is
    // mocked so the test controls the parsed shape.
    mocks.fetchTransportFetchPage.mockImplementation(async (url: string) => {
      if (url.includes('/_/showtimes/')) {
        return { html: JSON.stringify({ results: [] }) };
      }
      if (url.includes('/film/fichefilm')) {
        return { html: '<html></html>' };
      }
      throw new Error(`Unexpected URL in test: ${url}`);
    });
    mocks.parseShowtimesJson.mockReturnValue([
      {
        movie: {
          id: 123,
          title: 'Test Movie',
          genres: [],
          actors: [],
          source_url: 'https://www.allocine.fr/film/fichefilm_gen_cfilm=123.html',
        },
        showtimes: [{ week_start: '2026-03-25' }],
        is_new_this_week: false,
      },
    ]);

    mocks.getMovie.mockResolvedValue({
      duration_minutes: 120,
      director: undefined,
      screenwriters: ['Existing Writer'],
      trailer_url: 'https://www.allocine.fr/video/player_gen_cmedia=99&cfilm=123.html',
    });

    // fetchTransport for the movie page throws — the strategy catches and
    // logs, then falls back to the existing trailer_url.
    mocks.parseMoviePage.mockReturnValue({});

    mocks.upsertShowtimes.mockResolvedValue(undefined);
    mocks.upsertMovie.mockResolvedValue(undefined);
    mocks.upsertWeeklyPrograms.mockResolvedValue(undefined);
    mocks.delay.mockResolvedValue(undefined);
  });

  it('preserves existing trailer_url when movie detail fetch fails', async () => {
    const strategy = makeStrategy();

    await strategy.scrapeTheater(
      {} as any,
      {
        id: 'C0001',
        name: 'Theater Test',
        url: 'https://www.allocine.fr/seance/salle_gen_csalle=C0001.html',
        source: 'allocine',
      },
      '2026-03-28',
      500
    );

    expect(mocks.upsertMovie).toHaveBeenCalledTimes(1);
    const upsertedMovie = mocks.upsertMovie.mock.calls[0][1];
    expect(upsertedMovie.trailer_url).toBe(
      'https://www.allocine.fr/video/player_gen_cmedia=99&cfilm=123.html'
    );
  });

  it('applies movie delay even when movie detail fetch fails', async () => {
    const strategy = makeStrategy();

    await strategy.scrapeTheater(
      {} as any,
      {
        id: 'C0001',
        name: 'Theater Test',
        url: 'https://www.allocine.fr/seance/salle_gen_csalle=C0001.html',
        source: 'allocine',
      },
      '2026-03-28',
      750
    );

    expect(mocks.delay).toHaveBeenCalledWith(750);
  });

  it('builds the showtimes URL via the fetch transport, not the browser transport', async () => {
    const strategy = makeStrategy();

    await strategy.scrapeTheater(
      {} as any,
      {
        id: 'C0001',
        name: 'Theater Test',
        url: 'https://www.allocine.fr/seance/salle_gen_csalle=C0001.html',
        source: 'allocine',
      },
      '2026-03-28',
      500
    );

    // The browser transport is for JS-rendered pages only; showtimes go
    // through the fetch transport. Puppeteer never gets called.
    expect(mocks.browserTransportFetchPage).not.toHaveBeenCalled();
    expect(mocks.fetchTransportFetchPage).toHaveBeenCalledWith(
      'https://www.allocine.fr/_/showtimes/theater-C0001/d-2026-03-28/'
    );
  });
});

describe('AllocineScraperStrategy scrapeTheater outcome', () => {
  const THEATER = {
    id: 'C0001',
    name: 'Theater Test',
    url: 'https://www.allocine.fr/seance/salle_gen_csalle=C0001.html',
    source: 'allocine',
  };

  function foundMovie(id: number, showtimes = 2) {
    return {
      movie: { id, title: `Movie ${id}`, genres: [], actors: [], source_url: `https://example.com/${id}` },
      showtimes: Array.from({ length: showtimes }, () => ({ week_start: '2026-03-25' })),
      is_new_this_week: false,
    };
  }

  /** Makes the save of the given movies reject with the given value. */
  function failMovies(failures: Record<number, unknown>) {
    mocks.upsertMovie.mockImplementation(async (_db: unknown, movie: { id: number }) => {
      if (movie.id in failures) throw failures[movie.id];
    });
  }

  const scrape = (progress?: { emit: ReturnType<typeof vi.fn> }) =>
    makeStrategy().scrapeTheater({} as any, THEATER, '2026-03-28', 0, progress as any);

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.fetchTransportFetchPage.mockResolvedValue({ html: '{}' });
    mocks.getMovie.mockResolvedValue({
      duration_minutes: 120, director: 'D', screenwriters: ['W'], trailer_url: 'https://example.com/t',
    });
    mocks.parseShowtimesJson.mockReturnValue([foundMovie(1), foundMovie(2), foundMovie(3)]);
  });

  it('reports every movie found and no failure when all are saved', async () => {
    expect(await scrape()).toEqual({ moviesCount: 3, showtimesCount: 6, moviesFound: 3, failedMovies: [] });
  });

  it('reports a failing movie and still saves the others', async () => {
    failMovies({ 2: new Error('value too long') });
    const progress = { emit: vi.fn().mockResolvedValue(undefined) };

    const result = await scrape(progress);

    expect(result).toEqual({
      moviesCount: 2,
      showtimesCount: 4,
      moviesFound: 3,
      failedMovies: [{ movie_id: 2, title: 'Movie 2', error: 'value too long' }],
    });
    expect(mocks.upsertWeeklyPrograms.mock.calls[0][1].map((p: any) => p.movie_id)).toEqual([1, 3]);
    expect(progress.emit).toHaveBeenCalledWith({ type: 'movie_failed', movie_title: 'Movie 2', error: 'value too long' });
  });

  it('reports a movie whose showtimes cannot be saved', async () => {
    mocks.upsertShowtimes.mockRejectedValueOnce(new Error('deadlock'));

    expect(await scrape()).toMatchObject({
      moviesCount: 2,
      failedMovies: [{ movie_id: 1, title: 'Movie 1', error: 'deadlock' }],
    });
  });

  it('resolves when every movie fails, whatever was thrown', async () => {
    failMovies({ 1: 'plain string', 2: { code: 42 }, 3: undefined });

    expect(await scrape()).toEqual({
      moviesCount: 0,
      showtimesCount: 0,
      moviesFound: 3,
      failedMovies: [
        { movie_id: 1, title: 'Movie 1', error: 'plain string' },
        { movie_id: 2, title: 'Movie 2', error: '[object Object]' },
        { movie_id: 3, title: 'Movie 3', error: 'undefined' },
      ],
    });
    expect(mocks.upsertWeeklyPrograms).not.toHaveBeenCalled();
  });

  it('reports zero movies found on an empty page', async () => {
    mocks.parseShowtimesJson.mockReturnValue([]);

    expect(await scrape()).toEqual({ moviesCount: 0, showtimesCount: 0, moviesFound: 0, failedMovies: [] });
  });

  it('rejects when the page itself cannot be fetched', async () => {
    mocks.fetchTransportFetchPage.mockRejectedValue(new Error('HTTP 503'));

    await expect(scrape()).rejects.toThrow('HTTP 503');
  });
});
