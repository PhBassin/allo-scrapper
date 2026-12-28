import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ScrapeReport } from '../../types/index.js';
import { ReportErrorsSection } from './ReportExtras.js';

function renderErrors(errors: ScrapeReport['errors']) {
  render(
    <ReportErrorsSection
      report={{ id: 21, started_at: '2026-03-10T03:00:00Z', status: 'failed', trigger_type: 'manual', errors }}
    />
  );
}

describe('ReportErrorsSection', () => {
  it.each([
    ['lost', 'Tâche perdue'],
    ['interrupted', 'Interrompue'],
  ] as const)('labels the %s error of a report', (error_type, label) => {
    renderErrors([{ theater_name: 'System', error: 'Details', error_type }]);

    expect(screen.getByText(`System · ${label}`)).toBeInTheDocument();
    expect(screen.getByText('Details')).toBeInTheDocument();
  });

  it('shows an error without a type as before', () => {
    renderErrors([{ theater_name: 'System', error: 'Redis down' }]);

    expect(screen.getByText('System')).toBeInTheDocument();
    expect(screen.getByText('Redis down')).toBeInTheDocument();
  });

  it('renders nothing without errors', () => {
    renderErrors([]);

    expect(screen.queryByText(/Erreurs/)).not.toBeInTheDocument();
  });
});
