import { deriveReportStatus, interruptPendingAttempts, type FinalReportStatus } from 'allo-scrapper-scraper-protocol';
import type { DB } from '../db/client.js';
import { getScrapeAttemptsByReport, type ScrapeAttempt } from '../db/scrape-attempt-queries.js';
import { updateScrapeReport } from '../db/report-queries.js';
import { updateScheduleRunStatus } from '../db/schedule-queries.js';
import { logger } from '../utils/logger.js';
import type { ScrapeSummary } from '../types/scraper.js';

/** Domain of `scrape_schedules.last_run_status` — it has no `rate_limited`. */
export type ScheduleRunStatus = 'success' | 'partial_success' | 'failed';

/** Report error of a Resume that recorded no attempt. */
export const RESUME_SCRAPED_NOTHING_ERROR =
  'Resume recorded no attempt: no pending pair could be scraped (outside the scrape window, not published by the source, or theater no longer configured)';

/** A schedule records a rate-limited run as a partial success. */
export function toScheduleRunStatus(status: FinalReportStatus): ScheduleRunStatus {
  return status === 'rate_limited' ? 'partial_success' : status;
}

/**
 * Closes a finished run: derives the report status from the report's
 * attempts, stamps it with the run counters and, for a scheduled run,
 * records the schedule's last run status. Returns the derived status.
 * A Resume (`resumeMode`) that recorded no attempt is `failed`, with an
 * explanatory entry in the report errors.
 */
export async function completeScrapeReport(
  db: DB,
  reportId: number,
  summary: ScrapeSummary,
  options: { scheduleId?: number; resumeMode?: boolean } = {}
): Promise<FinalReportStatus> {
  let attempts: ScrapeAttempt[] = [];
  let attemptsRead = false;
  try {
    attempts = await getScrapeAttemptsByReport(db, reportId);
    attemptsRead = true;
  } catch (error) {
    logger.warn('Could not read the report attempts, deriving its status from counters', {
      reportId,
      error,
    });
  }

  // Unreadable attempts say nothing about what the Resume scraped: counters.
  const resumeScrapedNothing = Boolean(options.resumeMode) && attemptsRead && attempts.length === 0;
  const status = deriveReportStatus(attempts, summary, { resumeMode: resumeScrapedNothing });
  const errors = resumeScrapedNothing
    ? [
        ...summary.errors,
        { theater_name: 'System', theater_id: 'system', error: RESUME_SCRAPED_NOTHING_ERROR },
      ]
    : summary.errors;
  if (resumeScrapedNothing) {
    logger.warn('Resume recorded no attempt, marking its report failed', { reportId });
  }

  await updateScrapeReport(db, reportId, {
    status,
    completed_at: new Date().toISOString(),
    total_theaters: summary.total_theaters,
    successful_theaters: summary.successful_theaters,
    failed_theaters: summary.failed_theaters,
    total_movies_scraped: summary.total_movies,
    total_showtimes_scraped: summary.total_showtimes,
    errors,
  });

  if (options.scheduleId) {
    await updateScheduleRunStatus(db, options.scheduleId, toScheduleRunStatus(status));
  }

  return status;
}

/**
 * Closes the report of a run that threw. Its `pending` attempts are ended too:
 * they could not be resumed. Never throws; if the database cannot be written,
 * the report stays `running` and the sweep closes it later.
 */
export async function failScrapeReport(db: DB, reportId: number, error: unknown): Promise<void> {
  const errorMessage = error instanceof Error ? error.message : String(error);
  try {
    await db.transaction(async (tx) => {
      // The report first, then its attempts: the order of the sweep's locks.
      await updateScrapeReport(tx, reportId, {
        status: 'failed',
        completed_at: new Date().toISOString(),
        errors: [{ theater_name: 'System', error: errorMessage }],
      });
      await interruptPendingAttempts(tx, reportId);
    });
  } catch (updateError) {
    logger.error('Could not close the report of a failed run', { reportId, error: updateError });
  }
}
