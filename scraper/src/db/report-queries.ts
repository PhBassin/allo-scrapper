import { resumedNothingSql, sweepErrorSql, sweptReportSql, type ReportStatus } from 'allo-scrapper-scraper-protocol';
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

/**
 * Records a sign of life of a run. Its report is normally `running`, and this
 * costs one query; otherwise it is made `running` again if it can be.
 */
export async function touchHeartbeat(db: Pick<DB, 'query' | 'transaction'>, reportId: number): Promise<void> {
  const result = await db.query(
    `UPDATE scrape_reports SET heartbeat_at = NOW() WHERE id = $1 AND status = 'running'`,
    [reportId]
  );
  if (result.rowCount === 0) await reopenLiveReport(db, reportId);
}

/**
 * Locks a report and its parent, as `ScraperService.triggerResume` locks the
 * report it resumes. Parent first, in id order, as every other lock on these
 * rows. Look the children up in a later statement: it sees what the locks
 * waited for.
 */
async function lockReportAndParent(tx: Pick<DB, 'query'>, reportId: number): Promise<void> {
  await tx.query(
    `SELECT id FROM scrape_reports
     WHERE id = (SELECT parent_report_id FROM scrape_reports WHERE id = $1) FOR UPDATE`,
    [reportId]
  );
  await tx.query('SELECT id FROM scrape_reports WHERE id = $1 FOR UPDATE', [reportId]);
}

/** SQL condition: another child of the same parent has taken this report's place. */
const replacedSql = (report: string) => `EXISTS (
  SELECT 1 FROM scrape_reports other
  WHERE other.parent_report_id = ${report}.parent_report_id AND other.id <> ${report}.id
    AND ${resumedNothingSql('other')} IS NOT TRUE)`;

/**
 * Makes the report of a live run `running` again: its pickup could not be
 * written, or the sweep took the run for dead. Leaves alone a report its own
 * run has closed, and one whose pairs were handed over to another report: it
 * was resumed, or its parent was resumed again.
 */
async function reopenLiveReport(db: Pick<DB, 'transaction'>, reportId: number): Promise<void> {
  await db.transaction(async (tx) => {
    await lockReportAndParent(tx, reportId);
    await tx.query(
      `UPDATE scrape_reports own
       SET status = 'running', heartbeat_at = NOW(), completed_at = NULL,
           errors = CASE WHEN jsonb_typeof(errors) = 'array' THEN
             (SELECT jsonb_agg(entry) FROM jsonb_array_elements(errors) entry WHERE NOT ${sweepErrorSql('entry')})
           END
       WHERE id = $1
         AND (status = 'queued' OR ${sweptReportSql('own')})
         AND NOT EXISTS (
           SELECT 1 FROM scrape_reports child
           WHERE child.parent_report_id = own.id AND ${resumedNothingSql('child')} IS NOT TRUE)
         AND NOT ${replacedSql('own')}`,
      [reportId]
    );
  });
}

/**
 * Sets the report of a job this scraper has just taken `running`. A report the
 * sweep closed meanwhile (the job waited behind a long run) is opened again.
 *
 * Returns false, leaving the report as is, when the job must not run: it was
 * declared lost, and its pairs are scraped by another child of its parent, or
 * by its parent itself, which turned out to be alive.
 */
export async function pickUpScrapeReport(db: Pick<DB, 'transaction'>, reportId: number): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockReportAndParent(tx, reportId);

    const superseded = await tx.query(
      `SELECT own.id FROM scrape_reports own
       LEFT JOIN scrape_reports parent ON parent.id = own.parent_report_id
       WHERE own.id = $1 AND ${resumedNothingSql('own')}
         AND (parent.status = 'running' OR ${replacedSql('own')})`,
      [reportId]
    );
    if (superseded.rows.length > 0) return false;

    await tx.query(
      `UPDATE scrape_reports
       SET status = 'running', heartbeat_at = NOW(), completed_at = NULL, errors = NULL
       WHERE id = $1`,
      [reportId]
    );
    return true;
  });
}
