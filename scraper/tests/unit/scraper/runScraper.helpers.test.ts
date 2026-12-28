import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DB } from '../../../src/db/client.js';
import { ScrapeRun } from '../../../src/scraper/scrape-run.js';
import type { ScrapeConfig } from '../../../src/scraper/scrape-config.js';

const DEFAULT_CONFIG: ScrapeConfig = {
  movieDelayMs: 0,
  theaterDelayMs: 0,
  scrapeMode: 'from_today_limited',
  scrapeDays: 7,
};
const MOCK_DB = {} as DB;

function createRun(progress?: any) {
  return new ScrapeRun(MOCK_DB, DEFAULT_CONFIG, progress);
}

const mockStrategy = {
  sourceName: 'allocine',
  canHandleUrl: vi.fn().mockReturnValue(true),
  extractTheaterId: vi.fn().mockReturnValue('C0072'),
  cleanTheaterUrl: vi.fn((url: string) => url),
  loadTheaterMetadata: vi.fn(),
  scrapeTheater: vi.fn(),
};

vi.mock('../../../src/scraper/strategy-factory.js', () => ({
  getStrategyByUrl: vi.fn(() => mockStrategy),
  getStrategyBySource: vi.fn(() => mockStrategy),
}));

const mockGetTheaterConfigs = vi.fn();
const mockGetTheaters = vi.fn();
const mockCreateScrapeAttempt = vi.fn();
const mockUpdateScrapeAttempt = vi.fn();
const mockCreateAttemptPlan = vi.fn();
const mockDeleteUnpublishedAttempts = vi.fn();
const mockTouchHeartbeat = vi.fn();

vi.mock('../../../src/db/theater-queries.js', () => ({
  upsertTheater: vi.fn(),
  getTheaters: (...args: any[]) => mockGetTheaters(...args),
  getTheaterConfigs: (...args: any[]) => mockGetTheaterConfigs(...args),
}));

vi.mock('../../../src/db/scrape-attempt-queries.js', () => ({
  createScrapeAttempt: (...args: any[]) => mockCreateScrapeAttempt(...args),
  updateScrapeAttempt: (...args: any[]) => mockUpdateScrapeAttempt(...args),
  createAttemptPlan: (...args: any[]) => mockCreateAttemptPlan(...args),
  deleteUnpublishedAttempts: (...args: any[]) => mockDeleteUnpublishedAttempts(...args),
  getScrapeAttemptsByReport: vi.fn(),
  getScrapeAttempt: vi.fn(),
  hasSuccessfulAttempt: vi.fn(),
}));

vi.mock('../../../src/db/report-queries.js', () => ({
  touchHeartbeat: (...args: any[]) => mockTouchHeartbeat(...args),
}));

vi.mock('../../../src/db/movie-queries.js', () => ({
  upsertMovie: vi.fn(),
  getMovie: vi.fn(),
}));

vi.mock('../../../src/db/showtime-queries.js', () => ({
  upsertShowtimes: vi.fn(),
  upsertWeeklyPrograms: vi.fn(),
}));

vi.mock('../../../src/scraper/http-client.js', () => ({
  fetchTheaterPage: vi.fn(),
  fetchShowtimesJson: vi.fn(),
  fetchMoviePage: vi.fn(),
  delay: vi.fn().mockResolvedValue(undefined),
  closeBrowser: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../src/db/client.js', () => ({
  db: {},
}));

vi.mock('../../../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../../src/utils/date.js', () => ({
  getScrapeDates: vi.fn().mockReturnValue(['2026-03-10', '2026-03-11']),
  getWeekStartForDate: vi.fn().mockReturnValue('2026-03-09'),
}));

const THEATER_A: any = {
  id: 'C0072',
  name: 'Theater A',
  url: 'https://example.com/a',
  source: 'allocine',
};
const THEATER_B: any = {
  id: 'W7504',
  name: 'Theater B',
  url: 'https://example.com/b',
  source: 'allocine',
};

