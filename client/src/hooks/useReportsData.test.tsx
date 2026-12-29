import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import * as client from '../api/client.js';
import { useReportsData } from './useReportsData.js';

vi.mock('../api/client.js');

const renderReportsData = (initialRoute: string) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialRoute]}>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  return renderHook(() => ({ data: useReportsData(), search: useLocation().search }), { wrapper });
};

describe('useReportsData - setPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(client.getScrapeReports).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 10,
      totalPages: 0,
    });
  });

  it.each([
    { case: 'adds the page when there is none', from: '?tab=rapports&foo=bar' },
    { case: 'replaces the current page', from: '?tab=rapports&page=2&foo=bar' },
  ])('$case and keeps the other URL parameters', async ({ from }) => {
    const { result } = renderReportsData(`/admin${from}`);

    await act(async () => result.current.data.setPage(3));

    expect(result.current.data.page).toBe(3);
    const params = new URLSearchParams(result.current.search);
    expect(params.getAll('page')).toEqual(['3']);
    expect(params.get('tab')).toBe('rapports');
    expect(params.get('foo')).toBe('bar');
  });
});

describe('useReportsData - resume', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reports the resume as pending until the server answers, then opens the child report', async () => {
    let answer!: (value: Awaited<ReturnType<typeof client.resumeScrape>>) => void;
    vi.mocked(client.resumeScrape).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { result } = renderReportsData('/admin?reportId=20');
    expect(result.current.data.isResuming).toBe(false);

    await act(async () => result.current.data.resume(20));
    expect(result.current.data.isResuming).toBe(true);

    await act(async () => answer({ reportId: 21, parentReportId: 20, pendingAttempts: 4, message: 'queued' }));

    expect(result.current.data.isResuming).toBe(false);
    expect(result.current.data.resumeError).toBeNull();
    expect(result.current.data.reportId).toBe('21');
  });

  it('exposes the error of a failed resume', async () => {
    vi.mocked(client.resumeScrape).mockRejectedValue(new Error('Network error'));
    const { result } = renderReportsData('/admin?reportId=20');

    await act(async () => result.current.data.resume(20));

    await waitFor(() => expect(result.current.data.resumeError).toEqual(new Error('Network error')));
    expect(result.current.data.isResuming).toBe(false);
    expect(result.current.data.reportId).toBe('20');
  });
});
