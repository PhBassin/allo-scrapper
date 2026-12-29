import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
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
