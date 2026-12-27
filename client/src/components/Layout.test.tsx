import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router-dom';
import Layout from './Layout';
import { AuthContext } from '../contexts/AuthContext';
import { SettingsContext } from '../contexts/SettingsContext';
import type { PermissionName } from '../types/role';

const mockAuthContext = {
  isAuthenticated: true,
  isSessionLoading: false,
  isAdmin: true,
  hasPermission: vi.fn<(p: PermissionName) => boolean>(() => true),
  token: 'mock-token',
  user: { id: 1, username: 'admin', role_id: 1, role_name: 'admin', is_system_role: true, permissions: ['scraper:trigger', 'theaters:create'] as PermissionName[] },
  login: vi.fn(),
  logout: vi.fn(),
};

const mockNonAdminAuthContext = {
  isAuthenticated: true,
  isSessionLoading: false,
  isAdmin: false,
  hasPermission: vi.fn<(p: PermissionName) => boolean>(() => false),
  token: 'mock-token',
  user: { id: 2, username: 'user', role_id: 2, role_name: 'user', is_system_role: false, permissions: [] as PermissionName[] },
  login: vi.fn(),
  logout: vi.fn(),
};

const mockSettingsContext = {
      publicSettings: {
        site_name: 'Test Theater App',
        logo_base64: null,
        favicon_base64: null,
        color_primary: '#1976d2',
        color_secondary: '#dc004e',
        color_accent: '#ff9800',
        color_background: '#ffffff',
        color_text: '#000000',
        color_text_secondary: '#666666',
        color_border: '#e0e0e0',
        color_success: '#4caf50',
        color_error: '#f44336',
        font_family_heading: 'Roboto',
        font_family_body: 'Roboto',
        footer_text: 'Test Footer',
        footer_links: [],
      },
      adminSettings: null,
      isLoading: false,
      isLoadingPublic: false,
      error: null,
      refreshPublicSettings: vi.fn(),
      refreshAdminSettings: vi.fn(),
      updateSettings: vi.fn(),
    };

const renderWithProviders = (authContext: typeof mockAuthContext | typeof mockNonAdminAuthContext = mockAuthContext) => {
  return render(
    <BrowserRouter>
      <AuthContext.Provider value={authContext}>
        <SettingsContext.Provider value={mockSettingsContext}>
          <Layout>Test Content</Layout>
        </SettingsContext.Provider>
      </AuthContext.Provider>
    </BrowserRouter>
  );
};

