import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ScraperService } from './scraper-service.js';
import * as reportQueries from '../db/report-queries.js';
import * as attemptQueries from '../db/scrape-attempt-queries.js';
import * as theaterQueries from '../db/theater-queries.js';
import * as redisClient from './redis-client.js';
import { sweepOrphans } from './orphan-sweep.js';
import { progressTracker } from './progress-tracker.js';
import { logger } from '../utils/logger.js';
import { type DB } from '../db/index.js';

vi.mock('../db/report-queries.js');
vi.mock('../db/scrape-attempt-queries.js');
vi.mock('../db/theater-queries.js');
vi.mock('./redis-client.js');
vi.mock('./orphan-sweep.js');
vi.mock('./progress-tracker.js', () => ({
  progressTracker: {
    reset: vi.fn(),
  },
}));

vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

describe('ScraperService', () => {
  let scraperService: ScraperService;
  const mockDb = {} as DB;

  beforeEach(() => {
    vi.clearAllMocks();
    scraperService = new ScraperService(mockDb);
  });

  describe('triggerScrape', () => {
    it('should throw error if theaterId provided but not found', async () => {
      vi.mocked(theaterQueries.getTheaters).mockResolvedValue([{ id: 'C1' }] as any);
      await expect(scraperService.triggerScrape({ theaterId: 'UNKNOWN' })).rejects.toThrow('Theater not found');
    });

    it('should trigger scrape successfully', async () => {
      const mockPublish = vi.fn().mockResolvedValue(1);
      vi.mocked(redisClient.getRedisClient).mockReturnValue({ publishJob: mockPublish } as any);
      vi.mocked(reportQueries.createScrapeReport).mockResolvedValue(42 as any);
      vi.mocked(theaterQueries.getTheaters).mockResolvedValue([{ id: 'C1' }] as any);

      const result = await scraperService.triggerScrape({ theaterId: 'C1', movieId: 123 });

      expect(result.reportId).toBe(42);
      expect(progressTracker.reset).toHaveBeenCalled();
      expect(mockPublish).toHaveBeenCalledWith(expect.objectContaining({
        type: 'scrape',
        reportId: 42,
        options: { theaterId: 'C1', movieId: 123 }
      }));
    });
  });

  describe('getStatus', () => {
    it('is running while any report is in progress, whatever the latest one says', async () => {
      vi.mocked(reportQueries.hasReportInProgress).mockResolvedValue(true);
      vi.mocked(reportQueries.getLatestScrapeReport).mockResolvedValue({ id: 1, status: 'success' } as any);
      const result = await scraperService.getStatus();
      expect(result.isRunning).toBe(true);
      expect(result.latestReport?.id).toBe(1);
    });

    it('sweeps the orphan reports before reading the others', async () => {
      await scraperService.getStatus();

      const [sweep] = vi.mocked(sweepOrphans).mock.invocationCallOrder;
      const [read] = vi.mocked(reportQueries.getLatestScrapeReport).mock.invocationCallOrder;
      const [check] = vi.mocked(reportQueries.hasReportInProgress).mock.invocationCallOrder;
      expect(sweep).toBeLessThan(Math.min(read, check));
    });

    it('should return isRunning=false if no report', async () => {
      vi.mocked(reportQueries.hasReportInProgress).mockResolvedValue(false);
      vi.mocked(reportQueries.getLatestScrapeReport).mockResolvedValue(undefined);
      const result = await scraperService.getStatus();
      expect(result.isRunning).toBe(false);
      expect(result.latestReport).toBeUndefined();
    });
  });

  describe('triggerResume', () => {
    const tx = { query: vi.fn() };
    const transaction = vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx));
    const resumeDb = { transaction } as unknown as DB;
    const publishJob = vi.fn();
    const isAvailable = vi.fn();
    const pending = [
      { theater_id: 'C0042', date: '2026-03-26' },
      { theater_id: 'C0089', date: '2026-03-25' },
    ];

    beforeEach(() => {
      publishJob.mockResolvedValue(1);
      isAvailable.mockResolvedValue(true);
      vi.mocked(redisClient.getRedisClient).mockReturnValue({ publishJob, isAvailable } as any);
      vi.mocked(reportQueries.lockScrapeReport).mockResolvedValue({ id: 123, status: 'partial_success' });
      vi.mocked(reportQueries.getResumeReportId).mockResolvedValue(null);
      vi.mocked(reportQueries.createScrapeReport).mockResolvedValue(124);
      vi.mocked(reportQueries.deleteUntouchedScrapeReport).mockResolvedValue(true);
      vi.mocked(attemptQueries.getPendingScrapeAttempts).mockResolvedValue(pending as any);
      scraperService = new ScraperService(resumeDb);
    });

    function expectNothingStarted() {
      expect(reportQueries.createScrapeReport).not.toHaveBeenCalled();
      expect(progressTracker.reset).not.toHaveBeenCalled();
      expect(publishJob).not.toHaveBeenCalled();
    }

    it('creates the child report and queues only the pending pairs', async () => {
      const result = await scraperService.triggerResume(123);

      expect(result).toEqual({ reportId: 124, queueDepth: 1, pendingAttempts: 2 });
      expect(reportQueries.createScrapeReport).toHaveBeenCalledWith(tx, 'manual', 123);
      expect(progressTracker.reset).toHaveBeenCalled();
      expect(publishJob).toHaveBeenCalledExactlyOnceWith({
        type: 'scrape',
        reportId: 124,
        triggerType: 'manual',
        options: { resumeMode: true, pendingAttempts: pending },
      });
    });

    it('reads the child and the pending pairs under the lock on the parent', async () => {
      await scraperService.triggerResume(123);

      const order = (fn: unknown) => vi.mocked(fn as () => void).mock.invocationCallOrder[0];
      expect(reportQueries.lockScrapeReport).toHaveBeenCalledWith(tx, 123);
      expect(reportQueries.getResumeReportId).toHaveBeenCalledWith(tx, 123);
      expect(attemptQueries.getPendingScrapeAttempts).toHaveBeenCalledWith(tx, 123);
      expect(order(reportQueries.lockScrapeReport)).toBeLessThan(order(reportQueries.getResumeReportId));
      expect(order(reportQueries.lockScrapeReport)).toBeLessThan(order(attemptQueries.getPendingScrapeAttempts));
    });

    it('publishes the job once the transaction is over', async () => {
      let open = false;
      transaction.mockImplementationOnce(async (fn) => {
        open = true;
        const result = await fn(tx);
        open = false;
        return result;
      });
      publishJob.mockImplementation(async () => {
        expect(open).toBe(false);
        return 1;
      });

      await scraperService.triggerResume(123);

      expect(publishJob).toHaveBeenCalledTimes(1);
    });

    it('refuses with a 503, before any transaction, when Redis is unavailable', async () => {
      isAvailable.mockResolvedValue(false);

      await expect(scraperService.triggerResume(123)).rejects.toMatchObject({
        statusCode: 503,
        message: 'Job queue unavailable',
      });
      expect(transaction).not.toHaveBeenCalled();
      expectNothingStarted();
    });

    it('refuses an unknown report with a 404', async () => {
      vi.mocked(reportQueries.lockScrapeReport).mockResolvedValue(undefined);

      await expect(scraperService.triggerResume(123)).rejects.toMatchObject({ statusCode: 404 });
      expectNothingStarted();
    });

    it('refuses a report that already has a child, even with nothing left to resume', async () => {
      vi.mocked(reportQueries.getResumeReportId).mockResolvedValue(200);
      vi.mocked(attemptQueries.getPendingScrapeAttempts).mockResolvedValue([]);

      await expect(scraperService.triggerResume(123)).rejects.toMatchObject({
        name: 'ConflictError',
        statusCode: 409,
        message: 'Report already resumed',
        details: [{ resumedByReportId: 200 }],
      });
      expectNothingStarted();
    });

    it('refuses a report still running, without a child id', async () => {
      vi.mocked(reportQueries.lockScrapeReport).mockResolvedValue({ id: 123, status: 'running' });

      const error = await scraperService.triggerResume(123).catch((e: unknown) => e);

      expect(error).toMatchObject({ statusCode: 409, message: 'Report is still running' });
      expect((error as { details?: unknown }).details).toBeUndefined();
      expectNothingStarted();
    });

    it('refuses a report without pending pairs with a 400', async () => {
      vi.mocked(attemptQueries.getPendingScrapeAttempts).mockResolvedValue([]);

      await expect(scraperService.triggerResume(123)).rejects.toMatchObject({ statusCode: 400 });
      expectNothingStarted();
    });

    it('publishes nothing when the child report cannot be created', async () => {
      vi.mocked(reportQueries.createScrapeReport).mockRejectedValue(new Error('insert failed'));

      await expect(scraperService.triggerResume(123)).rejects.toThrow('insert failed');
      expect(publishJob).not.toHaveBeenCalled();
      expect(reportQueries.deleteUntouchedScrapeReport).not.toHaveBeenCalled();
    });

    it('removes the child report when the job cannot be published', async () => {
      publishJob.mockRejectedValue(new Error('Redis down'));

      await expect(scraperService.triggerResume(123)).rejects.toThrow('Redis down');
      expect(reportQueries.deleteUntouchedScrapeReport).toHaveBeenCalledExactlyOnceWith(resumeDb, 124);
    });

    it('reports the publish error and logs it when the child is kept because its run started', async () => {
      publishJob.mockRejectedValue(new Error('Connection is closed.'));
      vi.mocked(reportQueries.deleteUntouchedScrapeReport).mockResolvedValue(false);

      await expect(scraperService.triggerResume(123)).rejects.toThrow('Connection is closed.');
      expect(logger.warn).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ reportId: 124, parentReportId: 123 })
      );
    });

    it('logs a failed removal and still reports the publish error', async () => {
      publishJob.mockRejectedValue(new Error('Redis down'));
      vi.mocked(reportQueries.deleteUntouchedScrapeReport).mockRejectedValue(new Error('db down'));

      await expect(scraperService.triggerResume(123)).rejects.toThrow('Redis down');
      expect(logger.error).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ reportId: 124, parentReportId: 123 })
      );
    });
  });
});