describe('ScrapeRun.prepare', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetTheaterConfigs.mockResolvedValue([THEATER_A, THEATER_B]);
    mockGetTheaters.mockResolvedValue([THEATER_A, THEATER_B]);
  });

  it('returns all configured theaters when no theaterId is provided', async () => {
    const run = createRun();

    const result = await run.prepare({});

    expect(result.theaters).toHaveLength(2);
    expect(result.dates).toEqual(['2026-03-10', '2026-03-11']);
  });

  it('filters theaters to the requested theaterId when configured and in DB', async () => {
    const run = createRun();

    const result = await run.prepare({ theaterId: 'C0072' });

    expect(result.theaters).toHaveLength(1);
    expect(result.theaters[0].id).toBe('C0072');
  });

  it('throws if requested theaterId is missing from the database', async () => {
    const run = createRun();
    mockGetTheaters.mockResolvedValue([THEATER_B]);

    await expect(run.prepare({ theaterId: 'C0072' })).rejects.toThrow(
      /not found in database/i
    );
  });

  it('throws if requested theaterId is in DB but not configured for scraping', async () => {
    const run = createRun();
    mockGetTheaterConfigs.mockResolvedValue([THEATER_B]);

    await expect(run.prepare({ theaterId: 'C0072' })).rejects.toThrow(
      /not configured for scraping/i
    );
  });

  it('in resume mode, keeps only the theaters that have pending attempts', async () => {
    const run = createRun();

    const result = await run.prepare({
      resumeMode: true,
      pendingAttempts: [{ theater_id: 'W7504', date: '2026-03-10' }],
    });

    expect(result.theaters.map(t => t.id)).toEqual(['W7504']);
    expect(run.summary.total_theaters).toBe(1);
  });

  describe('the plan', () => {
    it('holds every pair of the run', async () => {
      await createRun().prepare({ reportId: 42 });

      expect(mockCreateAttemptPlan.mock.calls).toEqual([[MOCK_DB, 42, [
        { theater_id: 'C0072', date: '2026-03-10' },
        { theater_id: 'C0072', date: '2026-03-11' },
        { theater_id: 'W7504', date: '2026-03-10' },
        { theater_id: 'W7504', date: '2026-03-11' },
      ]]]);
    });

    it('of a resume only holds the pending pairs it can scrape', async () => {
      await createRun().prepare({
        reportId: 42,
        resumeMode: true,
        pendingAttempts: [
          { theater_id: 'W7504', date: '2026-03-11' },
          { theater_id: 'C0072', date: '2026-03-01' }, // out of the scrape window
          { theater_id: 'C9999', date: '2026-03-10' }, // no longer configured
        ],
      });

      expect(mockCreateAttemptPlan.mock.calls).toEqual([
        [MOCK_DB, 42, [{ theater_id: 'W7504', date: '2026-03-11' }]],
      ]);
    });

    it('is not recorded without a report', async () => {
      await createRun().prepare({});

      expect(mockCreateAttemptPlan).not.toHaveBeenCalled();
    });

    it('does not stop the run when it cannot be recorded', async () => {
      mockCreateAttemptPlan.mockRejectedValueOnce(new Error('db down'));

      expect((await createRun().prepare({ reportId: 42 })).theaters).toHaveLength(2);
    });
  });

  it('populates summary.total_theaters and total_dates', async () => {
    const run = createRun();

    await run.prepare({});

    expect(run.summary.total_theaters).toBe(2);
    expect(run.summary.total_dates).toBe(2);
  });

  it('emits a started progress event with totals', async () => {
    const publisher = { emit: vi.fn().mockResolvedValue(undefined) };
    const run = createRun(publisher);

    await run.prepare({});

    expect(publisher.emit).toHaveBeenCalledWith({
      type: 'started',
      total_theaters: 2,
      total_dates: 2,
    });
  });
});

