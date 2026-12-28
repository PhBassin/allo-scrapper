import { describe, it, expect, vi, beforeEach } from 'vitest';

// --- Mocks (must be declared before any imports of the module under test) ---

const mockRunScraper = vi.fn();
const mockAddTheaterAndScrape = vi.fn();
const mockUpdateScrapeReport = vi.fn().mockResolvedValue(undefined);
const mockGetRedisPublisher = vi.fn().mockReturnValue({ emit: vi.fn() });
const mockScrapeJobsTotal = { inc: vi.fn() };
const mockScrapeDurationSeconds = { startTimer: vi.fn().mockReturnValue(vi.fn()) };
const mockMoviesScrapedTotal = { inc: vi.fn() };
const mockShowtimesScrapedTotal = { inc: vi.fn() };

vi.mock('../../src/scraper/index.js', () => ({
  runScraper: mockRunScraper,
  addTheaterAndScrape: mockAddTheaterAndScrape,
}));

vi.mock('../../src/db/report-queries.js', () => ({
  createScrapeReport: vi.fn().mockResolvedValue(1),
  updateScrapeReport: (...args: any[]) => mockUpdateScrapeReport(...args),
  pickUpScrapeReport: vi.fn().mockResolvedValue(true),
  touchHeartbeat: vi.fn(),
}));

const mockGetScrapeAttemptsByReport = vi.fn().mockResolvedValue([]);
vi.mock('../../src/db/scrape-attempt-queries.js', () => ({
  getScrapeAttemptsByReport: (...args: any[]) => mockGetScrapeAttemptsByReport(...args),
}));

vi.mock('../../src/redis/client.js', () => ({
  getRedisPublisher: mockGetRedisPublisher,
  getRedisConsumer: vi.fn().mockReturnValue({ start: vi.fn(), stop: vi.fn(), disconnect: vi.fn() }),
  disconnectRedis: vi.fn(),
}));

vi.mock('../../src/db/client.js', () => ({
  db: {
    query: vi.fn().mockResolvedValue({ rows: [] }),
    transaction: (fn: (tx: unknown) => Promise<unknown>) => fn({ query: vi.fn().mockResolvedValue({ rows: [] }) }),
    end: vi.fn(),
  },
}));

vi.mock('../../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../src/utils/metrics.js', () => ({
  registry: {},
  scrapeJobsTotal: mockScrapeJobsTotal,
  scrapeDurationSeconds: mockScrapeDurationSeconds,
  moviesScrapedTotal: mockMoviesScrapedTotal,
  showtimesScrapedTotal: mockShowtimesScrapedTotal,
}));

vi.mock('../../src/utils/tracer.js', () => ({
  initTracing: vi.fn(),
}));

// --- Import the function under test (after mocks) ---
// We test executeJob indirectly by exercising it through the exported
// function. Since executeJob is not exported, we test it via its
// integration points: the mocked runScraper and addTheaterAndScrape.

// We import executeJob by re-exporting it for test purposes via a
// helper that mirrors what the module does. Instead, we extract it via
// a workaround: dynamically import the module and call the job handler.

// The cleanest approach: test the dispatcher logic as a pure unit.
// We'll import the module to exercise its exports, and inspect which
// scraper function gets called.

