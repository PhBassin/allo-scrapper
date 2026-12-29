import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { AppRoutes } from './App';
import apiClient from './api/client';
import type { User } from './contexts/AuthContext';
import { AuthProvider } from './contexts/AuthProvider';
import { SettingsContext } from './contexts/SettingsContext';

// The real sign-in and change-password pages, API client and AuthProvider run
// here: only the network and the landing pages are replaced.
vi.mock('./pages/HomePage', () => ({ default: () => <div data-testid="home-page">Home</div> }));
vi.mock('./pages/admin/AdminPage', () => ({ default: () => <div data-testid="admin-page">Admin</div> }));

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

const SESSION_EXPIRED_MESSAGE = 'Your session expired. Please sign in again.';

type Answer = { status: number; body: unknown };

const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });
const wrongPassword = (error: string): Answer => ({
  status: 401,
  body: { success: false, error, code: 'INVALID_CREDENTIALS' },
});
const noSession: Answer = { status: 401, body: { success: false, error: 'Invalid or expired token.' } };

/** Serve each URL its answers in order; an unplanned request gets a 500. */
function stubServer(answers: Record<string, Answer[]>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const { status, body } = answers[url]?.shift() ?? { status: 500, body: { error: `unexpected fetch: ${url}` } };
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    })
  );
}

function fetchedUrls() {
  return vi.mocked(fetch).mock.calls.map(([url]) => url);
}

// Not a MemoryRouter: the API client reads the original path from window.location.
function renderApp(path: string) {
  window.history.replaceState(null, '', path);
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

async function submitLogin(password: string) {
  fireEvent.change(await screen.findByLabelText('Username'), { target: { value: 'admin' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
}

async function submitPasswordChange() {
  fireEvent.change(await screen.findByLabelText('Current Password'), { target: { value: 'wrong or right' } });
  fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'new cinema passphrase' } });
  fireEvent.change(screen.getByLabelText('Confirm New Password'), { target: { value: 'new cinema passphrase' } });
  fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));
}

describe('AppRoutes: wrong password vs expired session', () => {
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

  it('shows the server message and stays signed in when the current password is wrong', async () => {
    localStorage.setItem('user', JSON.stringify(adminUser));
    stubServer({
      '/api/auth/me': [ok({})],
      '/api/auth/change-password': [wrongPassword('Current password is incorrect')],
      '/api/auth/refresh': [noSession],
    });
    renderApp('/change-password');

    await submitPasswordChange();

    expect(await screen.findByRole('alert')).toHaveTextContent('Current password is incorrect');
    expect(screen.getByLabelText('Current Password')).toBeInTheDocument();
    expect(screen.getByTestId('user-menu-button')).toBeInTheDocument();
    expect(fetchedUrls()).toEqual(['/api/auth/me', '/api/auth/change-password']);
  });

  it('shows "Invalid credentials" when the password is wrong on /login', async () => {
    stubServer({
      '/api/auth/login': [wrongPassword('Invalid credentials')],
      '/api/auth/refresh': [noSession],
    });
    renderApp('/login');

    await submitLogin('wrong');

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid credentials');
    expect(fetchedUrls()).toEqual(['/api/auth/login']);
  });

  it.each([
    { from: '/login', landing: 'home-page' },
    { from: '/admin', landing: 'admin-page' },
  ])('opens $landing when a login succeeds after a failed one, coming from $from', async ({ from, landing }) => {
    stubServer({
      '/api/auth/login': [wrongPassword('Invalid credentials'), ok({ user: adminUser })],
      '/api/auth/refresh': [noSession],
      '/api/auth/logout': [ok({})],
    });
    renderApp(from);

    await submitLogin('wrong');
    await screen.findByRole('alert');
    await submitLogin('right');

    expect(await screen.findByTestId(landing)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign In' })).not.toBeInTheDocument();
    expect(screen.getByTestId('user-menu-button')).toBeInTheDocument();
  });

  it('refreshes an expired access token, then changes the password', async () => {
    localStorage.setItem('user', JSON.stringify(adminUser));
    stubServer({
      '/api/auth/me': [ok({})],
      '/api/auth/change-password': [noSession, ok({ message: 'Password changed successfully' })],
      '/api/auth/refresh': [ok({ user: adminUser })],
    });
    renderApp('/change-password');

    await submitPasswordChange();

    expect(await screen.findByRole('alert')).toHaveTextContent('Password changed successfully');
    expect(fetchedUrls()).toEqual([
      '/api/auth/me', '/api/auth/change-password', '/api/auth/refresh', '/api/auth/change-password',
    ]);
  });

  it('redirects to /login with the "session expired" message when the session is over', async () => {
    localStorage.setItem('user', JSON.stringify(adminUser));
    stubServer({
      '/api/auth/me': [ok({})],
      '/api/auth/change-password': [noSession],
      '/api/auth/refresh': [noSession],
      '/api/auth/logout': [ok({})],
    });
    renderApp('/change-password');

    await submitPasswordChange();

    expect(await screen.findByText(SESSION_EXPIRED_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeInTheDocument();
    // The logout ends after the redirect: it waits for the server first.
    await waitFor(() => expect(screen.queryByTestId('user-menu-button')).not.toBeInTheDocument());
  });
});
