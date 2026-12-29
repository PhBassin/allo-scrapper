import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import AdminPage from './AdminPage';
import { AuthContext } from '../../contexts/AuthContext';
import type { User } from '../../contexts/AuthContext';
import type { PermissionName } from '../../types/role';

// Mock child pages
vi.mock('./TheatersPage', () => ({
  default: () => <div data-testid="theaters-content">Theaters Page</div>,
}));

vi.mock('./SettingsPage', () => ({
  default: () => <div data-testid="settings-content">Settings Page</div>,
}));

vi.mock('./UsersPage', () => ({
  default: () => <div data-testid="users-content">Users Page</div>,
}));

vi.mock('./SystemPage', () => ({
  default: () => <div data-testid="system-content">System Page</div>,
}));

vi.mock('./SchedulesPage', () => ({
  default: () => <div data-testid="schedules-content">Schedules Page</div>,
}));

vi.mock('../ReportsPage', () => ({
  default: () => <div data-testid="reports-content">Reports Page</div>,
}));

vi.mock('../../components/admin/RoleManagementPage', () => ({
  default: () => <div data-testid="roles-content">Roles Page</div>,
}));

const adminUser: User = {
  id: 1,
  username: 'admin',
  role_id: 1,
  role_name: 'admin',
  is_system_role: true,
  permissions: [] as PermissionName[],
};

const operatorUser: User = {
  id: 2,
  username: 'operator',
  role_id: 2,
  role_name: 'operator',
  is_system_role: true,
  permissions: [
    'scraper:trigger',
    'scraper:trigger_single',
    'theaters:create',
    'theaters:update',
    'theaters:delete',
    'theaters:read',
    'users:read',
    'reports:list',
    'reports:view',
  ] as PermissionName[],
};

// A custom role that happens to be named "admin" but is NOT a system role
const fakeAdminUser: User = {
  id: 3,
  username: 'fakeadmin',
  role_id: 99,
  role_name: 'admin',
  is_system_role: false,
  permissions: ['theaters:create', 'reports:list'] as PermissionName[],
};

// A custom role that holds only the given permissions
const userWith = (...permissions: PermissionName[]): User => ({
  id: 30,
  username: 'custom',
  role_id: 30,
  role_name: 'custom',
  is_system_role: false,
  permissions,
});

const makeAuthContext = (user: User) => ({
  isAuthenticated: true,
  isSessionLoading: false,
  token: 'mock-token',
  user,
  isAdmin: user.role_name === 'admin' && user.is_system_role === true,
  hasPermission: (permission: PermissionName) =>
    (user.role_name === 'admin' && user.is_system_role) || user.permissions.includes(permission),
  login: vi.fn(),
  logout: vi.fn(),
});

// Helper to render with router and optional auth context
const renderWithRouter = (initialRoute = '/admin', user: User = adminUser) => {
  window.history.pushState({}, 'Test', initialRoute);
  return render(
    <AuthContext.Provider value={makeAuthContext(user)}>
      <BrowserRouter>
        <AdminPage />
      </BrowserRouter>
    </AuthContext.Provider>
  );
};