describe('ScrapeRun.runTheater', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStrategy.loadTheaterMetadata.mockResolvedValue({
      theater: THEATER_A,
      availableDates: ['2026-03-10', '2026-03-11'],
    });
    mockStrategy.scrapeTheater.mockResolvedValue({
      moviesCount: 2,
      showtimesCount: 4,
      moviesFound: 2,
      failedMovies: [],
    });
    mockCreateScrapeAttempt.mockResolvedValue(99);
  });

  it('aggregates scraped counts into the run summary on full success', async () => {
    const run = createRun();

    const result = await run.runTheater(THEATER_A, 0, [
      '2026-03-10',
      '2026-03-11',
    ]);

    expect(result.rateLimited).toBe(false);
    expect(run.summary.successful_theaters).toBe(1);
    expect(run.summary.total_movies).toBe(4);
    expect(run.summary.total_showtimes).toBe(8);
  });

  it('counts a partial date like a successful one in the theater totals', async () => {
    mockStrategy.scrapeTheater
      .mockResolvedValueOnce({
        moviesCount: 1,
        showtimesCount: 3,
        moviesFound: 2,
        failedMovies: [{ movie_id: 7, title: 'Film', error: 'boom' }],
      })
      .mockRejectedValueOnce(new Error('HTTP 500'));
    const run = createRun();

    await run.runTheater(THEATER_A, 0, ['2026-03-10', '2026-03-11']);

    expect(run.summary).toMatchObject({
      successful_theaters: 1,
      failed_theaters: 0,
      total_movies: 1,
      total_showtimes: 3,
    });
  });

  it('increments summary.failed_theaters when metadata loading fails', async () => {
    mockStrategy.loadTheaterMetadata.mockRejectedValueOnce(new Error('boom'));
    const run = createRun();

    const result = await run.runTheater(THEATER_A, 0, ['2026-03-10']);

    expect(result.rateLimited).toBe(false);
    expect(run.summary.failed_theaters).toBe(1);
    expect(run.summary.errors).toHaveLength(1);
    expect(run.summary.errors[0].error).toBe('boom');
  });

  it('records a failed attempt for every planned date when metadata loading fails', async () => {
    const { HttpError } = await import('../../../src/utils/errors.js');
    mockStrategy.loadTheaterMetadata.mockRejectedValueOnce(
      new HttpError('HTTP 503', 503, 'https://example.com/a')
    );
    const run = createRun();

    await run.runTheater(THEATER_A, 0, ['2026-03-10', '2026-03-11'], { reportId: 42 });

    expect(mockCreateScrapeAttempt).toHaveBeenCalledTimes(2);
    for (const date of ['2026-03-10', '2026-03-11']) {
      expect(mockCreateScrapeAttempt).toHaveBeenCalledWith(
        expect.anything(),
        { report_id: 42, theater_id: 'C0072', date, status: 'failed' }
      );
    }
    expect(mockUpdateScrapeAttempt).toHaveBeenCalledTimes(2);
    expect(mockUpdateScrapeAttempt).toHaveBeenCalledWith(expect.anything(), 99, {
      status: 'failed',
      error_type: 'http_5xx',
      error_message: 'HTTP 503',
      http_status_code: 503,
    });
  });

  it('records no attempt on metadata failure when the run has no report', async () => {
    mockStrategy.loadTheaterMetadata.mockRejectedValueOnce(new Error('boom'));
    const run = createRun();

    await run.runTheater(THEATER_A, 0, ['2026-03-10']);

    expect(mockCreateScrapeAttempt).not.toHaveBeenCalled();
  });

  it('in resume mode, a metadata failure only records the pending dates of the theater', async () => {
    mockStrategy.loadTheaterMetadata.mockRejectedValueOnce(new Error('network down'));
    const run = createRun();

    await run.runTheater(THEATER_A, 0, ['2026-03-10', '2026-03-11'], {
      reportId: 42,
      resumeMode: true,
      pendingAttempts: [
        { theater_id: 'C0072', date: '2026-03-11' },
        { theater_id: 'W7504', date: '2026-03-10' },
      ],
    });

    expect(mockCreateScrapeAttempt).toHaveBeenCalledTimes(1);
    expect(mockCreateScrapeAttempt).toHaveBeenCalledWith(
      expect.anything(),
      { report_id: 42, theater_id: 'C0072', date: '2026-03-11', status: 'failed' }
    );
  });

  it('takes the unpublished dates out of the plan, once the published ones are known', async () => {
    mockStrategy.loadTheaterMetadata.mockResolvedValueOnce({
      theater: THEATER_A,
      availableDates: ['2026-03-10'],
    });
    const run = createRun();

    await run.runTheater(THEATER_A, 0, ['2026-03-10', '2026-03-11'], { reportId: 42 });

    expect(mockDeleteUnpublishedAttempts.mock.calls).toEqual([[MOCK_DB, 42, 'C0072', ['2026-03-11']]]);
    expect(mockDeleteUnpublishedAttempts.mock.invocationCallOrder[0])
      .toBeLessThan(mockCreateScrapeAttempt.mock.invocationCallOrder[0]);
  });

  it.each([
    ['every date is published', { reportId: 42 }, ['2026-03-10', '2026-03-11']],
    ['the run has no report', {}, ['2026-03-10']],
  ])('leaves the plan alone when %s', async (_case, options, availableDates) => {
    mockStrategy.loadTheaterMetadata.mockResolvedValueOnce({ theater: THEATER_A, availableDates });
    const run = createRun();

    await run.runTheater(THEATER_A, 0, ['2026-03-10', '2026-03-11'], options);

    expect(mockDeleteUnpublishedAttempts).not.toHaveBeenCalled();
  });

  it('scrapes the theater even if its unpublished dates cannot be taken out of the plan', async () => {
    mockStrategy.loadTheaterMetadata.mockResolvedValueOnce({
      theater: THEATER_A,
      availableDates: ['2026-03-10'],
    });
    mockDeleteUnpublishedAttempts.mockRejectedValueOnce(new Error('db down'));
    const run = createRun();

    await run.runTheater(THEATER_A, 0, ['2026-03-10', '2026-03-11'], { reportId: 42 });

    expect(run.summary.successful_theaters).toBe(1);
  });

  it('marks the theater as failed when every date fails non-rate-limit', async () => {
    mockStrategy.scrapeTheater.mockRejectedValue(new Error('network'));
    const run = createRun();

    await run.runTheater(THEATER_A, 0, [
      '2026-03-10',
      '2026-03-11',
    ]);

    expect(run.summary.failed_theaters).toBe(1);
    expect(run.summary.successful_theaters).toBe(0);
    expect(run.summary.errors.length).toBeGreaterThanOrEqual(1);
  });

  it('returns rateLimited=true and sets summary.status on RateLimitError', async () => {
    const { RateLimitError } = await import('../../../src/utils/errors.js');
    mockStrategy.scrapeTheater.mockRejectedValueOnce(
      new RateLimitError('rate limit', 429, 'https://example.com')
    );
    const run = createRun();

    const result = await run.runTheater(THEATER_A, 0, [
      '2026-03-10',
      '2026-03-11',
    ]);

    expect(result.rateLimited).toBe(true);
    expect(run.summary.status).toBe('rate_limited');
  });

  it('writes no row for the pairs a rate limit leaves out: the plan already holds them', async () => {
    const { RateLimitError } = await import('../../../src/utils/errors.js');
    mockStrategy.scrapeTheater.mockRejectedValueOnce(
      new RateLimitError('rate limit', 429, 'https://example.com')
    );
    const run = createRun();

    const result = await run.runTheater(THEATER_A, 0, ['2026-03-10', '2026-03-11'], { reportId: 42 });

    expect(result.rateLimited).toBe(true);
    const created = mockCreateScrapeAttempt.mock.calls.map(([, input]) => input);
    expect(created).toEqual([
      { report_id: 42, theater_id: 'C0072', date: '2026-03-10', status: 'pending' },
    ]);
  });

  it('restricts scraping to dates that are actually published', async () => {
    mockStrategy.loadTheaterMetadata.mockResolvedValueOnce({
      theater: THEATER_A,
      availableDates: ['2026-03-10'],
    });
    const run = createRun();

    await run.runTheater(THEATER_A, 0, [
      '2026-03-10',
      '2026-03-11',
    ]);

    expect(mockStrategy.scrapeTheater).toHaveBeenCalledTimes(1);
  });

  it('in resume mode, restricts scraping to pendingAttempts for that theater', async () => {
    const run = createRun();

    await run.runTheater(THEATER_A, 0, [
      '2026-03-10',
      '2026-03-11',
    ], {
      resumeMode: true,
      pendingAttempts: [{ theater_id: 'C0072', date: '2026-03-10' }],
    });

    expect(mockStrategy.scrapeTheater).toHaveBeenCalledTimes(1);
  });

  it('emits theater_completed after a successful theater with correct movie count', async () => {
    const publisher = { emit: vi.fn().mockResolvedValue(undefined) };
    const run = createRun(publisher);

    await run.runTheater(THEATER_A, 0, [
      '2026-03-10',
      '2026-03-11',
    ]);

    expect(publisher.emit).toHaveBeenCalledWith({
      type: 'theater_completed',
      theater_name: 'Theater A',
      total_movies: 4,
    });
  });

  it('does not emit theater_completed when every date fails', async () => {
    mockStrategy.scrapeTheater.mockRejectedValue(new Error('boom'));
    const publisher = { emit: vi.fn().mockResolvedValue(undefined) };
    const run = createRun(publisher);

    await run.runTheater(THEATER_A, 0, [
      '2026-03-10',
      '2026-03-11',
    ]);

    const theaterCompletedCalls = publisher.emit.mock.calls.filter(
      (c: any[]) => c[0]?.type === 'theater_completed'
    );
    expect(theaterCompletedCalls).toHaveLength(0);
  });
});

