import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useContext } from 'react';
import { getPublicSettings, type AppSettingsPublic } from '../api/settings';
import { deferred } from '../test/deferred';
import { SettingsContext } from './SettingsContext';
import { SettingsProvider } from './SettingsProvider';

vi.mock('../api/settings');

const settings = (site_name: string) => ({ site_name }) as AppSettingsPublic;
const renderSettings = () => renderHook(() => useContext(SettingsContext), { wrapper: SettingsProvider });

describe('SettingsProvider - public settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads them once on mount and reports the loading', async () => {
    const answer = deferred<AppSettingsPublic>();
    vi.mocked(getPublicSettings).mockReturnValue(answer.promise);
    const { result } = renderSettings();

    expect(result.current).toMatchObject({ publicSettings: null, isLoading: true, isLoadingPublic: true, error: null });

    await act(async () => answer.resolve(settings('Mon site')));

    expect(result.current).toMatchObject({
      publicSettings: { site_name: 'Mon site' },
      isLoading: false,
      isLoadingPublic: false,
      error: null,
    });
    expect(getPublicSettings).toHaveBeenCalledTimes(1);
  });

  it('ends the loading with an error when they cannot be loaded, then recovers on refresh', async () => {
    vi.mocked(getPublicSettings).mockRejectedValueOnce(new Error('Network down'));
    const { result } = renderSettings();
    await act(async () => {});
    expect(result.current).toMatchObject({ isLoading: false, isLoadingPublic: false, error: 'Network down' });

    const answer = deferred<AppSettingsPublic>();
    vi.mocked(getPublicSettings).mockReturnValue(answer.promise);
    let refresh!: Promise<void>;
    act(() => {
      refresh = result.current.refreshPublicSettings();
    });
    // The splash screen depends on isLoadingPublic: a refresh must not bring it back.
    expect(result.current).toMatchObject({ isLoading: true, isLoadingPublic: false, error: null });

    await act(async () => {
      answer.resolve(settings('Mon site'));
      await refresh;
    });
    expect(result.current).toMatchObject({ publicSettings: { site_name: 'Mon site' }, isLoading: false, error: null });
  });
});