describe('executeJob dispatcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockScrapeDurationSeconds.startTimer.mockReturnValue(vi.fn());
  });

  it('should dispatch scrape jobs to runScraper', async () => {
    mockRunScraper.mockResolvedValue({
      failed_theaters: 0,
      successful_theaters: 1,
      total_theaters: 1,
      total_movies: 5,
      total_showtimes: 20,
      errors: [],
    });

    // Dynamically import to pick up mocks
    const { executeJob } = await import('../../src/index.js');

    await executeJob({
      type: 'scrape',
      triggerType: 'manual',
      reportId: 42,
      options: { mode: 'from_today_limited' },
    });

    expect(mockRunScraper).toHaveBeenCalledOnce();
    expect(mockAddTheaterAndScrape).not.toHaveBeenCalled();
  });

  it('runs the scrape under the job report so its attempts are recorded', async () => {
    mockRunScraper.mockResolvedValue({
      failed_theaters: 0,
      successful_theaters: 1,
      total_theaters: 1,
      total_movies: 5,
      total_showtimes: 20,
      errors: [],
    });

    const { executeJob } = await import('../../src/index.js');

    await executeJob({
      type: 'scrape',
      triggerType: 'manual',
      reportId: 42,
      options: {
        resumeMode: true,
        pendingAttempts: [{ theater_id: 'C0072', date: '2026-03-10' }],
      },
    });

    expect(mockRunScraper).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        reportId: 42,
        resumeMode: true,
        pendingAttempts: [{ theater_id: 'C0072', date: '2026-03-10' }],
      })
    );
  });

  it('stamps the report with the status derived from its attempts', async () => {
    mockRunScraper.mockResolvedValue({
      failed_theaters: 0,
      successful_theaters: 2,
      total_theaters: 3,
      total_movies: 5,
      total_showtimes: 20,
      errors: [],
    });
    mockGetScrapeAttemptsByReport.mockResolvedValueOnce([
      { status: 'success' },
      { status: 'rate_limited' },
      { status: 'not_attempted' },
    ]);

    const { executeJob } = await import('../../src/index.js');

    await executeJob({ type: 'scrape', triggerType: 'manual', reportId: 20 });

    expect(mockGetScrapeAttemptsByReport).toHaveBeenCalledWith(expect.anything(), 20);
    expect(mockUpdateScrapeReport).toHaveBeenCalledWith(
      expect.anything(),
      20,
      expect.objectContaining({ status: 'rate_limited', successful_theaters: 2 })
    );
    expect(mockScrapeJobsTotal.inc).toHaveBeenCalledWith({ status: 'rate_limited', trigger: 'manual' });
  });

  it('fails a resume job that recorded no attempt', async () => {
    mockRunScraper.mockResolvedValue({
      failed_theaters: 0,
      successful_theaters: 1,
      total_theaters: 1,
      total_movies: 0,
      total_showtimes: 0,
      errors: [],
    });
    mockGetScrapeAttemptsByReport.mockResolvedValueOnce([]);

    const { executeJob } = await import('../../src/index.js');

    await executeJob({
      type: 'scrape',
      triggerType: 'manual',
      reportId: 21,
      options: {
        resumeMode: true,
        pendingAttempts: [{ theater_id: 'C0072', date: '2026-03-01' }],
      },
    });

    expect(mockUpdateScrapeReport).toHaveBeenCalledWith(
      expect.anything(),
      21,
      expect.objectContaining({ status: 'failed' })
    );
    expect(mockScrapeJobsTotal.inc).toHaveBeenCalledWith({ status: 'failed', trigger: 'manual' });
  });

  it('should dispatch add_theater jobs to addTheaterAndScrape', async () => {
    mockAddTheaterAndScrape.mockResolvedValue({
      id: 'C0072',
      name: 'Theater Test',
      url: 'https://www.allocine.fr/seance/salle_gen_csalle=C0072.html',
    });

    const { executeJob } = await import('../../src/index.js');

    await executeJob({
      type: 'add_theater',
      triggerType: 'manual',
      reportId: 43,
      url: 'https://www.allocine.fr/seance/salle_gen_csalle=C0072.html',
    });

    expect(mockAddTheaterAndScrape).toHaveBeenCalledOnce();
    expect(mockRunScraper).not.toHaveBeenCalled();
  });

  it('should handle legacy jobs without type field as scrape', async () => {
    mockRunScraper.mockResolvedValue({
      failed_theaters: 0,
      successful_theaters: 1,
      total_theaters: 1,
      total_movies: 3,
      total_showtimes: 10,
      errors: [],
    });

    const { executeJob } = await import('../../src/index.js');

    // Cast as any to simulate legacy job without 'type' field
    await executeJob({
      triggerType: 'cron',
      reportId: 44,
    } as any);

    expect(mockRunScraper).toHaveBeenCalledOnce();
    expect(mockAddTheaterAndScrape).not.toHaveBeenCalled();
  });

  it('should reject add_theater jobs and update report to failed on error', async () => {
    mockAddTheaterAndScrape.mockRejectedValue(new Error('Invalid Allociné URL: bad-url'));

    const { executeJob } = await import('../../src/index.js');

    // Should not throw — errors are caught and reported
    await expect(executeJob({
      type: 'add_theater',
      triggerType: 'manual',
      reportId: 45,
      url: 'bad-url',
    })).resolves.toBeUndefined();

    // Should have updated report to failed
    expect(mockUpdateScrapeReport).toHaveBeenCalledWith(
      expect.anything(),
      45,
      expect.objectContaining({ status: 'failed' })
    );
  });
});
