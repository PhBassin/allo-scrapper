import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { useContext } from 'react';
import apiClient, { ApiError } from '../api/core';
import { AuthContext, type User } from './AuthContext';
import { AuthProvider } from './AuthProvider';

const adminUser: User = {
  id: 1,
  username: 'admin',
  role_id: 1,
  role_name: 'admin',
  is_system_role: true,
  permissions: ['users:list', 'users:create', 'scraper:trigger'],
};

const operatorUser: User = {
  id: 2,
  username: 'operator',
  role_id: 2,
  role_name: 'operator',
  is_system_role: true,
  permissions: ['scraper:trigger', 'theaters:create'],
};

// Helper component to expose context values
function ContextConsumer() {
  const ctx = useContext(AuthContext);
  return (
    <div>
      <span data-testid="isAuthenticated">{String(ctx.isAuthenticated)}</span>
      <span data-testid="isSessionLoading">{String(ctx.isSessionLoading)}</span>
      <span data-testid="isAdmin">{String(ctx.isAdmin)}</span>
      <span data-testid="username">{ctx.user?.username ?? ''}</span>
      <span data-testid="role_name">{ctx.user?.role_name ?? ''}</span>
      <span data-testid="perm-scraper">{String(ctx.hasPermission('scraper:trigger'))}</span>
      <span data-testid="perm-users-delete">{String(ctx.hasPermission('users:delete'))}</span>
    </div>
  );
}

