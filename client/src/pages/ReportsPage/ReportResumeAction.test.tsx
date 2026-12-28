import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from '../../contexts/AuthContext.js';
import type { PermissionName } from '../../types/role.js';
import { ReportResumeAction } from './ReportResumeAction.js';

function authWith(permissions: PermissionName[], isAuthenticated = true) {
  return {
    isAuthenticated,
    isSessionLoading: false,
    user: isAuthenticated
      ? { id: 1, username: 'op', role_id: 2, role_name: 'operator', is_system_role: true, permissions }
      : null,
    isAdmin: false,
    hasPermission: (p: PermissionName) => permissions.includes(p),
    login: vi.fn(),
    logout: vi.fn(),
  };
}

function renderAction(
  props: Partial<React.ComponentProps<typeof ReportResumeAction>> = {},
  permissions: PermissionName[] = ['scraper:trigger'],
  isAuthenticated = true
) {
  const onResume = vi.fn();
  render(
    <MemoryRouter>
      <AuthContext.Provider value={authWith(permissions, isAuthenticated)}>
        <ReportResumeAction
          reportId={20}
          reportStatus="partial_success"
          resumedByReportId={null}
          resumableCount={4}
          isResuming={false}
          resumeError={null}
          onResume={onResume}
          {...props}
        />
      </AuthContext.Provider>
    </MemoryRouter>
  );
  return { onResume };
}

describe('ReportResumeAction', () => {
  it('offers « Reprendre (N dates) » on a partial_success report with resumable attempts', () => {
    renderAction();

    expect(screen.getByRole('button', { name: 'Reprendre (4 dates)' })).toBeInTheDocument();
  });

  it('uses the singular for a single resumable date', () => {
    renderAction({ resumableCount: 1 });

    expect(screen.getByRole('button', { name: 'Reprendre (1 date)' })).toBeInTheDocument();
  });

  it.each(['success', 'failed', 'rate_limited'] as const)('is offered whatever the final status (%s)', (reportStatus) => {
    renderAction({ reportStatus });

    expect(screen.getByRole('button', { name: 'Reprendre (4 dates)' })).toBeInTheDocument();
  });

  it('resumes the report on click', () => {
    const { onResume } = renderAction();

    fireEvent.click(screen.getByRole('button', { name: 'Reprendre (4 dates)' }));

    expect(onResume).toHaveBeenCalledWith(20);
  });

  it('is hidden when resumable_count is 0', () => {
    renderAction({ resumableCount: 0 });

    expect(screen.queryByRole('button', { name: /Reprendre/ })).not.toBeInTheDocument();
  });

  it('is hidden without the scraper:trigger permission', () => {
    renderAction({}, ['reports:view' as PermissionName]);

    expect(screen.queryByRole('button', { name: /Reprendre/ })).not.toBeInTheDocument();
  });

  it('is hidden for an anonymous visitor', () => {
    renderAction({}, ['scraper:trigger'], false);

    expect(screen.queryByRole('button', { name: /Reprendre/ })).not.toBeInTheDocument();
  });

  it.each(['queued', 'running'] as const)('is hidden while the report is still %s', (reportStatus) => {
    renderAction({ reportStatus });

    expect(screen.queryByRole('button', { name: /Reprendre/ })).not.toBeInTheDocument();
  });

  it('is disabled while the resume is being queued', () => {
    renderAction({ isResuming: true });

    expect(screen.getByRole('button', { name: /Reprise en cours/ })).toBeDisabled();
  });

  it('shows why a resume failed', () => {
    renderAction({ resumeError: new Error('Network error') });

    expect(screen.getByRole('alert')).toHaveTextContent('Network error');
  });

  it('links to the child report instead of offering a second resume', () => {
    renderAction({ resumedByReportId: 21 });

    expect(screen.getByRole('link', { name: 'Repris par le rapport #21 →' })).toHaveAttribute(
      'href',
      '/admin?tab=rapports&reportId=21'
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows the child link without scraper:trigger and with nothing left to resume', () => {
    renderAction({ resumedByReportId: 21, resumableCount: 0 }, ['reports:view' as PermissionName]);

    expect(screen.getByRole('link', { name: 'Repris par le rapport #21 →' })).toBeInTheDocument();
  });

  it.each([
    ['the child link', { resumedByReportId: 21 }],
    ['nothing left to resume', { resumableCount: 0 }],
    ['a run in progress', { reportStatus: 'running' as const }],
  ])('still shows why a resume failed next to %s', (_label, props) => {
    renderAction({ ...props, resumeError: new Error('Network error') });

    expect(screen.getByRole('alert')).toHaveTextContent('Network error');
  });
});