describe('ScrapeRun.loadAvailability', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the available dates from the strategy on success', async () => {
    mockStrategy.loadTheaterMetadata.mockResolvedValue({
      theater: THEATER_A,
      availableDates: ['2026-03-10', '2026-03-12'],
    });
    const run = createRun();

    const result = await run.loadAvailability(THEATER_A);

    expect(result.failed).toBe(false);
    expect(result.availableDates).toEqual(['2026-03-10', '2026-03-12']);
    expect(run.summary.failed_theaters).toBe(0);
  });

  it('records the error, increments failed_theaters, and signals failure on metadata load error', async () => {
    mockStrategy.loadTheaterMetadata.mockRejectedValueOnce(new Error('network down'));
    const run = createRun();

    const result = await run.loadAvailability(THEATER_A);

    expect(result.failed).toBe(true);
    expect(result.availableDates).toEqual([]);
    expect(run.summary.failed_theaters).toBe(1);
    expect(run.summary.errors).toHaveLength(1);
    expect(run.summary.errors[0]).toMatchObject({
      theater_id: 'C0072',
      error: 'network down',
    });
  });
});

describe('ScrapeRun.filterDates', () => {
  it('returns the intersection of requested and available dates', () => {
    const run = createRun();

    const result = run.filterDates(
      THEATER_A,
      ['2026-03-10', '2026-03-11', '2026-03-12'],
      ['2026-03-10', '2026-03-12'],
      {}
    );

    expect(result.datesToScrape).toEqual(['2026-03-10', '2026-03-12']);
    expect(result.finalDatesToScrape).toEqual(['2026-03-10', '2026-03-12']);
    expect(result.skippedDates).toEqual(['2026-03-11']);
  });

  it('further filters to pendingAttempts in resumeMode', () => {
    const run = createRun();

    const result = run.filterDates(
      THEATER_A,
      ['2026-03-10', '2026-03-11'],
      ['2026-03-10', '2026-03-11'],
      {
        resumeMode: true,
        pendingAttempts: [{ theater_id: 'C0072', date: '2026-03-10' }],
      }
    );

    expect(result.datesToScrape).toEqual(['2026-03-10', '2026-03-11']);
    expect(result.finalDatesToScrape).toEqual(['2026-03-10']);
  });
});

