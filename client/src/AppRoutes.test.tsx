import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from './App';
import { AuthContext, type User } from './contexts/AuthContext';
import { AuthProvider } from './contexts/AuthProvider';
import { SettingsContext } from './contexts/SettingsContext';

// Route pages are replaced by probes: this file tests the gate in AppRoutes,
// not the pages themselves.
vi.mock('./pages/HomePage', () => ({ default: () => <div data-testid="home-page">Home</div> }));
vi.mock('./pages/LoginPage', () => ({ default: () => <div data-testid="login-page">Login</div> }));
vi.mock('./pages/admin/AdminPage', () => ({ default: () => <div data-testid="admin-page">Admin</div> }));

type AuthValue = React.ContextType<typeof AuthContext>;
type SettingsValue = React.ContextType<typeof SettingsContext>;

const adminUser: User = {
  id: 1,
  username: 'admin',
  role_id: 1,
  role_name: 'admin',
  is_system_role: true,
  permissions: [],
};

const loadedSettings: SettingsValue = {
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

function pendingAuth(): AuthValue {
  return {
    isAuthenticated: false,
    isSessionLoading: true,
    user: null,
    isAdmin: false,
    hasPermission: () => false,
    login: vi.fn(),
    logout: vi.fn(),
  };
}

function renderAppRoutes(path: string, auth: (children: ReactNode) => ReactNode) {
  return render(
    auth(
      <SettingsContext.Provider value={loadedSettings}>
        <MemoryRouter initialEntries={[path]}>
          <AppRoutes />
        </MemoryRouter>
      </SettingsContext.Provider>
    )
  );
}

const withAuthValue = (value: AuthValue) => (children: ReactNode) => (
  <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
);
const withAuthProvider = (children: ReactNode) => <AuthProvider>{children}</AuthProvider>;

function expectOnlyLoadingScreen() {
  expect(screen.getByText('Loading...')).toBeInTheDocument();
  expect(screen.queryByRole('banner')).not.toBeInTheDocument();
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  expect(screen.queryByRole('main')).not.toBeInTheDocument();
  expect(screen.queryByTestId('home-page')).not.toBeInTheDocument();
  expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();
  expect(screen.queryByTestId('admin-page')).not.toBeInTheDocument();
}

describe('AppRoutes while the session check is pending', () => {
  it.each(['/admin', '/change-password', '/', '/login'])(
    'renders only the LoadingScreen on %s, without Layout or route content',
    (path) => {
      renderAppRoutes(path, withAuthValue(pendingAuth()));

      expectOnlyLoadingScreen();
    }
  );
});

describe('AppRoutes after a reload with a stored user', () => {
  let answerMe: (res: Response) => void;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('user', JSON.stringify(adminUser));
    const pendingMe = new Promise((resolve) => {
      answerMe = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/auth/me') return pendingMe;
        if (url === '/api/auth/refresh') return Promise.resolve(new Response(null, { status: 401 }));
        return Promise.reject(new Error(`unexpected fetch: ${url}`));
      })
    );
  });

  // The Session check is the only source of requests in this scenario.
  function expectFetchedUrls(...urls: string[]) {
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual(urls);
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('shows the LoadingScreen, then the admin page inside Layout once /auth/me answers 200', async () => {
    renderAppRoutes('/admin', withAuthProvider);

    expectOnlyLoadingScreen();

    await act(async () => {
      answerMe(new Response(null, { status: 200 }));
    });

    expectFetchedUrls('/api/auth/me');

    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByTestId('admin-page')).toBeInTheDocument();
    expect(screen.getByTestId('user-menu-button')).toHaveTextContent('Connecté en tant que admin');
  });

  it('shows the LoadingScreen, then the login page once /auth/me answers 401 and the refresh fails', async () => {
    renderAppRoutes('/admin', withAuthProvider);

    expectOnlyLoadingScreen();

    await act(async () => {
      answerMe(new Response(null, { status: 401 }));
    });

    expectFetchedUrls('/api/auth/me', '/api/auth/refresh');

    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
    expect(screen.getByTestId('login-page')).toBeInTheDocument();
    expect(screen.queryByTestId('admin-page')).not.toBeInTheDocument();
  });
});

describe('AppRoutes without a stored user', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders the route inside Layout right away, with no LoadingScreen', () => {
    renderAppRoutes('/', withAuthProvider);

    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByTestId('home-page')).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});
