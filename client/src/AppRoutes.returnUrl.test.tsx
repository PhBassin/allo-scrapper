import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { AppRoutes } from './App.js';
import apiClient from './api/client.js';
import type { User } from './contexts/AuthContext.js';
import { AuthProvider } from './contexts/AuthProvider.js';
import { SettingsContext } from './contexts/SettingsContext.js';
import { deferred } from './test/deferred.js';

// The real guards, sign-in page, API client and AuthProvider run here: only the
// network and the landing pages are replaced.
vi.mock('./pages/HomePage', () => ({ default: () => <div data-testid="landing-page">Home</div> }));
vi.mock('./pages/TheaterPage', () => ({ default: () => <div data-testid="landing-page">Theater</div> }));
vi.mock('./pages/ChangePasswordPage', () => ({ default: () => <div data-testid="landing-page">Password</div> }));
vi.mock('./pages/admin/AdminPage', () => ({ default: () => <div data-testid="landing-page">Admin</div> }));

const adminUser: User = {
  id: 1,
  username: 'admin',
  role_id: 1,
  role_name: 'admin',
  is_system_role: true,
  permissions: [],
};

const loadedSettings: React.ContextType<typeof SettingsContext> = {
  publicSettings: null,
  adminSettings: null,
  isLoading: false,
  isLoadingPublic: false,
  error: null,
  refreshPublicSettings: async () => {},
  refreshAdminSettings: async () => {},
  updateSettings: async () => {
    throw new Error('Not implemented');
  },
};

/** `after` holds the answer back until that promise is settled. */
type Answer = { status: number; body: unknown; after?: Promise<void> };

const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });
const noSession: Answer = { status: 401, body: { success: false, error: 'Invalid or expired token.' } };

/** Serve each URL its answers in order; an unplanned request gets a 500. */
function stubServer(answers: Record<string, Answer[]>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const { status, body, after }: Answer = answers[url]?.shift() ?? {
        status: 500,
        body: { error: `unexpected fetch: ${url}` },
      };
      await after;
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    })
  );
}

// Not a MemoryRouter: the API client reads the requested page from window.location.
function renderApp(url: string) {
  window.history.replaceState(null, '', url);
  render(
    <AuthProvider>
      <SettingsContext.Provider value={loadedSettings}>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </SettingsContext.Provider>
    </AuthProvider>
  );
}

async function signIn() {
  fireEvent.change(await screen.findByLabelText('Username'), { target: { value: 'admin' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'right' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
}

function currentUrl() {
  const { pathname, search, hash } = window.location;
  return `${pathname}${search}${hash}`;
}

describe('AppRoutes: page opened after login', () => {
  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // The API client reports an expiry once until a session is renewed: renew
    // it so that no test depends on what the previous one reported.
    stubServer({ '/api/renew': [noSession, ok({})], '/api/auth/refresh': [ok({})] });
    await apiClient.get('/renew');
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
    localStorage.clear();
    sessionStorage.clear();
  });

  it.each([
    '/admin?tab=rapports&reportId=5',
    '/admin?tab=rapports&reportId=5#details',
    '/admin#details',
    '/admin?q=caf%C3%A9%20%26%20th%C3%A9',
    '/change-password?source=menu#form',
    '/admin',
  ])('opens %s when it was requested signed out', async (url) => {
    stubServer({ '/api/auth/login': [ok({ user: adminUser })] });
    renderApp(url);

    await signIn();

    expect(await screen.findByTestId('landing-page')).toBeInTheDocument();
    expect(currentUrl()).toBe(url);
  });

  it.each([
    '/admin?tab=rapports&reportId=5',
    '/admin?tab=rapports&reportId=5#details',
    '/admin#details',
    '/theater/C0013?date=2026-12-29#showtimes',
    '/admin',
  ])('opens %s again when the session expired on it', async (url) => {
    localStorage.setItem('user', JSON.stringify(adminUser));
    // The logout answers after the redirect, as on a real network. Otherwise the
    // route guard sees the user gone first and hides what the event carries.
    const redirected = deferred<void>();
    stubServer({
      '/api/auth/me': [ok({})],
      '/api/reports': [noSession],
      '/api/auth/refresh': [noSession],
      '/api/auth/logout': [{ ...ok({}), after: redirected.promise }],
      '/api/auth/login': [ok({ user: adminUser })],
    });
    renderApp(url);
    await screen.findByTestId('landing-page');

    await act(async () => {
      await expect(apiClient.get('/reports')).rejects.toMatchObject({ status: 401 });
    });
    expect(await screen.findByText('Your session expired. Please sign in again.')).toBeInTheDocument();
    expect(currentUrl()).toBe('/login');
    await act(async () => redirected.resolve());
    await signIn();

    expect(await screen.findByTestId('landing-page')).toBeInTheDocument();
    expect(currentUrl()).toBe(url);
  });

  it('opens the home page when no page was requested', async () => {
    stubServer({ '/api/auth/login': [ok({ user: adminUser })] });
    renderApp('/login?tab=rapports#details');

    await signIn();

    expect(await screen.findByTestId('landing-page')).toHaveTextContent('Home');
    expect(currentUrl()).toBe('/');
  });
});