describe('AdminPage', () => {
  beforeEach(() => {
    // Reset history before each test
    window.history.pushState({}, 'Test', '/admin');
  });

  describe('Default tab display', () => {
    it('should display Theaters tab by default when no tab param is provided', () => {
      renderWithRouter('/admin');

      // Theaters tab should be active
      const theatersTab = screen.getByRole('tab', { name: 'Theaters' });
      expect(theatersTab).toHaveClass('border-primary');

      // Theaters content should be visible
      expect(screen.getByTestId('theaters-content')).toBeInTheDocument();
    });
  });

  describe('Tab navigation via URL', () => {
    it('should display Rapports tab when URL has ?tab=rapports', () => {
      renderWithRouter('/admin?tab=rapports');

      const rapportsTab = screen.getByRole('tab', { name: 'Rapports' });
      expect(rapportsTab).toHaveClass('border-primary');
      expect(screen.getByTestId('reports-content')).toBeInTheDocument();
    });

    it('should display Users tab when URL has ?tab=users', () => {
      renderWithRouter('/admin?tab=users');

      const usersTab = screen.getByRole('tab', { name: 'Users' });
      expect(usersTab).toHaveClass('border-primary');
      expect(screen.getByTestId('users-content')).toBeInTheDocument();
    });

    it('should display Roles tab when URL has ?tab=roles', () => {
      renderWithRouter('/admin?tab=roles');

      const rolesTab = screen.getByRole('tab', { name: 'Roles' });
      expect(rolesTab).toHaveClass('border-primary');
      expect(screen.getByTestId('roles-content')).toBeInTheDocument();
    });

    it('should display Settings tab when URL has ?tab=settings', () => {
      renderWithRouter('/admin?tab=settings');

      const settingsTab = screen.getByRole('tab', { name: 'Settings' });
      expect(settingsTab).toHaveClass('border-primary');
      expect(screen.getByTestId('settings-content')).toBeInTheDocument();
    });

    it('should display System tab when URL has ?tab=system', () => {
      renderWithRouter('/admin?tab=system');

      const systemTab = screen.getByRole('tab', { name: 'System' });
      expect(systemTab).toHaveClass('border-primary');
      expect(screen.getByTestId('system-content')).toBeInTheDocument();
    });

    it('should fallback to Theaters tab when invalid tab param is provided', () => {
      renderWithRouter('/admin?tab=invalid');

      const theatersTab = screen.getByRole('tab', { name: 'Theaters' });
      expect(theatersTab).toHaveClass('border-primary');
      expect(screen.getByTestId('theaters-content')).toBeInTheDocument();
    });
  });

  describe('Tab click interaction', () => {
    it('should update URL when clicking on a different tab', () => {
      renderWithRouter('/admin');

      // Click on Users tab
      const usersTab = screen.getByRole('tab', { name: 'Users' });
      fireEvent.click(usersTab);

      // URL should be updated
      expect(window.location.search).toBe('?tab=users');
    });

    it('should navigate to Roles tab when clicked', () => {
      renderWithRouter('/admin');

      const rolesTab = screen.getByRole('tab', { name: 'Roles' });
      fireEvent.click(rolesTab);

      expect(window.location.search).toBe('?tab=roles');
      expect(screen.getByTestId('roles-content')).toBeInTheDocument();
    });

    it('should display correct content after clicking tab', () => {
      renderWithRouter('/admin');

      // Initially shows Theaters
      expect(screen.getByTestId('theaters-content')).toBeInTheDocument();

      // Click on Settings tab
      const settingsTab = screen.getByRole('tab', { name: 'Settings' });
      fireEvent.click(settingsTab);

      // Should now show Settings
      expect(screen.getByTestId('settings-content')).toBeInTheDocument();
      expect(screen.queryByTestId('theaters-content')).not.toBeInTheDocument();
    });
  });

  describe('Tab icons', () => {
    it('should display icons for each tab', () => {
      renderWithRouter('/admin');

      const theatersTab = screen.getByRole('tab', { name: 'Theaters' });
      const rapportsTab = screen.getByRole('tab', { name: 'Rapports' });
      const usersTab = screen.getByRole('tab', { name: 'Users' });
      const rolesTab = screen.getByRole('tab', { name: 'Roles' });
      const settingsTab = screen.getByRole('tab', { name: 'Settings' });
      const systemTab = screen.getByRole('tab', { name: 'System' });

      // Each tab should have an SVG icon
      expect(theatersTab.querySelector('svg')).toBeInTheDocument();
      expect(rapportsTab.querySelector('svg')).toBeInTheDocument();
      expect(usersTab.querySelector('svg')).toBeInTheDocument();
      expect(rolesTab.querySelector('svg')).toBeInTheDocument();
      expect(settingsTab.querySelector('svg')).toBeInTheDocument();
      expect(systemTab.querySelector('svg')).toBeInTheDocument();
    });
  });

  describe('Active tab styling', () => {
    it('should apply active styles to the current tab', () => {
      renderWithRouter('/admin?tab=settings');

      const settingsTab = screen.getByRole('tab', { name: 'Settings' });
      const theatersTab = screen.getByRole('tab', { name: 'Theaters' });

      // Settings tab should have active classes
      expect(settingsTab).toHaveClass('border-primary', 'text-primary');

      // Other tabs should have inactive classes
      expect(theatersTab).toHaveClass('text-gray-500');
      expect(theatersTab).not.toHaveClass('border-primary');
    });
  });

  describe('Tab order (admin)', () => {
    it('should display all 8 tabs in correct order for admin: Theaters, Schedules, Rapports, Users, Roles, Settings, Rate Limits, System', () => {
      renderWithRouter('/admin');

      const tabs = screen.getAllByRole('tab');

      expect(tabs[0]).toHaveTextContent('Theaters');
      expect(tabs[1]).toHaveTextContent('Schedules');
      expect(tabs[2]).toHaveTextContent('Rapports');
      expect(tabs[3]).toHaveTextContent('Users');
      expect(tabs[4]).toHaveTextContent('Roles');
      expect(tabs[5]).toHaveTextContent('Settings');
      expect(tabs[6]).toHaveTextContent('Rate Limits');
      expect(tabs[7]).toHaveTextContent('System');
    });
  });

  describe('Operator role - tab visibility', () => {
    it('should only show Theaters and Rapports tabs for operator', () => {
      renderWithRouter('/admin', operatorUser);

      const tabs = screen.getAllByRole('tab');
      expect(tabs).toHaveLength(2);
      expect(tabs[0]).toHaveTextContent('Theaters');
      expect(tabs[1]).toHaveTextContent('Rapports');
    });

    it('should NOT show Users tab for operator', () => {
      renderWithRouter('/admin', operatorUser);

      expect(screen.queryByRole('tab', { name: 'Users' })).not.toBeInTheDocument();
    });

    it('should NOT show Roles tab for operator', () => {
      renderWithRouter('/admin', operatorUser);

      expect(screen.queryByRole('tab', { name: 'Roles' })).not.toBeInTheDocument();
    });

    it('should NOT show Settings tab for operator', () => {
      renderWithRouter('/admin', operatorUser);

      expect(screen.queryByRole('tab', { name: 'Settings' })).not.toBeInTheDocument();
    });

    it('should NOT show System tab for operator', () => {
      renderWithRouter('/admin', operatorUser);

      expect(screen.queryByRole('tab', { name: 'System' })).not.toBeInTheDocument();
    });

    it('should show Theaters content by default for operator', () => {
      renderWithRouter('/admin', operatorUser);

      expect(screen.getByTestId('theaters-content')).toBeInTheDocument();
    });

    it('should redirect operator from a forbidden tab (users) to theaters', () => {
      renderWithRouter('/admin?tab=users', operatorUser);

      // Should fall back to theaters content since users tab is not allowed
      expect(screen.getByTestId('theaters-content')).toBeInTheDocument();
      expect(screen.queryByTestId('users-content')).not.toBeInTheDocument();
    });

    it('should redirect operator from a forbidden tab (roles) to theaters', () => {
      renderWithRouter('/admin?tab=roles', operatorUser);

      expect(screen.getByTestId('theaters-content')).toBeInTheDocument();
      expect(screen.queryByTestId('roles-content')).not.toBeInTheDocument();
    });

    it('should redirect operator from a forbidden tab (settings) to theaters', () => {
      renderWithRouter('/admin?tab=settings', operatorUser);

      expect(screen.getByTestId('theaters-content')).toBeInTheDocument();
      expect(screen.queryByTestId('settings-content')).not.toBeInTheDocument();
    });

    it('should redirect operator from a forbidden tab (system) to theaters', () => {
      renderWithRouter('/admin?tab=system', operatorUser);

      expect(screen.getByTestId('theaters-content')).toBeInTheDocument();
      expect(screen.queryByTestId('system-content')).not.toBeInTheDocument();
    });

    it('should allow operator to navigate to rapports tab', () => {
      renderWithRouter('/admin?tab=rapports', operatorUser);

      expect(screen.getByTestId('reports-content')).toBeInTheDocument();
    });
  });

  describe('roles:list permission - decoupled from users:list', () => {
    const rolesListOnlyUser: User = {
      id: 10,
      username: 'roles-viewer',
      role_id: 10,
      role_name: 'roles-viewer',
      is_system_role: false,
      permissions: ['roles:list'] as PermissionName[],
    };

    const usersListOnlyUser: User = {
      id: 11,
      username: 'users-lister',
      role_id: 11,
      role_name: 'users-lister',
      is_system_role: false,
      permissions: ['users:list'] as PermissionName[],
    };

    it('should show Roles tab for a user with roles:list but NOT users:list', () => {
      renderWithRouter('/admin', rolesListOnlyUser);

      expect(screen.getByRole('tab', { name: 'Roles' })).toBeInTheDocument();
      expect(screen.queryByRole('tab', { name: 'Users' })).not.toBeInTheDocument();
    });

    it('should show Users tab but NOT Roles tab for a user with users:list but NOT roles:list', () => {
      renderWithRouter('/admin', usersListOnlyUser);

      expect(screen.getByRole('tab', { name: 'Users' })).toBeInTheDocument();
      expect(screen.queryByRole('tab', { name: 'Roles' })).not.toBeInTheDocument();
    });

    it('should allow navigation to Roles tab with roles:list permission', () => {
      renderWithRouter('/admin?tab=roles', rolesListOnlyUser);

      expect(screen.getByTestId('roles-content')).toBeInTheDocument();
    });

    it('should redirect user with only users:list away from roles tab', () => {
      renderWithRouter('/admin?tab=roles', usersListOnlyUser);

      expect(screen.queryByTestId('roles-content')).not.toBeInTheDocument();
    });
  });

  describe('Schedules tab - requires scraper:schedules:list', () => {
    it('should show the tab and its page with scraper:schedules:list', () => {
      renderWithRouter('/admin?tab=schedules', userWith('scraper:schedules:list'));

      expect(screen.getByRole('tab', { name: 'Schedules' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('schedules-content')).toBeInTheDocument();
    });

    it('should hide the tab and leave ?tab=schedules without scraper:schedules:list', () => {
      renderWithRouter(
        '/admin?tab=schedules',
        userWith('reports:list', 'scraper:schedules:create', 'scraper:schedules:update', 'scraper:schedules:delete')
      );

      expect(screen.queryByRole('tab', { name: 'Schedules' })).not.toBeInTheDocument();
      expect(screen.queryByTestId('schedules-content')).not.toBeInTheDocument();
      expect(screen.getByTestId('reports-content')).toBeInTheDocument();
      expect(window.location.search).toBe('?tab=rapports');
    });
  });

  describe('Users tab - requires users:list', () => {
    it('should show the tab and its page with users:list', () => {
      renderWithRouter('/admin?tab=users', userWith('reports:list', 'users:list'));

      expect(screen.getByRole('tab', { name: 'Users' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('users-content')).toBeInTheDocument();
      expect(window.location.search).toBe('?tab=users');
    });

    it.each<PermissionName>(['users:read', 'users:create', 'users:update', 'users:delete'])(
      'should hide the tab and leave ?tab=users with %s but not users:list',
      (permission) => {
        renderWithRouter('/admin?tab=users', userWith('reports:list', permission));

        expect(screen.queryByRole('tab', { name: 'Users' })).not.toBeInTheDocument();
        expect(screen.queryByTestId('users-content')).not.toBeInTheDocument();
        expect(screen.getByTestId('reports-content')).toBeInTheDocument();
        expect(window.location.search).toBe('?tab=rapports');
      }
    );
  });

  describe('System tab - requires at least one system permission', () => {
    const systemInfoOnlyUser: User = {
      id: 20,
      username: 'sysinfo-only',
      role_id: 20,
      role_name: 'sysinfo-only',
      is_system_role: false,
      permissions: ['system:info'] as PermissionName[],
    };

    const systemHealthOnlyUser: User = {
      id: 21,
      username: 'syshealth-only',
      role_id: 21,
      role_name: 'syshealth-only',
      is_system_role: false,
      permissions: ['system:health'] as PermissionName[],
    };

    const systemInfoAndMigrationsUser: User = {
      id: 22,
      username: 'sysinfo-migrations',
      role_id: 22,
      role_name: 'sysinfo-migrations',
      is_system_role: false,
      permissions: ['system:info', 'system:migrations'] as PermissionName[],
    };

    const allSystemPermissionsUser: User = {
      id: 23,
      username: 'full-system',
      role_id: 23,
      role_name: 'full-system',
      is_system_role: false,
      permissions: ['system:info', 'system:migrations', 'system:health'] as PermissionName[],
    };

    const noSystemPermissionsUser: User = {
      id: 24,
      username: 'no-system',
      role_id: 24,
      role_name: 'no-system',
      is_system_role: false,
      permissions: ['users:list'] as PermissionName[],
    };

    it('should show System tab for a user with only system:info', () => {
      renderWithRouter('/admin', systemInfoOnlyUser);

      expect(screen.getByRole('tab', { name: 'System' })).toBeInTheDocument();
    });

    it('should show System tab for a user with only system:health', () => {
      renderWithRouter('/admin', systemHealthOnlyUser);

      expect(screen.getByRole('tab', { name: 'System' })).toBeInTheDocument();
    });

    it('should show System tab for a user with system:info and system:migrations', () => {
      renderWithRouter('/admin', systemInfoAndMigrationsUser);

      expect(screen.getByRole('tab', { name: 'System' })).toBeInTheDocument();
    });

    it('should show System tab for a user with all three system permissions', () => {
      renderWithRouter('/admin', allSystemPermissionsUser);

      expect(screen.getByRole('tab', { name: 'System' })).toBeInTheDocument();
    });

    it('should NOT show System tab for a user with no system permissions', () => {
      renderWithRouter('/admin', noSystemPermissionsUser);

      expect(screen.queryByRole('tab', { name: 'System' })).not.toBeInTheDocument();
    });

    it('should allow navigation to System tab for user with only system:info', () => {
      renderWithRouter('/admin?tab=system', systemInfoOnlyUser);

      expect(screen.getByTestId('system-content')).toBeInTheDocument();
    });

    it('should allow navigation to System tab for user with all three system permissions', () => {
      renderWithRouter('/admin?tab=system', allSystemPermissionsUser);

      expect(screen.getByTestId('system-content')).toBeInTheDocument();
    });

    it('should redirect user with no system permissions away from ?tab=system', () => {
      renderWithRouter('/admin?tab=system', noSystemPermissionsUser);

      expect(screen.queryByTestId('system-content')).not.toBeInTheDocument();
    });
  });

  describe('Non-system role named "admin" - is_system_role=false', () => {
    it('should NOT grant all tabs to a custom role named admin with is_system_role=false', () => {
      renderWithRouter('/admin', fakeAdminUser);

      // Only tabs matching fakeAdminUser.permissions should be visible
      // fakeAdminUser has theaters:create and reports:list
      const tabs = screen.getAllByRole('tab');
      const tabLabels = tabs.map((t) => t.textContent);
      expect(tabLabels).toContain('Theaters');
      expect(tabLabels).toContain('Rapports');
      // Should NOT have all-access tabs like Users, Roles, Settings, System
      expect(tabLabels).not.toContain('Users');
      expect(tabLabels).not.toContain('Roles');
      expect(tabLabels).not.toContain('Settings');
      expect(tabLabels).not.toContain('System');
    });

    it('should redirect a non-system "admin" role away from users tab', () => {
      renderWithRouter('/admin?tab=users', fakeAdminUser);

      expect(screen.queryByTestId('users-content')).not.toBeInTheDocument();
      expect(screen.getByTestId('theaters-content')).toBeInTheDocument();
    });

    it('should redirect a non-system "admin" role away from roles tab', () => {
      renderWithRouter('/admin?tab=roles', fakeAdminUser);

      expect(screen.queryByTestId('roles-content')).not.toBeInTheDocument();
      expect(screen.getByTestId('theaters-content')).toBeInTheDocument();
    });
  });
});