describe('AuthContext', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('Initial state', () => {
    it('should be unauthenticated by default', () => {
      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('isAuthenticated').textContent).toBe('false');
      expect(screen.getByTestId('isAdmin').textContent).toBe('false');
    });

    it('should be authenticated when user is in localStorage', async () => {
      localStorage.setItem('user', JSON.stringify(operatorUser));

      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('isAuthenticated').textContent).toBe('true');
      });
      expect(screen.getByTestId('username').textContent).toBe('operator');
    });
  });

  describe('Session check (isSessionLoading)', () => {
    function deferredFetch() {
      let resolve!: (res: Response) => void;
      let reject!: (err: Error) => void;
      const pending = new Promise<Response>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) => {
          if (url === '/api/auth/me') return pending;
          if (url === '/api/auth/refresh') return Promise.resolve(new Response(null, { status: 401 }));
          return Promise.reject(new Error(`unexpected fetch: ${url}`));
        })
      );
      return { resolve, reject };
    }

    function expectUserKept() {
      expect(screen.getByTestId('isSessionLoading').textContent).toBe('false');
      expect(screen.getByTestId('isAuthenticated').textContent).toBe('true');
      expect(screen.getByTestId('username').textContent).toBe('admin');
      expect(JSON.parse(localStorage.getItem('user')!)).toEqual(adminUser);
    }

    it('should report a pending session check while /auth/me is in flight for a stored user', async () => {
      localStorage.setItem('user', JSON.stringify(adminUser));
      const me = deferredFetch();

      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('isSessionLoading').textContent).toBe('true');
      expect(screen.getByTestId('isAuthenticated').textContent).toBe('false');
      expect(fetch).toHaveBeenCalledWith('/api/auth/me', expect.objectContaining({ method: 'GET' }));

      await act(async () => {
        me.resolve(new Response(null, { status: 200 }));
      });

      expect(screen.getByTestId('isSessionLoading').textContent).toBe('false');
      expect(screen.getByTestId('isAuthenticated').textContent).toBe('true');
    });

    it('should end the session check unauthenticated when /auth/me answers 401 and the refresh fails', async () => {
      localStorage.setItem('user', JSON.stringify(adminUser));
      const me = deferredFetch();

      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('isSessionLoading').textContent).toBe('true');

      await act(async () => {
        me.resolve(new Response(null, { status: 401 }));
      });

      expect(screen.getByTestId('isSessionLoading').textContent).toBe('false');
      expect(screen.getByTestId('isAuthenticated').textContent).toBe('false');
      expect(localStorage.getItem('user')).toBeNull();
    });

    it('should keep the user when /auth/me fails on the network', async () => {
      localStorage.setItem('user', JSON.stringify(adminUser));
      const me = deferredFetch();

      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('isSessionLoading').textContent).toBe('true');

      await act(async () => {
        me.reject(new TypeError('Failed to fetch'));
      });

      expectUserKept();
    });

    it.each([429, 500, 503])('should keep the user when /auth/me answers %i', async (status) => {
      localStorage.setItem('user', JSON.stringify(adminUser));
      const me = deferredFetch();

      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('isSessionLoading').textContent).toBe('true');

      await act(async () => {
        me.resolve(new Response(null, { status }));
      });

      expectUserKept();
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it.each([200, 503])('should keep the user when the stored one is corrupt once /auth/me answers %i', async (status) => {
      localStorage.setItem('user', JSON.stringify(adminUser));
      const me = deferredFetch();

      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );
      localStorage.setItem('user', '{not json');

      await act(async () => {
        me.resolve(new Response(null, { status }));
      });

      expect(screen.getByTestId('isSessionLoading').textContent).toBe('false');
      expect(screen.getByTestId('isAuthenticated').textContent).toBe('true');
      expect(screen.getByTestId('username').textContent).toBe('admin');
    });

    describe('expired access token', () => {
      const json = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      const unauthorizedListener = vi.fn();

      /** Answers /auth/me with each response in turn, and /auth/refresh with `refresh`. */
      function stubApi({ me, refresh }: { me: Response[]; refresh: () => Response }) {
        const urls: string[] = [];
        vi.stubGlobal(
          'fetch',
          vi.fn(async (url: string) => {
            urls.push(url);
            if (url === '/api/auth/refresh') return refresh();
            const next = url === '/api/auth/me' ? me.shift() : undefined;
            if (!next) throw new Error(`unexpected fetch: ${url}`);
            return next;
          })
        );
        return urls;
      }

      async function renderReload() {
        await act(async () => {
          render(
            <AuthProvider>
              <ContextConsumer />
            </AuthProvider>
          );
        });
        await waitFor(() => {
          expect(screen.getByTestId('isSessionLoading').textContent).toBe('false');
        });
      }

      beforeEach(() => {
        localStorage.setItem('user', JSON.stringify(operatorUser));
        unauthorizedListener.mockClear();
        window.addEventListener('auth:unauthorized', unauthorizedListener);
      });

      afterEach(() => {
        window.removeEventListener('auth:unauthorized', unauthorizedListener);
      });

      it('should refresh silently and take the user from the refresh response, not from /auth/me', async () => {
        const refreshedUser: User = { ...operatorUser, role_id: 3, role_name: 'supervisor', permissions: ['users:delete'] };
        const urls = stubApi({
          me: [
            json(401, { success: false }),
            json(200, { success: true, data: { user: { id: 2, username: 'name-from-me' } } }),
          ],
          refresh: () => json(200, { success: true, data: { user: refreshedUser } }),
        });

        await renderReload();

        expect(urls).toEqual(['/api/auth/me', '/api/auth/refresh', '/api/auth/me']);
        expect(screen.getByTestId('isAuthenticated').textContent).toBe('true');
        expect(screen.getByTestId('username').textContent).toBe('operator');
        expect(screen.getByTestId('role_name').textContent).toBe('supervisor');
        expect(screen.getByTestId('perm-users-delete').textContent).toBe('true');
        expect(screen.getByTestId('perm-scraper').textContent).toBe('false');
        expect(JSON.parse(localStorage.getItem('user')!)).toEqual(refreshedUser);
        expect(unauthorizedListener).not.toHaveBeenCalled();
      });

      it('should show the refreshed user when /auth/me then fails without a 401', async () => {
        const refreshedUser: User = { ...operatorUser, role_id: 3, role_name: 'supervisor', permissions: ['users:delete'] };
        const urls = stubApi({
          me: [json(401, { success: false }), json(503, { success: false })],
          refresh: () => json(200, { success: true, data: { user: refreshedUser } }),
        });

        await renderReload();

        expect(urls).toEqual(['/api/auth/me', '/api/auth/refresh', '/api/auth/me']);
        expect(screen.getByTestId('isAuthenticated').textContent).toBe('true');
        expect(screen.getByTestId('role_name').textContent).toBe('supervisor');
        expect(screen.getByTestId('perm-scraper').textContent).toBe('false');
        expect(JSON.parse(localStorage.getItem('user')!)).toEqual(refreshedUser);
      });

      it('should clear the user without dispatching auth:unauthorized when the refresh is refused with a 401', async () => {
        const urls = stubApi({
          me: [json(401, { success: false })],
          refresh: () => json(401, { success: false }),
        });

        await renderReload();

        expect(urls).toEqual(['/api/auth/me', '/api/auth/refresh']);
        expect(screen.getByTestId('isAuthenticated').textContent).toBe('false');
        expect(screen.getByTestId('username').textContent).toBe('');
        expect(localStorage.getItem('user')).toBeNull();
        expect(unauthorizedListener).not.toHaveBeenCalled();
      });

      it.each<{ name: string; refresh: () => Response }>([
        {
          name: 'is rejected by the network',
          refresh: () => {
            throw new TypeError('Failed to fetch');
          },
        },
        { name: 'answers 429', refresh: () => json(429, { success: false }) },
        { name: 'answers 503', refresh: () => json(503, { success: false }) },
      ])('should keep the user when the refresh $name', async ({ refresh }) => {
        const urls = stubApi({ me: [json(401, { success: false })], refresh });

        await renderReload();

        expect(urls).toEqual(['/api/auth/me', '/api/auth/refresh']);
        expect(screen.getByTestId('isAuthenticated').textContent).toBe('true');
        expect(screen.getByTestId('username').textContent).toBe('operator');
        expect(JSON.parse(localStorage.getItem('user')!)).toEqual(operatorUser);
        expect(unauthorizedListener).not.toHaveBeenCalled();
      });
    });

    describe('timeout', () => {
      // Like a real fetch to an API that accepts the connection but never
      // answers: it only settles when its signal aborts.
      function hangingFetch() {
        const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          })
        );
        vi.stubGlobal('fetch', fetchMock);
        return fetchMock;
      }

      beforeEach(() => {
        vi.useFakeTimers();
        localStorage.setItem('user', JSON.stringify(adminUser));
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it('should end the session check and keep the user when /auth/me never answers', async () => {
        const fetchMock = hangingFetch();

        render(
          <AuthProvider>
            <ContextConsumer />
          </AuthProvider>
        );

        await act(async () => {
          await vi.advanceTimersByTimeAsync(9_999);
        });
        expect(screen.getByTestId('isSessionLoading').textContent).toBe('true');

        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expectUserKept();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/me');
      });

      /** /auth/me answers 401 after `meDelayMs`; the refresh waits for `answerRefresh`. */
      function pendingRefresh(meDelayMs = 0) {
        let answerRefresh!: (res: Response) => void;
        const refresh = new Promise<Response>((resolve) => {
          answerRefresh = resolve;
        });
        const fetchMock = vi.fn(async (url: string) => {
          if (url === '/api/auth/refresh') return refresh;
          await new Promise((resolve) => setTimeout(resolve, meDelayMs));
          return new Response(null, { status: 401 });
        });
        vi.stubGlobal('fetch', fetchMock);
        return { fetchMock, answerRefresh };
      }

      it('should end the session check and keep the user when the limit falls during the refresh', async () => {
        const { fetchMock, answerRefresh } = pendingRefresh(5_000);

        render(
          <AuthProvider>
            <ContextConsumer />
          </AuthProvider>
        );
        // The refresh starts at 5 s, so its own 10 s limit cannot end the check.
        await act(async () => {
          await vi.advanceTimersByTimeAsync(9_999);
        });
        expect(screen.getByTestId('isSessionLoading').textContent).toBe('true');

        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expectUserKept();

        // A late refusal no longer concerns the ended check.
        await act(async () => {
          answerRefresh(new Response(null, { status: 401 }));
        });
        expectUserKept();
        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/auth/me', '/api/auth/refresh']);
      });

      it('should not start a refresh when /auth/me answers 401 after an unmount', async () => {
        const { fetchMock } = pendingRefresh(1_000);

        const { unmount } = render(
          <AuthProvider>
            <ContextConsumer />
          </AuthProvider>
        );
        unmount();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1_000);
        });

        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/auth/me']);
      });

      // The abort alone already turns most late failures into a non-401: reject
      // with a 401 directly to check that the ended check is ignored as well.
      it('should keep the stored user when the check fails with a 401 after an unmount', async () => {
        let rejectMe!: (error: Error) => void;
        const get = vi.spyOn(apiClient, 'get').mockReturnValue(
          new Promise((_resolve, reject) => {
            rejectMe = reject;
          })
        );

        const { unmount } = render(
          <AuthProvider>
            <ContextConsumer />
          </AuthProvider>
        );
        unmount();
        await act(async () => {
          rejectMe(new ApiError('Unauthorized', 401));
        });
        get.mockRestore();

        expect(JSON.parse(localStorage.getItem('user')!)).toEqual(adminUser);
      });

      it('should change nothing when the refresh fails after an unmount', async () => {
        const { fetchMock, answerRefresh } = pendingRefresh();

        const { unmount } = render(
          <AuthProvider>
            <ContextConsumer />
          </AuthProvider>
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        unmount();
        await act(async () => {
          answerRefresh(new Response(null, { status: 401 }));
        });

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(JSON.parse(localStorage.getItem('user')!)).toEqual(adminUser);
        expect(vi.getTimerCount()).toBe(0);
      });

      it('should not abort /auth/me once it has answered', async () => {
        let answer!: (res: Response) => void;
        const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
          new Promise((resolve) => {
            answer = resolve;
          })
        );
        vi.stubGlobal('fetch', fetchMock);

        render(
          <AuthProvider>
            <ContextConsumer />
          </AuthProvider>
        );

        await act(async () => {
          answer(new Response(null, { status: 200 }));
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(20_000);
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/me');
        expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(false);
        expect(screen.getByTestId('isAuthenticated').textContent).toBe('true');
        expect(vi.getTimerCount()).toBe(0);
      });

      it('should clear its timer when unmounted during the session check', () => {
        hangingFetch();

        const { unmount } = render(
          <AuthProvider>
            <ContextConsumer />
          </AuthProvider>
        );
        unmount();

        expect(vi.getTimerCount()).toBe(0);
      });
    });

    it('should keep the user when the stored user became corrupt during the check', async () => {
      localStorage.setItem('user', JSON.stringify(adminUser));
      const me = deferredFetch();
      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      localStorage.setItem('user', '{corrupt');
      await act(async () => {
        me.resolve(new Response(null, { status: 200 }));
      });

      expect(screen.getByTestId('isSessionLoading').textContent).toBe('false');
      expect(screen.getByTestId('username').textContent).toBe('admin');
    });

    it('should not report a pending session check when no user is stored', () => {
      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('isSessionLoading').textContent).toBe('false');
      expect(screen.getByTestId('isAuthenticated').textContent).toBe('false');
      expect(fetch).not.toHaveBeenCalled();
    });

    it('should not report a pending session check even on the first render when no user is stored', () => {
      const seen: boolean[] = [];
      function RenderRecorder() {
        seen.push(useContext(AuthContext).isSessionLoading);
        return null;
      }

      render(
        <AuthProvider>
          <RenderRecorder />
        </AuthProvider>
      );

      expect(seen[0]).toBe(false);
      expect(seen).not.toContain(true);
    });
  });

  describe('User interface', () => {
    it('should expose role_id and role_name on the User type', async () => {
      localStorage.setItem('user', JSON.stringify(operatorUser));

      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('isAuthenticated').textContent).toBe('true');
      });
      expect(screen.getByTestId('username').textContent).toBe('operator');
      expect(screen.getByTestId('role_name').textContent).toBe('operator');
    });
  });

  describe('isAdmin', () => {
    it('should be true when role_name is admin AND is_system_role is true', () => {
      localStorage.setItem('user', JSON.stringify(adminUser));

      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('isAdmin').textContent).toBe('true');
    });

    it('should be false when role_name is not admin', () => {
      localStorage.setItem('user', JSON.stringify(operatorUser));

      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('isAdmin').textContent).toBe('false');
    });

    it('should be false when role_name is admin but is_system_role is false', () => {
      const fakeAdmin: User = {
        id: 99,
        username: 'fakeadmin',
        role_id: 99,
        role_name: 'admin',
        is_system_role: false,
        permissions: ['theaters:create'],
      };
      localStorage.setItem('user', JSON.stringify(fakeAdmin));

      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('isAdmin').textContent).toBe('false');
    });
  });

  describe('hasPermission', () => {
    it('should return true for admin regardless of permission string', () => {
      localStorage.setItem('user', JSON.stringify(adminUser));

      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      // scraper:trigger is in admin permissions list, but even users:delete is bypassed for admin
      expect(screen.getByTestId('perm-scraper').textContent).toBe('true');
      expect(screen.getByTestId('perm-users-delete').textContent).toBe('true');
    });

    it('should return true when permission is in user permissions list', () => {
      localStorage.setItem('user', JSON.stringify(operatorUser));

      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('perm-scraper').textContent).toBe('true');
    });

    it('should return false when permission is not in user permissions list', () => {
      localStorage.setItem('user', JSON.stringify(operatorUser));

      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('perm-users-delete').textContent).toBe('false');
    });

    it('should return false when user is not authenticated', () => {
      render(
        <AuthProvider>
          <ContextConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('perm-scraper').textContent).toBe('false');
    });
  });

  describe('login / logout', () => {
    function LoginLogout() {
      const ctx = useContext(AuthContext);
      return (
        <div>
          <span data-testid="auth">{String(ctx.isAuthenticated)}</span>
          <button onClick={() => ctx.login(adminUser)}>Login</button>
          <button onClick={() => ctx.logout()}>Logout</button>
        </div>
      );
    }

    it('should authenticate after login', async () => {
      render(
        <AuthProvider>
          <LoginLogout />
        </AuthProvider>
      );

      expect(screen.getByTestId('auth').textContent).toBe('false');

      await act(async () => {
        screen.getByRole('button', { name: 'Login' }).click();
      });

      expect(screen.getByTestId('auth').textContent).toBe('true');
      // The Session check only validates a user stored by an earlier visit.
      expect(fetch).not.toHaveBeenCalled();
    });

    it('should clear auth after logout', async () => {
      localStorage.setItem('user', JSON.stringify(adminUser));

      render(
        <AuthProvider>
          <LoginLogout />
        </AuthProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('auth').textContent).toBe('true');
      });

      await act(async () => {
        screen.getByRole('button', { name: 'Logout' }).click();
      });

      expect(screen.getByTestId('auth').textContent).toBe('false');
    });
  });
});
