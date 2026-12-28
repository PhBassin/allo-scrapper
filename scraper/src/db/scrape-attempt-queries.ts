import { type DB } from './client.js';
import type { FailedMovie } from '../types/scraper.js';

export type ScrapeAttemptStatus =
  | 'pending'
  | 'success'
  | 'partial'
  | 'failed'
  | 'rate_limited'
  | 'not_attempted';

export interface ScrapeAttempt {
  id: number;
  report_id: number;
  theater_id: string;
  date: string;
  status: ScrapeAttemptStatus;
  error_type?: string | null;
  error_message?: string | null;
  http_status_code?: number | null;
  movies_scraped: number;
  showtimes_scraped: number;
  /** Movies the parser kept from the date's page (see CONTEXT.md); `null` when it was not fetched or not recorded. */
  movies_found?: number | null;
  /** The movies that failed, on a `partial` attempt; `null` otherwise. */
  failed_movies?: FailedMovie[] | null;
  attempted_at: string;
}

export interface CreateScrapeAttemptInput {
  report_id: number;
  theater_id: string;
  date: string;
  status?: ScrapeAttemptStatus;
}

export interface UpdateScrapeAttemptInput {
  status?: ScrapeAttemptStatus;
  /** `null` clears the column, for the three error fields. */
  error_type?: string | null;
  error_message?: string | null;
  http_status_code?: number | null;
  movies_scraped?: number;
  showtimes_scraped?: number;
  movies_found?: number;
  /** `null` clears the column. */
  failed_movies?: FailedMovie[] | null;
}

/**
 * JSON text for the `failed_movies` column: node-pg would turn a bare array
 * into a PostgreSQL array. JSONB refuses NUL and unpaired surrogates, which a
 * scraped title or an error message may hold; they become U+FFFD, so that one
 * such movie does not lose the whole attempt.
 */
function serializeFailedMovies(movies: FailedMovie[]): string {
  return JSON.stringify(movies, (_key, value: unknown) =>
    typeof value === 'string' ? value.replace(/[\0\p{Surrogate}]/gu, '\ufffd') : value
  );
}

/**
 * Records every pair a run plans as `not_attempted`, before it scrapes the
 * first one: what the run does not reach, even if it dies, stays resumable.
 */
export async function createAttemptPlan(
  db: Pick<DB, 'query'>,
  reportId: number,
  pairs: Array<{ theater_id: string; date: string }>
): Promise<void> {
  if (pairs.length === 0) return;
  await db.query(
    `INSERT INTO scrape_attempts (report_id, theater_id, date, status)
     SELECT $1, theater_id, date, 'not_attempted'
     FROM unnest($2::text[], $3::text[]) AS plan(theater_id, date)
     ON CONFLICT (report_id, theater_id, date) DO NOTHING`,
    [reportId, pairs.map(p => p.theater_id), pairs.map(p => p.date)]
  );
}

/** Takes the dates a theater turns out not to publish out of a run's plan. */
export async function deleteUnpublishedAttempts(
  db: Pick<DB, 'query'>,
  reportId: number,
  theaterId: string,
  dates: string[]
): Promise<void> {
  await db.query(
    `DELETE FROM scrape_attempts
     WHERE report_id = $1 AND theater_id = $2 AND date = ANY($3) AND status = 'not_attempted'`,
    [reportId, theaterId, dates]
  );
}

/**
 * Starts an attempt (or records one that ends at once). Its row usually comes
 * from the run's plan; it is created if missing.
 */
export async function createScrapeAttempt(
  db: DB,
  input: CreateScrapeAttemptInput
): Promise<number> {
  const result = await db.query<{ id: number }>(
    `INSERT INTO scrape_attempts (report_id, theater_id, date, status)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (report_id, theater_id, date) DO UPDATE
     SET status = EXCLUDED.status, attempted_at = NOW(),
         error_type = NULL, error_message = NULL, http_status_code = NULL
     RETURNING id`,
    [input.report_id, input.theater_id, input.date, input.status || 'pending']
  );
  return result.rows[0].id;
}

// Update a scrape attempt
export async function updateScrapeAttempt(
  db: DB,
  attemptId: number,
  data: UpdateScrapeAttemptInput
): Promise<void> {
  const fields: string[] = [];
  const values: unknown[] = [];
  let paramIndex = 1;

  if (data.status) {
    fields.push(`status = $${paramIndex++}`);
    values.push(data.status);
  }
  if (data.error_type !== undefined) {
    fields.push(`error_type = $${paramIndex++}`);
    values.push(data.error_type);
  }
  if (data.error_message !== undefined) {
    fields.push(`error_message = $${paramIndex++}`);
    values.push(data.error_message);
  }
  if (data.http_status_code !== undefined) {
    fields.push(`http_status_code = $${paramIndex++}`);
    values.push(data.http_status_code);
  }
  if (data.movies_scraped !== undefined) {
    fields.push(`movies_scraped = $${paramIndex++}`);
    values.push(data.movies_scraped);
  }
  if (data.showtimes_scraped !== undefined) {
    fields.push(`showtimes_scraped = $${paramIndex++}`);
    values.push(data.showtimes_scraped);
  }
  if (data.movies_found !== undefined) {
    fields.push(`movies_found = $${paramIndex++}`);
    values.push(data.movies_found);
  }
  if (data.failed_movies !== undefined) {
    fields.push(`failed_movies = $${paramIndex++}`);
    values.push(data.failed_movies && serializeFailedMovies(data.failed_movies));
  }

  if (fields.length === 0) return;

  values.push(attemptId);
  await db.query(
    `UPDATE scrape_attempts
     SET ${fields.join(', ')}
     WHERE id = $${paramIndex}`,
    values
  );
}

// Get all scrape attempts for a report
export async function getScrapeAttemptsByReport(
  db: DB,
  reportId: number
): Promise<ScrapeAttempt[]> {
  const result = await db.query<ScrapeAttempt>(
    `SELECT * FROM scrape_attempts
     WHERE report_id = $1
     ORDER BY theater_id, date`,
    [reportId]
  );
  return result.rows;
}

// Get scrape attempt by report, theater, and date
export async function getScrapeAttempt(
  db: DB,
  reportId: number,
  theaterId: string,
  date: string
): Promise<ScrapeAttempt | null> {
  const result = await db.query<ScrapeAttempt>(
    `SELECT * FROM scrape_attempts
     WHERE report_id = $1 AND theater_id = $2 AND date = $3`,
    [reportId, theaterId, date]
  );
  return result.rows[0] || null;
}

// Check if a theater/date was successfully scraped in any report
export async function hasSuccessfulAttempt(
  db: DB,
  theaterId: string,
  date: string
): Promise<boolean> {
  const result = await db.query<{ exists: boolean }>(
    `SELECT EXISTS(
       SELECT 1 FROM scrape_attempts
       WHERE theater_id = $1 AND date = $2 AND status = 'success'
     ) as exists`,
    [theaterId, date]
  );
  return result.rows[0].exists;
}
