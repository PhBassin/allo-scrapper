import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import LoginPage from './LoginPage';
import apiClient from '../api/client';
import { AuthContext, type User } from '../contexts/AuthContext';

vi.mock('../api/client', () => ({
  default: {
    post: vi.fn(),
  },
}));

const mockUser = {
  id: 1,
  username: 'test',
  role_id: 1,
  role_name: 'admin',
  is_system_role: true,
  permissions: [],
} as User;

const authValue = {
  isAuthenticated: false,
  isSessionLoading: false,
  token: null,
  user: mockUser,
  isAdmin: false,
  hasPermission: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
};

function renderLoginWithState(state?: { reason?: 'session_expired'; from?: { pathname?: string } }) {
  return render(
    <AuthContext.Provider value={authValue}>
      <MemoryRouter initialEntries={[{ pathname: '/login', state }]}>
        <Routes>
          <Route path="/" element={<p>Home</p>} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/admin" element={<p>Admin home</p>} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

describe('LoginPage', () => {
  it('shows a session expired message when redirected with session_expired reason', () => {
    renderLoginWithState({ reason: 'session_expired', from: { pathname: '/admin' } });

    expect(screen.getByText('Your session expired. Please sign in again.')).toBeInTheDocument();
  });

  it('does not show session expired message on normal login page access', () => {
    renderLoginWithState();

    expect(screen.queryByText('Your session expired. Please sign in again.')).not.toBeInTheDocument();
  });

  function submitCredentials() {
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
  }

  it('logs the returned user in and goes back to the requested page', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ success: true, data: { user: mockUser } });
    renderLoginWithState({ from: { pathname: '/admin' } });

    submitCredentials();

    expect(await screen.findByText('Admin home')).toBeInTheDocument();
    expect(apiClient.post).toHaveBeenCalledWith('/auth/login', { username: 'test', password: 'secret' });
    expect(authValue.login).toHaveBeenCalledWith(mockUser);
  });

  it.each([
    { name: 'no location state', state: undefined },
    { name: 'a state without a page', state: { reason: 'session_expired' as const } },
    { name: 'an empty page', state: { from: {} } },
    { name: 'an empty pathname', state: { from: { pathname: '' } } },
  ])('goes to the home page after login with $name', async ({ state }) => {
    vi.mocked(apiClient.post).mockResolvedValue({ success: true, data: { user: mockUser } });
    renderLoginWithState(state);

    submitCredentials();

    expect(await screen.findByText('Home')).toBeInTheDocument();
  });

  it.each([
    { response: { success: false, error: 'Account locked' }, message: 'Account locked' },
    { response: { success: false }, message: 'Login failed' },
  ])('shows "$message" when the API refuses the login', async ({ response, message }) => {
    authValue.login.mockClear();
    vi.mocked(apiClient.post).mockResolvedValue(response);
    renderLoginWithState();

    submitCredentials();

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(message));
    expect(authValue.login).not.toHaveBeenCalled();
  });
});
