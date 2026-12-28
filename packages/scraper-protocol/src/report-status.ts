import type { ScrapeSummary } from './events.js';

/** Terminal status of a ScrapeReport once its run has finished. */
export type FinalReportStatus = 'success' | 'partial_success' | 'failed' | 'rate_limited';

/** Status of a ScrapeReport: `queued` until a scraper takes its job. */
export type ReportStatus = 'queued' | 'running' | FinalReportStatus;

/** Status of a ScrapeAttempt. */
export type AttemptStatus =
  | 'pending'
  | 'success'
  | 'partial'
  | 'failed'
  | 'rate_limited'
  | 'not_attempted';

type TheaterCounters = Pick<ScrapeSummary, 'failed_theaters' | 'successful_theaters'>;

/**
 * Attempt statuses meaning "this (theater, date) pair delivered data".
 * A report with none of them is `failed`. A `partial` attempt belongs here: its
 * page was fetched, even if some (or all) of its movies failed.
 */
const DATA_DELIVERED_STATUSES: ReadonlySet<AttemptStatus> = new Set<AttemptStatus>(['success', 'partial']);

/**
 * Derives a finished report's status. The report's ScrapeAttempts are the
 * source of truth (ADR 0003), in this priority:
 *   1. `rate_limited` if any attempt is `rate_limited`;
 *   2. `success` if every attempt is `success`;
 *   3. `failed` if no attempt is `success` or `partial`;
 *   4. `partial_success` otherwise.
 * A run that recorded no attempt keeps the theater-counter rule, except a
 * Resume: it only plans the parent's pending pairs, so recording none means
 * it scraped nothing, and it is `failed`.
 */
export function deriveReportStatus(
  attempts: ReadonlyArray<{ status: AttemptStatus }>,
  counters: TheaterCounters,
  options: { resumeMode?: boolean } = {}
): FinalReportStatus {
  if (attempts.length > 0) return deriveFromAttempts(attempts);
  return options.resumeMode ? 'failed' : deriveFromCounters(counters);
}

/** The attempt rule alone. A report without any attempt is `failed`. */
export function deriveFromAttempts(attempts: ReadonlyArray<{ status: AttemptStatus }>): FinalReportStatus {
  if (attempts.some(a => a.status === 'rate_limited')) return 'rate_limited';
  if (!attempts.some(a => DATA_DELIVERED_STATUSES.has(a.status))) return 'failed';
  return attempts.every(a => a.status === 'success') ? 'success' : 'partial_success';
}

function deriveFromCounters(counters: TheaterCounters): FinalReportStatus {
  if (counters.failed_theaters === 0) return 'success';
  return counters.successful_theaters > 0 ? 'partial_success' : 'failed';
}
