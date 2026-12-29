import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useContext, type ReactNode } from 'react';
import { getSystemInfo, getMigrations, getSystemHealth, type SystemInfo, type SystemHealth } from '../api/system.js';
import { AuthContext } from '../contexts/AuthContext.js';
import { deferred } from '../test/deferred.js';
import type { PermissionName } from '../types/role.js';
import { useSystemData } from './useSystemData.js';

vi.mock('../api/system.js');

const info = { app: { version: '1.0.0' } } as SystemInfo;
const health = { status: 'healthy' } as SystemHealth;

function renderSystemData(initial: PermissionName[]) {
  let permissions = initial;
  function Wrapper({ children }: { children: ReactNode }) {
    const auth = useContext(AuthContext);
    // A new function on each render, as AuthProvider does.
    const hasPermission = (permission: PermissionName) => permissions.includes(permission);
    return <AuthContext.Provider value={{ ...auth, hasPermission }}>{children}</AuthContext.Provider>;
  }
  const { result, rerender } = renderHook(() => useSystemData(), { wrapper: Wrapper });
  return {
    result,
    rerenderWith: (next: PermissionName[]) => {
      permissions = next;
      rerender();
    },
  };
}

describe('useSystemData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getSystemInfo).mockResolvedValue(info);
    vi.mocked(getSystemHealth).mockResolvedValue(health);
    vi.mocked(getMigrations).mockResolvedValue({ total: 0, applied: [], pending: [] });
  });

  it('loads only what the user may see, once, even when the provider re-renders', async () => {
    const { result, rerenderWith } = renderSystemData(['system:info']);
    expect(result.current).toMatchObject({ isLoading: true, systemInfo: null });
    await act(async () => {});

    rerenderWith(['system:info']);
    await act(async () => {});

    expect(result.current).toMatchObject({ isLoading: false, systemInfo: info, health: null, migrations: null, error: null });
    expect(getSystemInfo).toHaveBeenCalledTimes(1);
    expect(getSystemHealth).not.toHaveBeenCalled();
    expect(getMigrations).not.toHaveBeenCalled();
  });

  it('loads again when the permissions change, clearing the previous error', async () => {
    vi.mocked(getSystemInfo).mockRejectedValueOnce(new Error('Database down'));
    const { result, rerenderWith } = renderSystemData(['system:info']);
    await act(async () => {});
    expect(result.current).toMatchObject({ isLoading: false, error: 'Database down' });

    const answer = deferred<SystemHealth>();
    vi.mocked(getSystemHealth).mockReturnValue(answer.promise);
    rerenderWith(['system:info', 'system:health']);
    expect(result.current).toMatchObject({ isLoading: true, error: null });

    await act(async () => answer.resolve(health));
    expect(result.current).toMatchObject({ isLoading: false, systemInfo: info, health, error: null });
    expect(getSystemInfo).toHaveBeenCalledTimes(2);
  });

  it('keeps the data on screen and reports the loading during a reload', async () => {
    const { result } = renderSystemData(['system:info']);
    await act(async () => {});

    const answer = deferred<SystemInfo>();
    vi.mocked(getSystemInfo).mockReturnValue(answer.promise);
    let reload!: Promise<void>;
    act(() => {
      reload = result.current.reload();
    });
    expect(result.current).toMatchObject({ isLoading: true, systemInfo: info });

    await act(async () => {
      answer.reject(new Error('Timeout'));
      await reload;
    });
    expect(result.current).toMatchObject({ isLoading: false, systemInfo: info, error: 'Timeout' });
  });
});
