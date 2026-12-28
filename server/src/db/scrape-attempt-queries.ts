import { type DB } from './index.js';

export type ScrapeAttemptStatus =
  | 'pending'
  | 'success'
  | 'partial'
  | 'failed'
  | 'rate_limited'
  | 'not_attempted';

/** A movie found on a date's page whose processing failed. */
export interface FailedMovie {
  movie_id: number;
  title: string;
  error: string;
}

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

/** A ScrapeAttempt as listed in a report's details, with its theater's name. */
export interface ScrapeAttemptWithTheater extends ScrapeAttempt {
  /** `null` when the theater row no longer resolves. */
  theater_name: string | null;
}

/**
 * Attempt statuses a Resume re-scrapes: the single definition of
 * "resumable", shared by `getPendingScrapeAttempts` (what a Resume sends)
 * and the report details' `resumable_count` (what the UI offers). The whole
 * date of a `partial` attempt is re-scraped, not only its failed movies.
 */
export const RESUMABLE_ATTEMPT_STATUSES = [
  'partial',
  'failed',
  'rate_limited',
  'not_attempted',
] as const satisfies readonly ScrapeAttempt['status'][];

const RESUMABLE_STATUS_SET: ReadonlySet<ScrapeAttempt['status']> = new Set(RESUMABLE_ATTEMPT_STATUSES);

export function isResumableAttempt(status: ScrapeAttempt['status']): boolean {
  return RESUMABLE_STATUS_SET.has(status);
}

export interface CreateScrapeAttemptInput {
  report_id: number;
  theater_id: string;
  date: string;
  status?: ScrapeAttemptStatus;
}

export interface UpdateScrapeAttemptInput {
  status?: ScrapeAttemptStatus;
  error_type?: string;
  error_message?: string;
  http_status_code?: number;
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

// Create a new scrape attempt
export async function createScrapeAttempt(
  db: DB,
  input: CreateScrapeAttemptInput
): Promise<number> {
  const result = await db.query<{ id: number }>(
    `INSERT INTO scrape_attempts (report_id, theater_id, date, status)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (report_id, theater_id, date) DO UPDATE
     SET status = EXCLUDED.status, attempted_at = NOW()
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

// Get pending scrape attempts: the resumable ones (RESUMABLE_ATTEMPT_STATUSES)
export async function getPendingScrapeAttempts(
  db: Pick<DB, 'query'>,
  reportId: number
): Promise<ScrapeAttempt[]> {
  const result = await db.query<ScrapeAttempt>(
    `SELECT * FROM scrape_attempts
     WHERE report_id = $1
     AND status = ANY($2)
     ORDER BY theater_id, date`,
    [reportId, [...RESUMABLE_ATTEMPT_STATUSES]]
  );
  return result.rows;
}

// Get all scrape attempts for a report, with their theater's name
export async function getScrapeAttemptsByReport(
  db: DB,
  reportId: number
): Promise<ScrapeAttemptWithTheater[]> {
  const result = await db.query<ScrapeAttemptWithTheater>(
    `SELECT sa.*, t.name AS theater_name
     FROM scrape_attempts sa
     LEFT JOIN theaters t ON t.id = sa.theater_id
     WHERE sa.report_id = $1
     ORDER BY sa.theater_id, sa.date`,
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
