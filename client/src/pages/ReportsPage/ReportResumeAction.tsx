import { useContext } from 'react';
import { Link } from 'react-router-dom';
import { AuthContext } from '../../contexts/AuthContext.js';
import type { ScrapeReport } from '../../types/index.js';
import { reportPath } from '../../utils/reports.js';

interface Props {
  reportId: number;
  reportStatus: ScrapeReport['status'];
  /** The report that already resumed this one, if any. */
  resumedByReportId: number | null;
  /** Attempts a Resume would re-scrape (`resumable_count` of the report details). */
  resumableCount: number;
  isResuming: boolean;
  resumeError: Error | null;
  onResume: (id: number) => void;
}

function resumeLabel(count: number): string {
  return `Reprendre (${count} ${count === 1 ? 'date' : 'dates'})`;
}

/**
 * Report-level Resume action. Offered whenever the report has resumable
 * attempts and the user may trigger scrapes, whatever the report's final
 * status — but not while the run is still queued or in progress. A report is resumed at
 * most once: when it already was, everyone who sees it gets a link to the child
 * report instead.
 */
export function ReportResumeAction({
  reportId,
  reportStatus,
  resumedByReportId,
  resumableCount,
  isResuming,
  resumeError,
  onResume,
}: Props) {
  const { isAuthenticated, hasPermission } = useContext(AuthContext);

  const canResume =
    isAuthenticated &&
    hasPermission('scraper:trigger') &&
    resumableCount > 0 &&
    reportStatus !== 'queued' &&
    reportStatus !== 'running';

  let action = null;
  if (resumedByReportId) {
    action = (
      <Link to={reportPath(resumedByReportId)} className="text-primary font-semibold hover:underline">
        {`Repris par le rapport #${resumedByReportId} →`}
      </Link>
    );
  } else if (canResume) {
    action = (
      <button
        type="button"
        onClick={() => onResume(reportId)}
        disabled={isResuming}
        className="px-4 py-2 bg-primary hover:bg-yellow-500 text-black rounded-lg disabled:opacity-50 disabled:cursor-not-allowed font-semibold"
      >
        {isResuming ? 'Reprise en cours...' : resumeLabel(resumableCount)}
      </button>
    );
  }

  // A failed resume refreshes the report, which can take the button away: the
  // error stays, whatever is left to offer.
  if (!action && !resumeError) return null;

  return (
    <div className="flex flex-col items-start md:items-end gap-2">
      {action}
      {resumeError && (
        <p role="alert" className="text-sm text-red-600">
          Erreur lors de la reprise : {resumeError.message || 'Erreur inconnue'}
        </p>
      )}
    </div>
  );
}
