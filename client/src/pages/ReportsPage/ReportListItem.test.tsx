import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ScrapeReport } from '../../types/index.js';
import { ReportListItem } from './ReportListItem.js';

function renderItem(props: Partial<ScrapeReport> = {}) {
  const report: ScrapeReport = {
    id: 21,
    started_at: '2026-03-10T03:00:00Z',
    status: 'success',
    trigger_type: 'manual',
    parent_report_id: null,
    resumed_by_report_id: null,
    ...props,
  };
  render(
    <MemoryRouter>
      <ReportListItem report={report} />
    </MemoryRouter>
  );
}

describe('ReportListItem', () => {
  it('tags a resume report with its parent', () => {
    renderItem({ parent_report_id: 20 });

    expect(screen.getByText('reprise de #20')).toBeInTheDocument();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/admin?tab=rapports&reportId=21');
  });

  it('shows a report whose job waits in the queue as « En attente »', () => {
    renderItem({ status: 'queued' });

    expect(screen.getByText('En attente')).toBeInTheDocument();
  });

  it('does not tag a report that resumes nothing', () => {
    renderItem({ resumed_by_report_id: 22 });

    expect(screen.queryByText(/reprise de/)).not.toBeInTheDocument();
  });
});
