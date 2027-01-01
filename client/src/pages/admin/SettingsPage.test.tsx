import { fireEvent, render, screen } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import SettingsPage from './SettingsPage';
import { AuthContext } from '../../contexts/AuthContext';
import { SettingsContext } from '../../contexts/SettingsContext';
import type { PermissionName } from '../../types/role';

// Mock API modules
vi.mock('../../api/settings', () => ({
  downloadSettingsExport: vi.fn(),
  uploadSettingsImport: vi.fn(),
  resetSettings: vi.fn(),
}));

// Import after mock to get mocked version
import { downloadSettingsExport, uploadSettingsImport, resetSettings } from '../../api/settings';

const mockAuthContext = {
  isAuthenticated: true,
  isSessionLoading: false,
  token: 'mock-token',
  user: {
    id: 1,
    username: 'admin',
    role_id: 1,
    role_name: 'admin',
    is_system_role: true,
    permissions: ['settings:read', 'settings:update', 'settings:reset', 'settings:export', 'settings:import'] as PermissionName[],
  },
  login: vi.fn(),
  logout: vi.fn(),
  isAdmin: true,
  hasPermission: vi.fn<(p: PermissionName) => boolean>(() => true),
};

const mockSettingsContext = {
  publicSettings: {
    site_name: 'Test Theater',
    logo_base64: null,
    favicon_base64: null,
    color_primary: '#FECC00',
    color_secondary: '#1E40AF',
    color_accent: '#10B981',
    color_background: '#FFFFFF',
    color_text: '#1F2937',
    color_text_secondary: '#6B7280',
    color_border: '#E5E7EB',
    color_success: '#10B981',
    color_error: '#EF4444',
    font_primary: 'Playfair Display',
    font_secondary: 'Roboto',
    footer_text: '© 2024 Test Theater',
    footer_links: [],
  },
  adminSettings: {
    id: 1,
    site_name: 'Test Theater',
    logo_base64: null,
    favicon_base64: null,
    color_primary: '#FECC00',
    color_secondary: '#1E40AF',
    color_accent: '#10B981',
    color_background: '#FFFFFF',
    color_text: '#1F2937',
    color_text_secondary: '#6B7280',
    color_border: '#E5E7EB',
    color_success: '#10B981',
    color_error: '#EF4444',
    font_primary: 'Playfair Display',
    font_secondary: 'Roboto',
    footer_text: '© 2024 Test Theater',
    footer_links: [],
    email_from_name: 'Test Theater',
    email_from_address: 'noreply@test.com',
    email_logo_base64: null,
    updated_at: '2024-01-01T00:00:00.000Z',
    updated_by: 'admin',
  },
  isLoading: false,
  isLoadingPublic: false,
  error: null,
  refreshPublicSettings: vi.fn(),
  refreshAdminSettings: vi.fn(),
  updateSettings: vi.fn(),
};

const renderWithContexts = (
  ui: React.ReactElement,
  authOverrides?: Partial<typeof mockAuthContext>,
  settingsOverrides?: Partial<typeof mockSettingsContext>
) =>
  render(
    <AuthContext.Provider value={{ ...mockAuthContext, ...authOverrides }}>
      <SettingsContext.Provider value={{ ...mockSettingsContext, ...settingsOverrides }}>
        {ui}
      </SettingsContext.Provider>
    </AuthContext.Provider>
  );

