import { getRedisClient } from './redis-client.js';
import { progressTracker } from './progress-tracker.js';
import {
  createScrapeReport,
  deleteUntouchedScrapeReport,
  getLatestScrapeReport,
  getResumeReportId,
  hasReportInProgress,
  lockScrapeReport,
} from '../db/report-queries.js';
import { getPendingScrapeAttempts } from '../db/scrape-attempt-queries.js';
import { getTheaters } from '../db/theater-queries.js';
import { sweepOrphans } from './orphan-sweep.js';
import type { DB } from '../db/index.js';
import {
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  TheaterNotFoundError,
  ValidationError,
} from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export class ScraperService {
  constructor(private db: DB) {}

  /**
   * Triggers a new scrape job by publishing it to the Redis queue.
   * Validates the theaterId if provided.
   */
  async triggerScrape(options: { theaterId?: string; movieId?: number } = {}) {
    const { theaterId, movieId } = options;

    // Validate theaterId exists in database if provided
    if (theaterId) {
      const theaters = await getTheaters(this.db);
      const theaterExists = theaters.some(c => c.id === theaterId);

      if (!theaterExists) {
        throw new TheaterNotFoundError(theaterId);
      }
    }

    const reportId = await createScrapeReport(this.db, 'manual');

    // Reset stale events so new SSE subscribers don't receive previous session's
    // completed/failed events and immediately dismiss the progress panel.
    progressTracker.reset();

    const queueDepth = await getRedisClient().publishJob({
      type: 'scrape',
      reportId,
      triggerType: 'manual',
      options: {
        ...(theaterId && { theaterId }),
        ...(movieId && { movieId }),
      },
    });

    return { reportId, queueDepth };
  }

  /**
   * Resumes a finished report: creates its child report and queues a job for
   * its pending attempts only. A report is resumed at most once, so resumes
   * form a linear chain; a second one is refused with a 409 naming the child.
   * Refused with a 503 while Redis is down, before the child exists: the job
   * would wait for Redis, and the child would block its parent meanwhile.
   */
  async triggerResume(parentReportId: number) {
    const redis = getRedisClient();
    if (!(await redis.isAvailable())) {
      throw new ServiceUnavailableError('Job queue unavailable');
    }

    // A dead run becomes resumable, and a lost child frees its parent.
    await sweepOrphans(this.db);
    const { reportId, pendingAttempts } = await this.createResumeReport(parentReportId);

    // Reset stale events
    progressTracker.reset();

    try {
      const queueDepth = await redis.publishJob({
        type: 'scrape',
        reportId,
        triggerType: 'manual',
        options: {
          resumeMode: true,
          pendingAttempts: pendingAttempts.map(a => ({
            theater_id: a.theater_id,
            date: a.date,
          })),
        },
      });

      return { reportId, queueDepth, pendingAttempts: pendingAttempts.length };
    } catch (error) {
      await this.discardResumeReport(reportId, parentReportId);
      throw error;
    }
  }

  /**
   * Decides on the resume and creates the child report in one transaction,
   * under a lock on the parent. The child is looked up in a statement of its
   * own, after the lock: it then sees the child a concurrent resume has just
   * committed.
   */
  private createResumeReport(parentReportId: number) {
    return this.db.transaction(async (tx) => {
      const parent = await lockScrapeReport(tx, parentReportId);
      if (!parent) {
        throw new NotFoundError('Report not found');
      }

      const resumedByReportId = await getResumeReportId(tx, parentReportId);
      if (resumedByReportId !== null) {
        throw new ConflictError('Report already resumed', [{ resumedByReportId }]);
      }
      if (parent.status === 'queued' || parent.status === 'running') {
        throw new ConflictError(`Report is still ${parent.status}`);
      }

      const pendingAttempts = await getPendingScrapeAttempts(tx, parentReportId);
      if (pendingAttempts.length === 0) {
        throw new ValidationError('No pending attempts to resume');
      }

      const reportId = await createScrapeReport(tx, 'manual', parentReportId);
      return { reportId, pendingAttempts };
    });
  }

  /**
   * Removes a child report whose publish failed: no run will ever fill it, and
   * it would block its parent for good. A child with signs of a run is kept:
   * Redis can take the job and lose the reply. Never throws, so that the caller
   * reports the publish error.
   */
  private async discardResumeReport(reportId: number, parentReportId: number): Promise<void> {
    try {
      const deleted = await deleteUntouchedScrapeReport(this.db, reportId);
      if (!deleted) {
        logger.warn('Kept a resume report whose publish failed: its run has started', { reportId, parentReportId });
      }
    } catch (error) {
      logger.error('Failed to remove a resume report whose job was not published', {
        reportId,
        parentReportId,
        error,
      });
    }
  }

  /**
   * Whether a scrape is under way, and the latest report. They can disagree: a
   * short run started later may have finished first. A queued job counts as
   * running: its progress is about to be published.
   */
  async getStatus() {
    await sweepOrphans(this.db);
    const [isRunning, latestReport] = await Promise.all([
      hasReportInProgress(this.db),
      getLatestScrapeReport(this.db),
    ]);
    return { isRunning, latestReport };
  }
}
