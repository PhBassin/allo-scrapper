import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { getRateLimits, type RateLimitConfigResponse } from '../api/rate-limits.js';
import { deferred } from '../test/deferred.js';
import { useRateLimits } from './useRateLimits.js';

vi.mock('../api/rate-limits.js');

const response = (generalMax: number) => ({ config: { generalMax } }) as RateLimitConfigResponse;

describe('useRateLimits - loading', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads the configuration once on mount and fills the form', async () => {
    const answer = deferred<RateLimitConfigResponse>();
    vi.mocked(getRateLimits).mockReturnValue(answer.promise);
    const { result } = renderHook(() => useRateLimits());
    expect(result.current).toMatchObject({ isLoading: true, config: null });

    await act(async () => answer.resolve(response(100)));

    expect(result.current).toMatchObject({ isLoading: false, config: response(100), formData: { generalMax: 100 } });
    expect(getRateLimits).toHaveBeenCalledTimes(1);
  });

  it('ends the loading with an error when the configuration cannot be loaded', async () => {
    vi.mocked(getRateLimits).mockRejectedValue(new Error('Forbidden'));
    const { result } = renderHook(() => useRateLimits());
    await act(async () => {});

    expect(result.current).toMatchObject({ isLoading: false, config: null, errorMessage: 'Forbidden' });
  });

  it('reports the loading again during a reload', async () => {
    vi.mocked(getRateLimits).mockResolvedValue(response(100));
    const { result } = renderHook(() => useRateLimits());
    await act(async () => {});

    const answer = deferred<RateLimitConfigResponse>();
    vi.mocked(getRateLimits).mockReturnValue(answer.promise);
    let reload!: Promise<void>;
    act(() => {
      reload = result.current.reload();
    });
    expect(result.current.isLoading).toBe(true);

    await act(async () => {
      answer.resolve(response(200));
      await reload;
    });
    expect(result.current).toMatchObject({ isLoading: false, formData: { generalMax: 200 } });
  });
});