describe('SettingsPage - Permission-based button visibility', () => {
  beforeEach(() => {
    vi.mocked(downloadSettingsExport).mockResolvedValue(undefined);
    vi.mocked(uploadSettingsImport).mockResolvedValue(mockSettingsContext.adminSettings!);
    vi.mocked(resetSettings).mockResolvedValue(mockSettingsContext.adminSettings!);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('hides Export button when user lacks settings:export permission', async () => {
    renderWithContexts(<SettingsPage />, {
      hasPermission: vi.fn((p: PermissionName) => p !== 'settings:export'),
    });

    await screen.findByText('White-Label Settings');

    expect(screen.queryByTestId('export-settings-button')).not.toBeInTheDocument();
  });

  it('shows Export button when user has settings:export permission', async () => {
    renderWithContexts(<SettingsPage />, {
      hasPermission: vi.fn(() => true),
    });

    await screen.findByText('White-Label Settings');

    expect(screen.getByTestId('export-settings-button')).toBeInTheDocument();
  });

  it('hides Import button when user lacks settings:import permission', async () => {
    renderWithContexts(<SettingsPage />, {
      hasPermission: vi.fn((p: PermissionName) => p !== 'settings:import'),
    });

    await screen.findByText('White-Label Settings');

    expect(screen.queryByTestId('import-settings-button')).not.toBeInTheDocument();
  });

  it('shows Import button when user has settings:import permission', async () => {
    renderWithContexts(<SettingsPage />, {
      hasPermission: vi.fn(() => true),
    });

    await screen.findByText('White-Label Settings');

    expect(screen.getByTestId('import-settings-button')).toBeInTheDocument();
  });

  it('hides Reset button when user lacks settings:reset permission', async () => {
    renderWithContexts(<SettingsPage />, {
      hasPermission: vi.fn((p: PermissionName) => p !== 'settings:reset'),
    });

    await screen.findByText('White-Label Settings');

    expect(screen.queryByTestId('reset-settings-button')).not.toBeInTheDocument();
  });

  it('shows Reset button when user has settings:reset permission', async () => {
    renderWithContexts(<SettingsPage />, {
      hasPermission: vi.fn(() => true),
    });

    await screen.findByText('White-Label Settings');

    expect(screen.getByTestId('reset-settings-button')).toBeInTheDocument();
  });

  it('hides Save button when user lacks settings:update permission', async () => {
    renderWithContexts(<SettingsPage />, {
      hasPermission: vi.fn((p: PermissionName) => p !== 'settings:update'),
    });

    await screen.findByText('White-Label Settings');

    expect(screen.queryByTestId('save-settings-button')).not.toBeInTheDocument();
  });

  it('shows Save button when user has settings:update permission', async () => {
    renderWithContexts(<SettingsPage />, {
      hasPermission: vi.fn(() => true),
    });

    await screen.findByText('White-Label Settings');

    expect(screen.getByTestId('save-settings-button')).toBeInTheDocument();
  });

  it('disables form inputs when user lacks settings:update permission', async () => {
    renderWithContexts(<SettingsPage />, {
      hasPermission: vi.fn((p: PermissionName) => p !== 'settings:update'),
    });

    await screen.findByText('White-Label Settings');

    // Check text input is disabled
    const siteNameInput = screen.getByPlaceholderText('My Theater Site') as HTMLInputElement;
    expect(siteNameInput.disabled).toBe(true);
  });

  it('enables form inputs when user has settings:update permission', async () => {
    renderWithContexts(<SettingsPage />, {
      hasPermission: vi.fn(() => true),
    });

    await screen.findByText('White-Label Settings');

    // Check text input is enabled
    const siteNameInput = screen.getByPlaceholderText('My Theater Site') as HTMLInputElement;
    expect(siteNameInput.disabled).toBe(false);
  });

  it('shows read-only view (no buttons, disabled inputs) when user has only settings:read permission', async () => {
    renderWithContexts(<SettingsPage />, {
      hasPermission: vi.fn((p: PermissionName) => p === 'settings:read'),
    });

    await screen.findByText('White-Label Settings');

    // Settings page should be visible
    expect(screen.getByText('White-Label Settings')).toBeInTheDocument();

    // But no action buttons
    expect(screen.queryByTestId('export-settings-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('import-settings-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reset-settings-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('save-settings-button')).not.toBeInTheDocument();

    // And all inputs should be disabled
    const siteNameInput = screen.getByPlaceholderText('My Theater Site') as HTMLInputElement;
    expect(siteNameInput.disabled).toBe(true);
  });
});

describe('SettingsPage - fonts', () => {
  beforeEach(() => {
    // jsdom has no FontFaceSet; the font preview waits on it.
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready: Promise.resolve(), status: 'loaded', check: () => true },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(document, 'fonts');
    vi.clearAllMocks();
  });

  it('saves the chosen fonts under the names the server knows', async () => {
    const updateSettings = vi.fn().mockResolvedValue(mockSettingsContext.adminSettings);
    renderWithContexts(<SettingsPage />, undefined, { updateSettings });

    fireEvent.click(screen.getByRole('button', { name: 'Typography' }));
    const [heading, body] = screen.getAllByRole('combobox');
    // The saved fonts reach the form.
    expect(heading).toHaveValue('Playfair Display');
    expect(body).toHaveValue('Roboto');
    fireEvent.change(heading, { target: { value: 'Lora' } });
    fireEvent.change(body, { target: { value: 'Karla' } });
    fireEvent.click(screen.getByTestId('save-settings-button'));

    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalled());
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ font_primary: 'Lora', font_secondary: 'Karla' })
    );
  });

  it('does not send back a font that was not changed', async () => {
    const updateSettings = vi.fn().mockResolvedValue(mockSettingsContext.adminSettings);
    // Longer than the server accepts: stored by an earlier release or an import.
    const adminSettings = { ...mockSettingsContext.adminSettings, font_primary: 'a'.repeat(120) };
    renderWithContexts(<SettingsPage />, undefined, { adminSettings, updateSettings });

    fireEvent.change(screen.getByPlaceholderText('My Theater Site'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByTestId('save-settings-button'));

    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalled());
    const [updates] = updateSettings.mock.calls[0];
    expect(updates).toMatchObject({ site_name: 'Renamed' });
    expect(updates).not.toHaveProperty('font_primary');
    expect(updates).not.toHaveProperty('font_secondary');
  });
});
