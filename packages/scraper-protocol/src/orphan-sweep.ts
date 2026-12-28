import { deriveFromAttempts, type AttemptStatus, type ReportStatus } from './report-status.js';

/** What the sweep needs of a database client: each package passes its own. */
export interface SqlClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

export interface TransactionalSqlClient extends SqlClient {
  transaction<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T>;
}

export interface SweepResult {
  /** Reports of a run whose scraper died, now closed. */
  interrupted: number[];
  /** Reports whose job no scraper took, now `failed`. */
  lost: number[];
  /** Reports that could not be closed; the others were. */
  failures: Array<{ reportId: number; error: unknown }>;
}

/** `error_type` of an attempt, or of a report's `System` error, cut by the death of its run. */
export const INTERRUPTED_ERROR_TYPE = 'interrupted';
/** `error_type` of the `System` error of a report whose job was lost. */
export const LOST_ERROR_TYPE = 'lost';

/**
 * The reports to sweep. A run refreshes `heartbeat_at` every 30 s; without one
 * (written before migration 029, or by an older scraper), its age counts from
 * `started_at`. Ages are measured by PostgreSQL's clock only.
 */
const STALE_REPORT_SQL = `(
  (status = 'running' AND COALESCE(heartbeat_at, started_at) < NOW() - INTERVAL '5 minutes')
  OR (status = 'queued' AND started_at < NOW() - INTERVAL '1 hour')
)`;

/** SQL condition: this entry of a report's `errors` was written by the sweep. */
export function sweepErrorSql(entry: string): string {
  return `COALESCE(${entry}->>'error_type' IN ('${INTERRUPTED_ERROR_TYPE}', '${LOST_ERROR_TYPE}'), FALSE)`;
}

/**
 * SQL condition: the report of this table alias was closed by the sweep, not by
 * its own run, whose last write replaces the errors. It reads what only the
 * sweep writes, never a message. NULL (hence not true) when the report has no
 * errors: negate it with `IS NOT TRUE`.
 */
export function sweptReportSql(report: string): string {
  return `(${report}.errors @> '[{"error_type": "${INTERRUPTED_ERROR_TYPE}"}]'::jsonb
    OR ${report}.errors @> '[{"error_type": "${LOST_ERROR_TYPE}"}]'::jsonb)`;
}

/**
 * SQL condition: the report of this table alias was closed by the sweep without
 * any attempt (a lost job, or a run that died at once). As a Resume, it took
 * over none of its parent's pairs, so it does not count as its child. NULL when
 * the report has no errors: negate it with `IS NOT TRUE`.
 */
export function resumedNothingSql(report: string): string {
  return `(${report}.status = 'failed' AND ${sweptReportSql(report)}
    AND NOT EXISTS (SELECT 1 FROM scrape_attempts WHERE report_id = ${report}.id))`;
}

/**
 * Ends the attempts a dead run left `pending`: on a finished report, `pending`
 * could never be resumed.
 */
export async function interruptPendingAttempts(tx: SqlClient, reportId: number): Promise<void> {
  await tx.query(
    `UPDATE scrape_attempts
     SET status = 'failed', error_type = '${INTERRUPTED_ERROR_TYPE}',
         error_message = 'The run stopped before the end of this date'
     WHERE report_id = $1 AND status = 'pending'`,
    [reportId]
  );
}

/**
 * Closes the reports nothing will ever finish: those of a run whose scraper
 * died (`running` without a sign of life for 5 minutes) and those of a job no
 * scraper took (`queued` for 1 hour). Fresh reports, such as another
 * container's live run, are left alone.
 *
 * Any container may call it at any time. Each report is closed in its own
 * transaction, under a lock where its staleness is checked again. A concurrent
 * sweep waits for that lock, so that its caller then reads the closed report.
 * With nothing stale, it costs one query.
 */
export async function sweepOrphanReports(db: TransactionalSqlClient): Promise<SweepResult> {
  const result: SweepResult = { interrupted: [], lost: [], failures: [] };

  const stale = await db.query(`SELECT id FROM scrape_reports WHERE ${STALE_REPORT_SQL} ORDER BY id`);
  for (const { id: reportId } of stale.rows as Array<{ id: number }>) {
    try {
      const outcome = await db.transaction((tx) => closeStaleReport(tx, reportId));
      if (outcome) result[outcome].push(reportId);
    } catch (error) {
      result.failures.push({ reportId, error });
    }
  }

  return result;
}

/** What the sweep needs of a logger: each package passes its own. */
export interface SweepLogger {
  warn(message: string, context: object): unknown;
  error(message: string, context: object): unknown;
}

/**
 * Sweeps before something that must go on whatever happens: a read, a resume
 * decision, a scraper's startup. Logs the outcome and never throws.
 */
export async function trySweepOrphanReports(db: TransactionalSqlClient, logger: SweepLogger): Promise<void> {
  try {
    const { interrupted, lost, failures } = await sweepOrphanReports(db);
    if (interrupted.length > 0 || lost.length > 0) {
      logger.warn('Closed orphan scrape reports', { interrupted, lost });
    }
    for (const failure of failures) {
      logger.error('Failed to close an orphan scrape report', failure);
    }
  } catch (error) {
    logger.error('Failed to sweep the orphan scrape reports', { error });
  }
}

/** Returns what the report was, or null if it is no longer stale. */
async function closeStaleReport(tx: SqlClient, reportId: number): Promise<'interrupted' | 'lost' | null> {
  const locked = await tx.query(
    `SELECT status FROM scrape_reports WHERE id = $1 AND ${STALE_REPORT_SQL} FOR UPDATE`,
    [reportId]
  );
  const report = locked.rows[0] as { status: ReportStatus } | undefined;
  if (!report) return null;

  await interruptPendingAttempts(tx, reportId);
  const attempts = (await tx.query('SELECT status FROM scrape_attempts WHERE report_id = $1', [reportId]))
    .rows as Array<{ status: AttemptStatus }>;

  // A queued report with attempts did run: its scraper could not say so.
  if (report.status === 'queued' && attempts.length === 0) {
    await closeReport(tx, reportId, 'failed', 'NOW()', {
      error_type: LOST_ERROR_TYPE,
      error: 'Job lost: no scraper took it within 1 hour',
    });
    return 'lost';
  }

  // It ended at its last sign of life, not when the sweep found it.
  const lastSignOfLife = `COALESCE(
    heartbeat_at, (SELECT MAX(attempted_at) FROM scrape_attempts WHERE report_id = $1), started_at)`;
  await closeReport(tx, reportId, deriveFromAttempts(attempts), lastSignOfLife, {
    error_type: INTERRUPTED_ERROR_TYPE,
    error: 'Run interrupted: its scraper stopped before the end',
  });
  return 'interrupted';
}

async function closeReport(
  tx: SqlClient,
  reportId: number,
  status: ReportStatus,
  completedAtSql: string,
  error: { error_type: string; error: string }
): Promise<void> {
  await tx.query(
    `UPDATE scrape_reports
     SET status = $2,
         completed_at = ${completedAtSql},
         errors = (CASE WHEN jsonb_typeof(errors) = 'array' THEN errors ELSE '[]'::jsonb END) || $3::jsonb
     WHERE id = $1`,
    [reportId, status, JSON.stringify([{ theater_name: 'System', theater_id: 'system', ...error }])]
  );
}
