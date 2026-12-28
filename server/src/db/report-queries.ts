import { resumedNothingSql, type ReportStatus } from 'allo-scrapper-scraper-protocol';
import { type DB } from './index.js';

// ============================================================================
// SCRAPE REPORTS QUERIES
// ============================================================================

export interface ScrapeReport {
  id: number;
  started_at: string;
  completed_at?: string;
  status: ReportStatus;
  /** Last sign of life of the run; `null` while queued, and before migration 029. */
  heartbeat_at?: string | null;
  trigger_type: 'manual' | 'cron';
  total_theaters?: number;
  successful_theaters?: number;
  failed_theaters?: number;
  total_movies_scraped?: number;
  total_showtimes_scraped?: number;
  errors?: unknown[];
  progress_log?: unknown[];
  /** The report this one resumes, if any. */
  parent_report_id?: number | null;
  /** The report that resumed this one, if any (see `getResumeReportId`). */
  resumed_by_report_id?: number | null;
}

/** A child that holds its parent: any but one the sweep closed without any attempt. */
const IS_RESUME = `parent_report_id IS NOT NULL AND ${resumedNothingSql('resume')} IS NOT TRUE`;

// Reports with their `resumed_by_report_id`. The children are grouped once for
// the whole page, not looked up per report: parent_report_id has no index.
const SELECT_REPORTS = `
  SELECT sr.*, child.resumed_by_report_id
  FROM scrape_reports sr
  LEFT JOIN (
    SELECT parent_report_id, MAX(id) AS resumed_by_report_id
    FROM scrape_reports resume
    WHERE ${IS_RESUME}
    GROUP BY parent_report_id
  ) child ON child.parent_report_id = sr.id`;

/** Create the report of a job about to go to Redis: `queued` until a scraper takes it. */
export async function createScrapeReport(
  db: Pick<DB, 'query'>,
  triggerType: 'manual' | 'cron',
  parentReportId?: number
): Promise<number> {
  const result = await db.query<{ id: number }>(
    `INSERT INTO scrape_reports (started_at, status, trigger_type, parent_report_id)
     VALUES (NOW(), 'queued', $1, $2)
     RETURNING id`,
    [triggerType, parentReportId || null]
  );
  return result.rows[0].id;
}

/**
 * Lock a report's row until the caller's transaction ends, so that concurrent
 * resumes of the same report take turns. Takes a transaction client: on the
 * pool, the lock would end with the statement.
 */
export async function lockScrapeReport(
  tx: Pick<DB, 'query'> & { transaction?: never },
  reportId: number
): Promise<Pick<ScrapeReport, 'id' | 'status'> | undefined> {
  const result = await tx.query<Pick<ScrapeReport, 'id' | 'status'>>(
    'SELECT id, status FROM scrape_reports WHERE id = $1 FOR UPDATE',
    [reportId]
  );
  return result.rows[0];
}

/**
 * Id of the report that resumed this one, or null. Reports resumed several
 * times before the chain rule have several children: the latest one counts.
 * A child that resumed nothing does not count (see `resumedNothingSql`).
 */
export async function getResumeReportId(db: Pick<DB, 'query'>, reportId: number): Promise<number | null> {
  const result = await db.query<{ id: number | null }>(
    `SELECT MAX(id) AS id FROM scrape_reports resume WHERE parent_report_id = $1 AND ${IS_RESUME}`,
    [reportId]
  );
  return result.rows[0].id;
}

/**
 * Delete a report no run has touched: still `queued`, without any attempt.
 * One statement, to leave a starting run as little room as possible.
 * Returns whether the report was deleted.
 */
export async function deleteUntouchedScrapeReport(db: Pick<DB, 'query'>, reportId: number): Promise<boolean> {
  const result = await db.query(
    `DELETE FROM scrape_reports
     WHERE id = $1
       AND status = 'queued'
       AND NOT EXISTS (SELECT 1 FROM scrape_attempts WHERE report_id = $1)`,
    [reportId]
  );
  return result.rowCount === 1;
}

// Get a scrape report by ID
export async function getScrapeReport(db: DB, reportId: number): Promise<ScrapeReport | undefined> {
  const result = await db.query<ScrapeReport>(
    `${SELECT_REPORTS} WHERE sr.id = $1`,
    [reportId]
  );
  return result.rows[0];
}

// Get all scrape reports (paginated)
export async function getScrapeReports(
  db: DB,
  options: {
    limit?: number;
    offset?: number;
    status?: ScrapeReport['status'];
    triggerType?: 'manual' | 'cron';
  } = {}
): Promise<{ reports: ScrapeReport[]; total: number }> {
  const { limit = 20, offset = 0, status, triggerType } = options;

  const conditions: string[] = [];
  const params: unknown[] = [];
  let paramIndex = 1;

  if (status) {
    conditions.push(`status = $${paramIndex++}`);
    params.push(status);
  }
  if (triggerType) {
    conditions.push(`trigger_type = $${paramIndex++}`);
    params.push(triggerType);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  // Get total count and paginated results concurrently (Promise.all)
  const countParams = [...params];
  const listParams = [...params, limit, offset];

  const [countResult, result] = await Promise.all([
    db.query<{ count: string }>(
      `SELECT COUNT(*) as count FROM scrape_reports ${whereClause}`,
      countParams
    ),
    db.query<ScrapeReport>(
      `${SELECT_REPORTS}
       ${whereClause}
       ORDER BY started_at DESC 
       LIMIT $${paramIndex++} OFFSET $${paramIndex++}`,
      listParams
    )
  ]);

  const total = parseInt(countResult.rows[0].count);

  return {
    reports: result.rows,
    total
  };
}

// Get the timestamp of the last completed scrape
export async function getLastCompletedScrapeAt(db: DB): Promise<Date | null> {
  const result = await db.query<{ last_scrape: Date | null }>(
    `SELECT MAX(completed_at) AS last_scrape FROM scrape_reports WHERE status = 'completed'`,
    []
  );
  return result.rows[0]?.last_scrape ?? null;
}

/** Whether a report is waiting for a scraper or being run, however recent the others are. */
export async function hasReportInProgress(db: Pick<DB, 'query'>): Promise<boolean> {
  const result = await db.query<{ in_progress: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM scrape_reports WHERE status IN ('queued', 'running')) AS in_progress`
  );
  return result.rows[0].in_progress;
}

// Get the most recent scrape report
export async function getLatestScrapeReport(db: DB): Promise<ScrapeReport | undefined> {
  const result = await db.query<ScrapeReport>(
    'SELECT * FROM scrape_reports ORDER BY started_at DESC LIMIT 1'
  );
  return result.rows[0];
}
