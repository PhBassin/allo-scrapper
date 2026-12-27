import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { AuthContext, type User } from '../contexts/AuthContext';
import { AuthProvider } from '../contexts/AuthProvider';
import ProtectedRoute from './ProtectedRoute';
import RequirePermission from './RequirePermission';
import { ADMIN_PERMISSIONS } from '../utils/adminPermissions';

type AuthValue = React.ContextType<typeof AuthContext>;

const adminUser: User = {
  id: 1,
  username: 'admin',
  role_id: 1,
  role_name: 'admin',
  is_system_role: true,
  permissions: [],
};

const guards: Array<{ name: string; wrap: (children: ReactNode) => ReactNode }> = [
  { name: 'ProtectedRoute', wrap: (children) => <ProtectedRoute>{children}</ProtectedRoute> },
  {
    name: 'RequirePermission',
    wrap: (children) => <RequirePermission anyOf={ADMIN_PERMISSIONS}>{children}</RequirePermission>,
  },
];

function LoginProbe() {
  const location = useLocation();
  const from = (location.state as { from?: { pathname: string } } | null)?.from?.pathname ?? '';
  return <div data-testid="login-page">login from {from}</div>;
}

function authValue(overrides: Partial<AuthValue>): AuthValue {
  return {
    isAuthenticated: false,
    isSessionLoading: false,
    user: null,
    isAdmin: false,
    hasPermission: () => false,
    login: vi.fn(),
    logout: vi.fn(),
    ...overrides,
  };
}

function renderGuard(wrap: (children: ReactNode) => ReactNode, value: AuthValue) {
  return render(
    <AuthContext.Provider value={value}>
      <MemoryRouter initialEntries={['/admin']}>
        <Routes>
          <Route path="/admin" element={wrap(<div data-testid="admin-content">Admin</div>)} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

describe.each(guards)('$name while the session check is pending', ({ wrap }) => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it('renders nothing and does not navigate to /login', () => {
    const { container } = renderGuard(wrap, authValue({ isSessionLoading: true, isAuthenticated: false }));

    expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();
    expect(screen.queryByTestId('admin-content')).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
  });

  it('keeps the session-expired flag for the decision made once the check ends', () => {
    sessionStorage.setItem('auth:expired', '1');

    renderGuard(wrap, authValue({ isSessionLoading: true, isAuthenticated: false }));

    expect(sessionStorage.getItem('auth:expired')).toBe('1');
  });

  it('still redirects to /login once the check has ended without a session', () => {
    renderGuard(wrap, authValue({ isSessionLoading: false, isAuthenticated: false }));

    expect(screen.getByTestId('login-page')).toHaveTextContent('login from /admin');
  });

  it('renders its content once the check has ended with a session', () => {
    renderGuard(
      wrap,
      authValue({ isSessionLoading: false, isAuthenticated: true, user: adminUser, isAdmin: true, hasPermission: () => true })
    );

    expect(screen.getByTestId('admin-content')).toBeInTheDocument();
  });
});

describe.each(guards)('$name after a reload with a stored user', ({ wrap }) => {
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

  function renderReloadedAdminRoute() {
    return render(
      <AuthProvider>
        <MemoryRouter initialEntries={['/admin']}>
          <Routes>
            <Route path="/admin" element={wrap(<div data-testid="admin-content">Admin</div>)} />
            <Route path="/login" element={<LoginProbe />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    );
  }

  it('renders the admin content once /auth/me answers 200', async () => {
    renderReloadedAdminRoute();

    expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();
    expect(screen.queryByTestId('admin-content')).not.toBeInTheDocument();

    await act(async () => {
      answerMe(new Response(null, { status: 200 }));
    });

    expectFetchedUrls('/api/auth/me');

    expect(screen.getByTestId('admin-content')).toBeInTheDocument();
    expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();
  });

  it('redirects to /login, keeping the target page, once /auth/me answers 401 and the refresh fails', async () => {
    renderReloadedAdminRoute();

    expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();

    await act(async () => {
      answerMe(new Response(null, { status: 401 }));
    });

    expectFetchedUrls('/api/auth/me', '/api/auth/refresh');

    expect(screen.getByTestId('login-page')).toHaveTextContent('login from /admin');
    expect(screen.queryByTestId('admin-content')).not.toBeInTheDocument();
    expect(localStorage.getItem('user')).toBeNull();
  });
});
