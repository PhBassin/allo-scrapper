import { resumedNothingSql, type ReportStatus } from 'allo-scrapper-scraper-protocol';
import { type DB } from './client.js';

export interface ScrapeReport {
  id: number;
  started_at: string;
  completed_at?: string;
  status: ReportStatus;
  trigger_type: 'manual' | 'cron';
  total_theaters?: number;
  successful_theaters?: number;
  failed_theaters?: number;
  total_movies_scraped?: number;
  total_showtimes_scraped?: number;
  errors?: unknown[];
  progress_log?: unknown[];
}

/** Creates the report of a run this scraper starts itself: `running` at once. */
export async function createScrapeReport(
  db: DB,
  triggerType: 'manual' | 'cron'
): Promise<number> {
  const result = await db.query<{ id: number }>(
    `INSERT INTO scrape_reports (started_at, heartbeat_at, status, trigger_type)
     VALUES (NOW(), NOW(), 'running', $1)
     RETURNING id`,
    [triggerType]
  );
  return result.rows[0].id;
}

// Update a scrape report
export async function updateScrapeReport(
  db: Pick<DB, 'query'>,
  reportId: number,
  data: Partial<Omit<ScrapeReport, 'id' | 'started_at'>>
): Promise<void> {
  const fields: string[] = [];
  const values: unknown[] = [];
  let paramIndex = 1;

  if (data.completed_at !== undefined) {
    fields.push(`completed_at = $${paramIndex++}`);
    values.push(data.completed_at);
  }
  if (data.status) {
    fields.push(`status = $${paramIndex++}`);
    values.push(data.status);
  }
  if (data.total_theaters !== undefined) {
    fields.push(`total_theaters = $${paramIndex++}`);
    values.push(data.total_theaters);
  }
  if (data.successful_theaters !== undefined) {
    fields.push(`successful_theaters = $${paramIndex++}`);
    values.push(data.successful_theaters);
  }
  if (data.failed_theaters !== undefined) {
    fields.push(`failed_theaters = $${paramIndex++}`);
    values.push(data.failed_theaters);
  }
  if (data.total_movies_scraped !== undefined) {
    fields.push(`total_movies_scraped = $${paramIndex++}`);
    values.push(data.total_movies_scraped);
  }
  if (data.total_showtimes_scraped !== undefined) {
    fields.push(`total_showtimes_scraped = $${paramIndex++}`);
    values.push(data.total_showtimes_scraped);
  }
  if (data.errors !== undefined) {
    fields.push(`errors = $${paramIndex++}`);
    values.push(JSON.stringify(data.errors));
  }
  if (data.progress_log !== undefined) {
    fields.push(`progress_log = $${paramIndex++}`);
    values.push(JSON.stringify(data.progress_log));
  }

  if (fields.length === 0) return;

  values.push(reportId);
  await db.query(
    `UPDATE scrape_reports SET ${fields.join(', ')} WHERE id = $${paramIndex}`,
    values
  );
}

/** Records a sign of life of a run. Only a `running` report has one. */
export async function touchHeartbeat(db: Pick<DB, 'query'>, reportId: number): Promise<void> {
  await db.query(
    `UPDATE scrape_reports SET heartbeat_at = NOW() WHERE id = $1 AND status = 'running'`,
    [reportId]
  );
}

/**
 * Sets the report of a job this scraper has just taken `running`. A report the
 * sweep closed meanwhile (the job waited behind a long run) is opened again.
 *
 * Returns false, leaving the report as is, when the job must not run: it was
 * declared lost and another child of its parent has taken its place, so that
 * both would scrape the same pairs. The parent row is locked first, as
 * `ScraperService.triggerResume` does on the server: a resume of that parent
 * and this pickup see each other's result.
 */
export async function pickUpScrapeReport(db: Pick<DB, 'transaction'>, reportId: number): Promise<boolean> {
  return db.transaction(async (tx) => {
    // Parent then child, in id order, as every other lock on these rows.
    await tx.query(
      `SELECT id FROM scrape_reports
       WHERE id = (SELECT parent_report_id FROM scrape_reports WHERE id = $1) FOR UPDATE`,
      [reportId]
    );
    await tx.query('SELECT id FROM scrape_reports WHERE id = $1 FOR UPDATE', [reportId]);

    // A statement of its own, after the locks: it sees what they waited for.
    const replaced = await tx.query(
      `SELECT other.id FROM scrape_reports own
       JOIN scrape_reports other ON other.parent_report_id = own.parent_report_id AND other.id <> own.id
       WHERE own.id = $1 AND ${resumedNothingSql('own')} AND ${resumedNothingSql('other')} IS NOT TRUE
       LIMIT 1`,
      [reportId]
    );
    if (replaced.rows.length > 0) return false;

    await tx.query(
      `UPDATE scrape_reports
       SET status = 'running', heartbeat_at = NOW(), completed_at = NULL, errors = NULL
       WHERE id = $1`,
      [reportId]
    );
    return true;
  });
}