describe('ScrapeRun.runDate', () => {
  it('returns "success" with counts on a clean scrape', async () => {
    mockStrategy.scrapeTheater.mockResolvedValueOnce({
      moviesCount: 3,
      showtimesCount: 7,
      moviesFound: 3,
      failedMovies: [],
    });
    const run = createRun();

    const result = await run.runDate(THEATER_A, '2026-03-10', {});

    expect(result.status).toBe('success');
    expect(result.moviesCount).toBe(3);
    expect(result.showtimesCount).toBe(7);
  });

  describe('attempt recorded once the page is fetched', () => {
    const FAILED = [
      { movie_id: 7, title: 'Film', error: 'boom' },
      { movie_id: 8, title: 'Autre film', error: 'boom again' },
    ];

    /** Clears what a sweep by mistake may have written meanwhile. */
    const NO_ERROR = { error_type: null, error_message: null, http_status_code: null };

    beforeEach(() => {
      mockUpdateScrapeAttempt.mockReset();
      mockCreateScrapeAttempt.mockResolvedValue(55);
    });

    it.each([
      ['some movies failed', { moviesCount: 12, showtimesCount: 40, moviesFound: 14 }],
      ['every movie failed', { moviesCount: 0, showtimesCount: 0, moviesFound: 2 }],
    ])('is partial when %s', async (_case, counts) => {
      mockStrategy.scrapeTheater.mockResolvedValueOnce({ ...counts, failedMovies: FAILED });
      const run = createRun();

      const result = await run.runDate(THEATER_A, '2026-03-10', { reportId: 42 });

      expect(result).toEqual({
        status: 'partial',
        moviesCount: counts.moviesCount,
        showtimesCount: counts.showtimesCount,
      });
      expect(mockUpdateScrapeAttempt.mock.calls).toEqual([[MOCK_DB, 55, {
        status: 'partial',
        movies_scraped: counts.moviesCount,
        showtimes_scraped: counts.showtimesCount,
        movies_found: counts.moviesFound,
        failed_movies: FAILED,
        ...NO_ERROR,
      }]]);
    });

    it.each([
      ['every movie was saved', { moviesCount: 3, showtimesCount: 7, moviesFound: 3 }],
      ['the page lists no movie', { moviesCount: 0, showtimesCount: 0, moviesFound: 0 }],
    ])('is success, without failed movies, when %s', async (_case, counts) => {
      mockStrategy.scrapeTheater.mockResolvedValueOnce({ ...counts, failedMovies: [] });
      const run = createRun();

      const result = await run.runDate(THEATER_A, '2026-03-10', { reportId: 42 });

      expect(result.status).toBe('success');
      expect(mockUpdateScrapeAttempt.mock.calls).toEqual([[MOCK_DB, 55, {
        status: 'success',
        movies_scraped: counts.moviesCount,
        showtimes_scraped: counts.showtimesCount,
        movies_found: counts.moviesFound,
        failed_movies: null,
        ...NO_ERROR,
      }]]);
    });

    it('is failed, as before, when the page could not be fetched', async () => {
      mockStrategy.scrapeTheater.mockRejectedValueOnce(new Error('HTTP 503'));
      const run = createRun();

      await run.runDate(THEATER_A, '2026-03-10', { reportId: 42 });

      expect(mockUpdateScrapeAttempt).toHaveBeenCalledTimes(1);
      const [, , update] = mockUpdateScrapeAttempt.mock.calls[0];
      expect(update).toMatchObject({ status: 'failed', error_message: 'HTTP 503' });
      expect(update).not.toHaveProperty('failed_movies');
    });
  });

  describe('heartbeat', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      mockCreateScrapeAttempt.mockResolvedValue(55);
    });

    it.each([
      ['success', () => mockStrategy.scrapeTheater.mockResolvedValueOnce({
        moviesCount: 1, showtimesCount: 1, moviesFound: 1, failedMovies: [],
      })],
      ['failure', () => mockStrategy.scrapeTheater.mockRejectedValueOnce(new Error('HTTP 500'))],
    ])('is refreshed when the attempt starts and when it ends in %s', async (_case, scrape) => {
      scrape();

      await createRun().runDate(THEATER_A, '2026-03-10', { reportId: 42 });

      const [started, ended] = mockTouchHeartbeat.mock.invocationCallOrder;
      const [scraped] = mockStrategy.scrapeTheater.mock.invocationCallOrder;
      expect(started).toBeLessThan(scraped);
      expect(ended).toBeGreaterThan(scraped);
      expect(mockTouchHeartbeat.mock.calls).toEqual([[MOCK_DB, 42], [MOCK_DB, 42]]);
    });

    it('does not fail the date when it cannot be refreshed', async () => {
      mockTouchHeartbeat.mockRejectedValue(new Error('db down'));
      mockStrategy.scrapeTheater.mockResolvedValueOnce({
        moviesCount: 1, showtimesCount: 1, moviesFound: 1, failedMovies: [],
      });

      const result = await createRun().runDate(THEATER_A, '2026-03-10', { reportId: 42 });

      expect(result.status).toBe('success');
      mockTouchHeartbeat.mockReset();
    });

    it('is left alone without a report', async () => {
      mockStrategy.scrapeTheater.mockRejectedValueOnce(new Error('HTTP 500'));

      await createRun().runDate(THEATER_A, '2026-03-10', {});

      expect(mockTouchHeartbeat).not.toHaveBeenCalled();
    });
  });

  it('returns "error" on a non-rate-limit failure and pushes the error to summary', async () => {
    mockStrategy.scrapeTheater.mockRejectedValueOnce(new Error('HTTP 500'));
    const run = createRun();

    const result = await run.runDate(THEATER_A, '2026-03-10', {});

    expect(result.status).toBe('error');
    expect(run.summary.errors).toHaveLength(1);
    expect(run.summary.errors[0]).toMatchObject({
      theater_id: 'C0072',
      date: '2026-03-10',
      error: 'HTTP 500',
    });
  });

  it('returns "rate_limited" on a RateLimitError and sets summary.status', async () => {
    const { RateLimitError } = await import('../../../src/utils/errors.js');
    mockStrategy.scrapeTheater.mockRejectedValueOnce(
      new RateLimitError('429', 429, 'https://example.com')
    );
    const run = createRun();

    const result = await run.runDate(THEATER_A, '2026-03-10', { reportId: 7 });

    expect(result.status).toBe('rate_limited');
    expect(run.summary.status).toBe('rate_limited');
    expect(run.summary.errors[0]).toMatchObject({
      theater_id: 'C0072',
      error_type: 'http_429',
    });
  });

  it('on non-rate-limit error with reportId, updates the attempt as failed', async () => {
    mockStrategy.scrapeTheater.mockRejectedValueOnce(new Error('HTTP 500'));
    const run = createRun();
    mockUpdateScrapeAttempt.mockClear();

    const result = await run.runDate(THEATER_A, '2026-03-10', { reportId: 7 });

    expect(result.status).toBe('error');
    expect(mockUpdateScrapeAttempt).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Number),
      expect.objectContaining({ status: 'failed' })
    );
  });

  it('still returns "error" when attemptId is not set (no update call)', async () => {
    mockStrategy.scrapeTheater.mockRejectedValueOnce(new Error('boom'));
    const run = createRun();
    mockUpdateScrapeAttempt.mockClear();
    mockCreateScrapeAttempt.mockRejectedValue(new Error('db down'));

    const result = await run.runDate(THEATER_A, '2026-03-10', {});

    expect(result.status).toBe('error');
    expect(run.summary.errors[0].error).toBe('boom');
  });

  it('does not call updateScrapeAttempt when rate_limited with no attemptId', async () => {
    const { RateLimitError } = await import('../../../src/utils/errors.js');
    mockStrategy.scrapeTheater.mockRejectedValueOnce(
      new RateLimitError('429', 429, 'https://example.com')
    );
    mockCreateScrapeAttempt.mockRejectedValue(new Error('db down'));
    const run = createRun();
    mockUpdateScrapeAttempt.mockClear();

    const result = await run.runDate(THEATER_A, '2026-03-10', {});

    expect(result.status).toBe('rate_limited');
    expect(mockUpdateScrapeAttempt).not.toHaveBeenCalled();
  });
});