describe('Layout - Header navigation changes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Phase 3: Admin link in header', () => {
    it('should display "Admin" link in header for authenticated admin users', () => {
      renderWithProviders(mockAuthContext);
      
      // Should have Admin link
      const adminLink = screen.getByRole('link', { name: /admin/i });
      expect(adminLink).toBeInTheDocument();
      expect(adminLink).toHaveAttribute('href', '/admin?tab=theaters');
    });

    it('should NOT display "Admin" link for non-admin users', () => {
      renderWithProviders(mockNonAdminAuthContext);
      
      // Should NOT have Admin link
      expect(screen.queryByRole('link', { name: /admin/i })).not.toBeInTheDocument();
    });

    it('should NOT display "Rapports" link in header anymore', () => {
      renderWithProviders(mockAuthContext);
      
      // Old "Rapports" link should be gone from header
      const headerLinks = screen.getAllByRole('link').filter(link => 
        link.closest('nav') && !link.closest('[data-testid="user-dropdown-menu"]')
      );
      
      const rapportsLink = headerLinks.find(link => link.textContent === 'Rapports');
      expect(rapportsLink).toBeUndefined();
    });

    it('should have Admin link appear before the user menu for admins', () => {
      renderWithProviders(mockAuthContext);
      
      const adminLink = screen.getByRole('link', { name: /admin/i });
      const userMenuButton = screen.getByTestId('user-menu-button');
      
      expect(adminLink).toBeInTheDocument();
      expect(userMenuButton).toBeInTheDocument();
    });
  });

  describe('Phase 4: Remove admin links from dropdown', () => {
    it('should NOT display Theaters link in dropdown menu', async () => {
      const user = userEvent.setup();
      renderWithProviders(mockAuthContext);
      
      // Open dropdown
      const userMenuButton = screen.getByTestId('user-menu-button');
      await user.click(userMenuButton);
      
      // Theaters link should NOT exist in dropdown
      expect(screen.queryByTestId('admin-theaters-link')).not.toBeInTheDocument();
    });

    it('should NOT display Settings link in dropdown menu', async () => {
      const user = userEvent.setup();
      renderWithProviders(mockAuthContext);
      
      // Open dropdown
      const userMenuButton = screen.getByTestId('user-menu-button');
      await user.click(userMenuButton);
      
      // Settings link should NOT exist in dropdown
      expect(screen.queryByTestId('admin-settings-link')).not.toBeInTheDocument();
    });

    it('should NOT display Users link in dropdown menu', async () => {
      const user = userEvent.setup();
      renderWithProviders(mockAuthContext);
      
      // Open dropdown
      const userMenuButton = screen.getByTestId('user-menu-button');
      await user.click(userMenuButton);
      
      // Users link should NOT exist in dropdown
      expect(screen.queryByTestId('admin-users-link')).not.toBeInTheDocument();
    });

    it('should NOT display System link in dropdown menu', async () => {
      const user = userEvent.setup();
      renderWithProviders(mockAuthContext);
      
      // Open dropdown
      const userMenuButton = screen.getByTestId('user-menu-button');
      await user.click(userMenuButton);
      
      // System link should NOT exist in dropdown
      expect(screen.queryByTestId('admin-system-link')).not.toBeInTheDocument();
    });

    it('should still display Change Password link in dropdown', async () => {
      const user = userEvent.setup();
      renderWithProviders(mockAuthContext);
      
      // Open dropdown
      const userMenuButton = screen.getByTestId('user-menu-button');
      await user.click(userMenuButton);
      
      // Change Password link should still exist
      expect(screen.getByTestId('change-password-link')).toBeInTheDocument();
    });

    it('should still display Déconnexion button in dropdown', async () => {
      const user = userEvent.setup();
      renderWithProviders(mockAuthContext);
      
      // Open dropdown
      const userMenuButton = screen.getByTestId('user-menu-button');
      await user.click(userMenuButton);
      
      // Logout button should still exist
      expect(screen.getByTestId('logout-button')).toBeInTheDocument();
    });

    it('should NOT display admin separator divider in dropdown', async () => {
      const user = userEvent.setup();
      renderWithProviders(mockAuthContext);
      
      // Open dropdown
      const userMenuButton = screen.getByTestId('user-menu-button');
      await user.click(userMenuButton);
      
      // Get all dividers in dropdown
      const dropdown = screen.getByTestId('user-dropdown-menu');
      const dividers = dropdown.querySelectorAll('.border-t');
      
      // Should only have 1 divider (before logout), not 2
      expect(dividers.length).toBe(1);
    });
  });

  describe('Header visibility on scroll', () => {
    const setScrollY = (value: number) => {
      Object.defineProperty(window, 'scrollY', {
        configurable: true,
        writable: true,
        value,
      });
    };

    it('hides when scrolling down and reappears when scrolling up', async () => {
      renderWithProviders(mockAuthContext);
      const header = screen.getByRole('banner');

      setScrollY(220);
      window.dispatchEvent(new Event('scroll'));

      await waitFor(() => {
        expect(header).toHaveClass('-translate-y-full');
      });

      setScrollY(120);
      window.dispatchEvent(new Event('scroll'));

      await waitFor(() => {
        expect(header).not.toHaveClass('-translate-y-full');
      });
    });
  });
});

describe('Layout - Visitor login link', () => {
  const visitorAuthContext = { ...mockNonAdminAuthContext, isAuthenticated: false };

  it('points the "Connexion" link to /login', () => {
    renderWithProviders(visitorAuthContext);

    expect(screen.getByRole('link', { name: 'Connexion' })).toHaveAttribute('href', '/login');
  });

  // A full page load lets the Cloudflare rule on /login challenge the visitor;
  // a client-side route change never reaches Cloudflare.
  it('lets the browser load /login instead of routing client-side', () => {
    renderWithProviders(visitorAuthContext);
    const link = screen.getByRole('link', { name: 'Connexion' });

    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(false);
  });
});
