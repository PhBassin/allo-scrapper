import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { useContext, type ReactNode } from 'react';
import SchedulesPage from './SchedulesPage';
import { getSchedules, deleteSchedule } from '../../api/client';
import { AuthContext } from '../../contexts/AuthContext';
import { deferred } from '../../test/deferred';
import type { ScrapeSchedule } from '../../types';

vi.mock('../../api/client');

const schedule = { id: 1, name: 'Friday scrape', cron_expression: '30 6 * * 5', enabled: true } as ScrapeSchedule;

function AllPermissions({ children }: { children: ReactNode }) {
  const auth = useContext(AuthContext);
  return <AuthContext.Provider value={{ ...auth, hasPermission: () => true }}>{children}</AuthContext.Provider>;
}
const renderPage = () => render(<SchedulesPage />, { wrapper: AllPermissions });

describe('SchedulesPage - loading', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getSchedules).mockResolvedValue([schedule]);
  });

  it('shows the loading, then the schedules, with a single request', async () => {
    renderPage();
    expect(screen.getByText('Loading schedules...')).toBeInTheDocument();

    expect(await screen.findByText('Friday scrape')).toBeInTheDocument();
    expect(screen.queryByText('Loading schedules...')).not.toBeInTheDocument();
    expect(getSchedules).toHaveBeenCalledTimes(1);
  });

  it('says when there is no schedule', async () => {
    vi.mocked(getSchedules).mockResolvedValue([]);
    renderPage();

    expect(await screen.findByText('No schedules configured yet.')).toBeInTheDocument();
  });

  it('shows the error, then the loading and the schedules on retry', async () => {
    vi.mocked(getSchedules).mockRejectedValueOnce(new Error('Network down'));
    renderPage();
    expect(await screen.findByText('Network down')).toBeInTheDocument();

    const answer = deferred<ScrapeSchedule[]>();
    vi.mocked(getSchedules).mockReturnValue(answer.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByText('Loading schedules...')).toBeInTheDocument();

    await act(async () => answer.resolve([schedule]));
    expect(screen.getByText('Friday scrape')).toBeInTheDocument();
    expect(screen.queryByText('Network down')).not.toBeInTheDocument();
  });

  it('loads the schedules again after a deletion', async () => {
    renderPage();
    fireEvent.click(await screen.findByTitle('Delete'));
    vi.mocked(getSchedules).mockResolvedValue([]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText('No schedules configured yet.')).toBeInTheDocument();
    expect(deleteSchedule).toHaveBeenCalledWith(1);
    expect(getSchedules).toHaveBeenCalledTimes(2);
  });
});
