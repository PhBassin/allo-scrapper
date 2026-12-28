/**
 * What `main` does at startup and around a run it starts itself (cron and
 * direct modes). The module runs `main` when it loads: each test loads a fresh
 * copy in its own RUN_MODE.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { CronModeDeps } from '../../src/cron/cron-mode.js';

const mocks = vi.hoisted(() => ({
  runScraper: vi.fn(),
  createScrapeReport: vi.fn(),
  completeScrapeReport: vi.fn(),
  failScrapeReport: vi.fn(),
  updateScheduleRunStatus: vi.fn(),
  runCronMode: vi.fn(),
  trySweepOrphanReports: vi.fn(),
  consumerStart: vi.fn(),
  disconnectRedis: vi.fn(),
  redisLpop: vi.fn(),
  dbEnd: vi.fn(),
  /** The reports whose heartbeat is being kept. */
  beating: new Set<number>(),
}));

vi.mock('allo-scrapper-scraper-protocol', () => ({ trySweepOrphanReports: mocks.trySweepOrphanReports }));
vi.mock('../../src/scraper/index.js', () => ({ runScraper: mocks.runScraper, addTheaterAndScrape: vi.fn() }));
vi.mock('../../src/scraper/heartbeat.js', () => ({
  withHeartbeat: async (_db: unknown, reportId: number, run: () => Promise<unknown>) => {
    mocks.beating.add(reportId);
    try {
      return await run();
    } finally {
      mocks.beating.delete(reportId);
    }
  },
}));
vi.mock('../../src/scraper/report-status.js', () => ({
  completeScrapeReport: mocks.completeScrapeReport,
  failScrapeReport: mocks.failScrapeReport,
}));
vi.mock('../../src/db/report-queries.js', () => ({
  createScrapeReport: mocks.createScrapeReport,
  updateScrapeReport: vi.fn(),
  pickUpScrapeReport: vi.fn(),
}));
vi.mock('../../src/db/schedule-queries.js', () => ({
  getEnabledSchedules: vi.fn(),
  updateScheduleRunStatus: mocks.updateScheduleRunStatus,
}));
vi.mock('../../src/cron/cron-mode.js', () => ({ runCronMode: mocks.runCronMode }));
vi.mock('../../src/redis/client.js', () => ({
  getRedisPublisher: () => ({ emit: vi.fn() }),
  getRedisConsumer: () => ({ start: mocks.consumerStart, stop: vi.fn() }),
  getRedisSubscriber: vi.fn(),
  disconnectRedis: mocks.disconnectRedis,
}));
vi.mock('ioredis', () => ({
  default: class {
    lpop = mocks.redisLpop;
    quit = vi.fn();
  },
}));
vi.mock('../../src/db/client.js', () => ({ db: { end: mocks.dbEnd } }));
vi.mock('../../src/utils/tracer.js', () => ({ initTracing: vi.fn() }));
vi.mock('../../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const REPORT_ID = 42;
const SUMMARY = { successful_theaters: 1 };

describe('run modes', () => {
  let exit: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    vi.stubEnv('METRICS_PORT', '0');
    exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    mocks.createScrapeReport.mockResolvedValue(REPORT_ID);
    mocks.trySweepOrphanReports.mockResolvedValue(undefined);
    mocks.redisLpop.mockResolvedValue(null);
    mocks.runScraper.mockReset().mockResolvedValue(SUMMARY);
    mocks.failScrapeReport.mockResolvedValue(undefined);
    mocks.updateScheduleRunStatus.mockResolvedValue(undefined);
    mocks.completeScrapeReport.mockReset().mockResolvedValue('success');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function start(mode: string) {
    vi.stubEnv('RUN_MODE', mode);
    await import('../../src/index.js');
  }

  it.each([
    ['consumer', mocks.consumerStart],
    ['oneshot', mocks.redisLpop],
    ['cron', mocks.runCronMode],
    ['direct', mocks.runScraper],
  ])('sweeps the orphans at startup in %s mode, without waiting for it', async (mode, started) => {
    // A database that never answers.
    mocks.trySweepOrphanReports.mockReturnValue(new Promise(() => {}));

    await start(mode);

    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    expect(mocks.trySweepOrphanReports).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['oneshot', mocks.redisLpop],
    ['direct', mocks.completeScrapeReport],
  ])('waits for the startup sweep before it closes the database in %s mode', async (mode, worked) => {
    let swept!: () => void;
    mocks.trySweepOrphanReports.mockReturnValue(new Promise<void>((resolve) => { swept = resolve; }));

    await start(mode);
    await vi.waitFor(() => expect(worked).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.dbEnd).not.toHaveBeenCalled();

    swept();
    await vi.waitFor(() => expect(mocks.dbEnd).toHaveBeenCalledTimes(1));
  });

  describe('a scheduled run', () => {
    async function runSchedule() {
      await start('cron');
      await vi.waitFor(() => expect(mocks.runCronMode).toHaveBeenCalled());
      const [{ runSchedule: run }] = mocks.runCronMode.mock.calls[0] as [CronModeDeps];
      await run({ id: 7, name: 'Nuit' } as never);
    }

    it('keeps its heartbeat until its report is completed', async () => {
      let beating: number[] = [];
      mocks.completeScrapeReport.mockImplementationOnce(async () => {
        beating = [...mocks.beating];
        return 'success';
      });

      await runSchedule();

      expect(mocks.runScraper).toHaveBeenCalledWith(expect.anything(), { reportId: REPORT_ID });
      expect(beating).toEqual([REPORT_ID]);
      expect(mocks.beating.size).toBe(0);
    });

    it('that throws fails its report and its schedule', async () => {
      const error = new Error('boom');
      mocks.runScraper.mockRejectedValueOnce(error);

      await runSchedule();

      expect(mocks.failScrapeReport).toHaveBeenCalledWith(expect.anything(), REPORT_ID, error);
      expect(mocks.updateScheduleRunStatus).toHaveBeenCalledWith(expect.anything(), 7, 'failed');
      expect(mocks.beating.size).toBe(0);
    });
  });

  describe('a direct run', () => {
    it('keeps its heartbeat while it scrapes', async () => {
      let beating: number[] = [];
      mocks.runScraper.mockImplementationOnce(async () => {
        beating = [...mocks.beating];
        return SUMMARY;
      });

      await start('direct');
      await vi.waitFor(() => expect(mocks.dbEnd).toHaveBeenCalled());

      expect(beating).toEqual([REPORT_ID]);
      expect(mocks.completeScrapeReport).toHaveBeenCalledWith(expect.anything(), REPORT_ID, SUMMARY);
    });

    it('that throws fails its report, then the process', async () => {
      const error = new Error('boom');
      mocks.runScraper.mockRejectedValueOnce(error);

      await start('direct');
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));

      expect(mocks.failScrapeReport).toHaveBeenCalledWith(expect.anything(), REPORT_ID, error);
      expect(mocks.disconnectRedis).toHaveBeenCalled();
    });

    it('still scrapes without a report when it cannot be created', async () => {
      mocks.createScrapeReport.mockRejectedValueOnce(new Error('db down'));

      await start('direct');
      await vi.waitFor(() => expect(mocks.dbEnd).toHaveBeenCalled());

      expect(mocks.runScraper).toHaveBeenCalledWith(expect.anything(), undefined);
      expect(mocks.completeScrapeReport).not.toHaveBeenCalled();
    });
  });
});