describe('ScrapeRun mutators', () => {
  it('recordError pushes entries to summary.errors', () => {
    const run = createRun();

    run.recordError({
      theater_name: 'Test',
      theater_id: 'T001',
      error: 'test error',
      error_type: 'network',
    });

    expect(run.summary.errors).toHaveLength(1);
    expect(run.summary.errors[0].error).toBe('test error');
  });

  it('incrementSuccessfulTheater bumps counts', () => {
    const run = createRun();

    run.incrementSuccessfulTheater(5, 10);

    expect(run.summary.successful_theaters).toBe(1);
    expect(run.summary.total_movies).toBe(5);
    expect(run.summary.total_showtimes).toBe(10);
  });

  it('incrementFailedTheater increments failed counter', () => {
    const run = createRun();

    run.incrementFailedTheater();

    expect(run.summary.failed_theaters).toBe(1);
  });

  it('markRateLimited sets status', () => {
    const run = createRun();

    run.markRateLimited();

    expect(run.summary.status).toBe('rate_limited');
  });

  it('setTotals sets theater and date counts', () => {
    const run = createRun();

    run.setTotals(5, 30);

    expect(run.summary.total_theaters).toBe(5);
    expect(run.summary.total_dates).toBe(30);
  });

  it('setDuration stamps duration_ms', () => {
    const run = createRun();

    run.setDuration(4200);

    expect(run.summary.duration_ms).toBe(4200);
  });

  it('recordSystemError pushes a system-level error', () => {
    const run = createRun();

    run.recordSystemError('fatal error', 'parse');

    expect(run.summary.errors).toHaveLength(1);
    expect(run.summary.errors[0]).toMatchObject({
      theater_name: 'System',
      theater_id: 'system',
      error: 'fatal error',
      error_type: 'parse',
    });
  });

  it('emit delegates to the progress publisher', async () => {
    const publisher = { emit: vi.fn().mockResolvedValue(undefined) };
    const run = createRun(publisher);

    await run.emit({ type: 'started', total_theaters: 1, total_dates: 7 } as any);

    expect(publisher.emit).toHaveBeenCalledWith({
      type: 'started',
      total_theaters: 1,
      total_dates: 7,
    });
  });

  it('emit is a no-op when no progress publisher is set', async () => {
    const run = createRun();

    await expect(
      run.emit({ type: 'started', total_theaters: 1, total_dates: 1 } as any)
    ).resolves.toBeUndefined();
  });

  it('config is exposed from the run', () => {
    const run = createRun();

    expect(run.config).toEqual(DEFAULT_CONFIG);
    expect(run.config.movieDelayMs).toBe(0);
    expect(run.config.theaterDelayMs).toBe(0);
  });

  it('summary is initialized with zero counts and an empty errors array', () => {
    const run = createRun();

    expect(run.summary.total_theaters).toBe(0);
    expect(run.summary.successful_theaters).toBe(0);
    expect(run.summary.failed_theaters).toBe(0);
    expect(run.summary.total_movies).toBe(0);
    expect(run.summary.total_showtimes).toBe(0);
    expect(run.summary.total_dates).toBe(0);
    expect(run.summary.duration_ms).toBe(0);
    expect(run.summary.errors).toEqual([]);
  });
});
