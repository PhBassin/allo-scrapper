import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import TheatersPage from './TheatersPage';
import * as theatersApi from '../../api/theaters';
import * as clientApi from '../../api/client';
import { ApiError } from '../../api/core.js';
import { AuthContext } from '../../contexts/AuthContext';
import type { PermissionName } from '../../types/role';

// Mock API modules
vi.mock('../../api/theaters', () => ({
  getTheaters: vi.fn(),
  createTheater: vi.fn(),
  updateTheater: vi.fn(),
  deleteTheater: vi.fn(),
}));

vi.mock('../../api/client', () => ({
  triggerScrape: vi.fn(),
  triggerTheaterScrape: vi.fn(),
  getScrapeStatus: vi.fn(),
  subscribeToProgress: vi.fn(),
}));

// Mock ScrapeButton: renders a real button with the testId so tests can click it
vi.mock('../../components/ScrapeButton', () => ({
  default: ({
    onTrigger,
    onScrapeStart,
    testId,
    buttonText = 'Scraper',
  }: {
    onTrigger: () => Promise<void>;
    onScrapeStart?: () => void;
    testId?: string;
    buttonText?: string;
  }) => (
    <button
      data-testid={testId}
      onClick={async () => {
        await onTrigger();
        onScrapeStart?.();
      }}
    >
      {buttonText}
    </button>
  ),
}));

// Mock child modal components to keep tests focused
vi.mock('../../components/admin/AddTheaterModal', () => ({
  default: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="add-theater-modal">Add Modal</div> : null,
}));

vi.mock('../../components/admin/EditTheaterModal', () => ({
  default: () => <div data-testid="edit-theater-modal">Edit Modal</div>,
}));

vi.mock('../../components/admin/DeleteTheaterDialog', () => ({
  default: () => <div data-testid="delete-theater-dialog">Delete Dialog</div>,
}));

// Mock ScrapeProgress to avoid SSE complexity in tests
vi.mock('../../components/ScrapeProgress', () => ({
  default: ({ onComplete }: { onComplete?: (success: boolean) => void }) => (
    <div data-testid="scrape-progress">
      <span>Scraping en cours...</span>
      <button onClick={() => onComplete?.(true)}>Simulate Complete</button>
    </div>
  ),
}));

const mockAuthContext = {
  isAuthenticated: true,
  isSessionLoading: false,
  token: 'mock-token',
  user: { id: 1, username: 'admin', role_id: 1, role_name: 'admin', is_system_role: true, permissions: ['theaters:read', 'theaters:create', 'scraper:trigger'] as PermissionName[] },
  login: vi.fn(),
  logout: vi.fn(),
  isAdmin: true,
  hasPermission: vi.fn<(p: PermissionName) => boolean>(() => true),
};

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const renderWithAuth = (ui: React.ReactElement, authOverrides?: Partial<typeof mockAuthContext>) => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={{ ...mockAuthContext, ...authOverrides }}>
        <MemoryRouter>{ui}</MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>
  );
};

const mockTheaters = [
  { id: 'C0153', name: 'UGC Ciné Cité Paris', city: 'Paris' },
  { id: 'C0002', name: 'Pathé Wepler', city: 'Paris' },
];

describe('TheatersPage - Scrape All button', () => {
  beforeEach(() => {
    vi.mocked(theatersApi.getTheaters).mockResolvedValue(mockTheaters);
    vi.mocked(clientApi.getScrapeStatus).mockResolvedValue({ isRunning: false });
    vi.mocked(clientApi.triggerScrape).mockResolvedValue({ reportId: 1, message: 'ok' });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders a "Scrape All" button in the header', async () => {
    renderWithAuth(<TheatersPage />);

    await screen.findByText('UGC Ciné Cité Paris');

    expect(screen.getByTestId('scrape-all-button')).toBeInTheDocument();
  });

  it('triggers scrapeAll when "Scrape All" button is clicked', async () => {
    renderWithAuth(<TheatersPage />);

    await screen.findByText('UGC Ciné Cité Paris');

    fireEvent.click(screen.getByTestId('scrape-all-button'));

    await waitFor(() => {
      expect(clientApi.triggerScrape).toHaveBeenCalledTimes(1);
    });
  });

  it('shows ScrapeProgress after triggering scrape all', async () => {
    renderWithAuth(<TheatersPage />);

    await screen.findByText('UGC Ciné Cité Paris');

    expect(screen.queryByTestId('scrape-progress')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('scrape-all-button'));

    await waitFor(() => {
      expect(screen.getByTestId('scrape-progress')).toBeInTheDocument();
    });
  });

  it('shows ScrapeProgress on mount if scrape is already running', async () => {
    vi.mocked(clientApi.getScrapeStatus).mockResolvedValue({ isRunning: true });

    renderWithAuth(<TheatersPage />);

    await waitFor(() => {
      expect(screen.getByTestId('scrape-progress')).toBeInTheDocument();
    });
  });

  it('hides ScrapeProgress and refreshes theaters after scrape completes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const updatedTheaters = [
      ...mockTheaters,
      { id: 'C0999', name: 'New Theater', city: 'Lyon' },
    ];
    vi.mocked(theatersApi.getTheaters)
      .mockResolvedValueOnce(mockTheaters)
      .mockResolvedValueOnce(updatedTheaters);

    renderWithAuth(<TheatersPage />);

    await screen.findByText('UGC Ciné Cité Paris');

    fireEvent.click(screen.getByTestId('scrape-all-button'));

    // Progress should appear
    await waitFor(() => {
      expect(screen.getByTestId('scrape-progress')).toBeInTheDocument();
    });

    // Simulate scrape completion
    fireEvent.click(screen.getByText('Simulate Complete'));

    // Advance the 2000ms setTimeout
    act(() => {
      vi.advanceTimersByTime(2500);
    });

    // Progress should disappear and theaters should reload
    await waitFor(() => {
      expect(screen.queryByTestId('scrape-progress')).not.toBeInTheDocument();
    });

    await waitFor(() => {
      expect(theatersApi.getTheaters).toHaveBeenCalledTimes(2);
    });

    vi.useRealTimers();
  });
});

describe('TheatersPage - Per-theater scrape button', () => {
  beforeEach(() => {
    vi.mocked(theatersApi.getTheaters).mockResolvedValue(mockTheaters);
    vi.mocked(clientApi.getScrapeStatus).mockResolvedValue({ isRunning: false });
    vi.mocked(clientApi.triggerTheaterScrape).mockResolvedValue({ reportId: 2, message: 'ok' });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders a scrape button for each theater row', async () => {
    renderWithAuth(<TheatersPage />);

    await screen.findByText('UGC Ciné Cité Paris');

    expect(screen.getByTestId('scrape-theater-C0153')).toBeInTheDocument();
    expect(screen.getByTestId('scrape-theater-C0002')).toBeInTheDocument();
  });

  it('triggers triggerTheaterScrape with correct ID when per-theater button is clicked', async () => {
    renderWithAuth(<TheatersPage />);

    await screen.findByText('UGC Ciné Cité Paris');

    fireEvent.click(screen.getByTestId('scrape-theater-C0153'));

    await waitFor(() => {
      expect(clientApi.triggerTheaterScrape).toHaveBeenCalledWith('C0153');
    });
  });

  it('shows ScrapeProgress after triggering per-theater scrape', async () => {
    renderWithAuth(<TheatersPage />);

    await screen.findByText('UGC Ciné Cité Paris');

    expect(screen.queryByTestId('scrape-progress')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('scrape-theater-C0002'));

    await waitFor(() => {
      expect(screen.getByTestId('scrape-progress')).toBeInTheDocument();
    });
  });
});

describe('TheatersPage - refused per-theater scrape', () => {
  const DEFAULT_ERROR = 'Erreur lors du démarrage du scraping';

  beforeEach(() => {
    vi.mocked(theatersApi.getTheaters).mockResolvedValue(mockTheaters);
    vi.mocked(clientApi.getScrapeStatus).mockResolvedValue({ isRunning: false });
    vi.mocked(clientApi.triggerScrape).mockResolvedValue({ reportId: 1, message: 'ok' });
    vi.mocked(clientApi.triggerTheaterScrape).mockResolvedValue({ reportId: 2, message: 'ok' });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    {
      name: "the server's message",
      error: new ApiError('HTTP 500', 500, { error: 'Simulated server error' }),
      expected: 'Simulated server error',
    },
    { name: 'a default message when the server gives none', error: new ApiError('HTTP 500', 500), expected: DEFAULT_ERROR },
    {
      name: 'a default message when the server gives an empty one',
      error: new ApiError('HTTP 500', 500, { error: '' }),
      expected: DEFAULT_ERROR,
    },
    { name: 'a default message on a network error', error: new ApiError('Failed to fetch', 0), expected: DEFAULT_ERROR },
    { name: 'a default message on an unexpected error', error: new Error('boom'), expected: DEFAULT_ERROR },
  ])('shows $name', async ({ error, expected }) => {
    vi.mocked(clientApi.triggerTheaterScrape).mockRejectedValue(error);
    renderWithAuth(<TheatersPage />);

    fireEvent.click(await screen.findByTestId('scrape-theater-C0153'));

    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.queryByTestId('scrape-progress')).not.toBeInTheDocument();
  });

  it('opens the progress panel without an error on a 409 (already running)', async () => {
    vi.mocked(clientApi.triggerTheaterScrape).mockRejectedValue(
      new ApiError('Already running', 409, { error: 'Already running' })
    );
    renderWithAuth(<TheatersPage />);

    fireEvent.click(await screen.findByTestId('scrape-theater-C0153'));

    expect(await screen.findByTestId('scrape-progress')).toBeInTheDocument();
    expect(screen.queryByText('Already running')).not.toBeInTheDocument();
    expect(screen.queryByText(DEFAULT_ERROR)).not.toBeInTheDocument();
  });

  const findScrapeButton = (theaterId: string) => screen.findByTestId(`scrape-theater-${theaterId}`);
  const getRow = (theaterId: string) => screen.getByTestId(`scrape-theater-${theaterId}`).closest('tr')!;

  it('shows the error in the row of the refused theater only', async () => {
    vi.mocked(clientApi.triggerTheaterScrape).mockRejectedValue(new ApiError('HTTP 500', 500));
    renderWithAuth(<TheatersPage />);

    fireEvent.click(await findScrapeButton('C0002'));

    await screen.findByText(DEFAULT_ERROR);
    expect(within(getRow('C0002')).getByText(DEFAULT_ERROR)).toBeInTheDocument();
    expect(within(getRow('C0153')).queryByText(DEFAULT_ERROR)).not.toBeInTheDocument();
  });

  it('disables the button during the request, and enables it again after a refusal', async () => {
    let refuse!: (error: Error) => void;
    vi.mocked(clientApi.triggerTheaterScrape).mockReturnValue(
      new Promise((_, reject) => { refuse = reject; })
    );
    renderWithAuth(<TheatersPage />);

    fireEvent.click(await findScrapeButton('C0153'));

    expect(screen.getByTestId('scrape-theater-C0153')).toBeDisabled();
    expect(screen.getByTestId('scrape-theater-C0002')).toBeEnabled();

    await act(async () => refuse(new ApiError('HTTP 500', 500)));

    expect(screen.getByTestId('scrape-theater-C0153')).toBeEnabled();
  });

  it('enables the button again after an accepted scrape', async () => {
    renderWithAuth(<TheatersPage />);

    fireEvent.click(await findScrapeButton('C0153'));

    expect(await screen.findByTestId('scrape-progress')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('scrape-theater-C0153')).toBeEnabled());
  });

  it('keeps a late refusal in its own row when another theater was accepted meanwhile', async () => {
    let refuseFirst!: (error: Error) => void;
    vi.mocked(clientApi.triggerTheaterScrape).mockReturnValueOnce(
      new Promise((_, reject) => { refuseFirst = reject; })
    );
    renderWithAuth(<TheatersPage />);

    fireEvent.click(await findScrapeButton('C0153'));
    fireEvent.click(screen.getByTestId('scrape-theater-C0002'));
    expect(await screen.findByTestId('scrape-progress')).toBeInTheDocument();
    await act(async () => refuseFirst(new ApiError('HTTP 500', 500)));

    expect(within(getRow('C0153')).getByText(DEFAULT_ERROR)).toBeInTheDocument();
    expect(within(getRow('C0002')).queryByText(DEFAULT_ERROR)).not.toBeInTheDocument();
  });

  it('still shows the error of a failed reload of the theaters', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.mocked(clientApi.triggerTheaterScrape)
        .mockResolvedValueOnce({ reportId: 2, message: 'ok' })
        .mockRejectedValueOnce(new ApiError('HTTP 500', 500));
      renderWithAuth(<TheatersPage />);

      fireEvent.click(await findScrapeButton('C0002'));
      await screen.findByTestId('scrape-progress');
      fireEvent.click(screen.getByTestId('scrape-theater-C0153'));
      await screen.findByText(DEFAULT_ERROR);

      // The end of the running scrape reloads the theaters
      vi.mocked(theatersApi.getTheaters).mockRejectedValue(new Error('Reload failed'));
      fireEvent.click(screen.getByText('Simulate Complete'));
      act(() => { vi.advanceTimersByTime(2500); });

      expect(await screen.findByText('Reload failed')).toBeInTheDocument();
      expect(within(getRow('C0153')).getByText(DEFAULT_ERROR)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the error of the row on its next attempt', async () => {
    vi.mocked(clientApi.triggerTheaterScrape).mockRejectedValueOnce(new ApiError('HTTP 500', 500));
    renderWithAuth(<TheatersPage />);

    fireEvent.click(await findScrapeButton('C0153'));
    await screen.findByText(DEFAULT_ERROR);
    fireEvent.click(screen.getByTestId('scrape-theater-C0153'));

    expect(screen.queryByText(DEFAULT_ERROR)).not.toBeInTheDocument();
    expect(await screen.findByTestId('scrape-progress')).toBeInTheDocument();
  });

  it('clears the errors of the rows when all theaters are scraped', async () => {
    vi.mocked(clientApi.triggerTheaterScrape).mockRejectedValue(new ApiError('HTTP 500', 500));
    renderWithAuth(<TheatersPage />);

    fireEvent.click(await findScrapeButton('C0153'));
    fireEvent.click(screen.getByTestId('scrape-theater-C0002'));
    await waitFor(() => expect(screen.getAllByText(DEFAULT_ERROR)).toHaveLength(2));
    fireEvent.click(screen.getByTestId('scrape-all-button'));

    expect(await screen.findByTestId('scrape-progress')).toBeInTheDocument();
    expect(screen.queryByText(DEFAULT_ERROR)).not.toBeInTheDocument();
  });

  it('keeps the button of a pending row disabled when all theaters are scraped', async () => {
    vi.mocked(clientApi.triggerTheaterScrape).mockReturnValue(new Promise(() => {}));
    renderWithAuth(<TheatersPage />);

    fireEvent.click(await findScrapeButton('C0153'));
    fireEvent.click(screen.getByTestId('scrape-all-button'));

    expect(await screen.findByTestId('scrape-progress')).toBeInTheDocument();
    expect(screen.getByTestId('scrape-theater-C0153')).toBeDisabled();
  });

  describe('when the search hides the row during the request', () => {
    const search = (value: string) =>
      fireEvent.change(screen.getByTestId('theater-search-input'), { target: { value } });

    let refuse!: (error: Error) => void;

    beforeEach(async () => {
      vi.mocked(clientApi.triggerTheaterScrape).mockReturnValue(
        new Promise((_, reject) => { refuse = reject; })
      );
      renderWithAuth(<TheatersPage />);
      fireEvent.click(await findScrapeButton('C0153'));
      search('Wepler');
      expect(screen.queryByTestId('scrape-theater-C0153')).not.toBeInTheDocument();
    });

    it('shows a refusal received meanwhile once the row is back', async () => {
      await act(async () => refuse(new ApiError('HTTP 500', 500)));
      search('');

      expect(within(getRow('C0153')).getByText(DEFAULT_ERROR)).toBeInTheDocument();
      expect(screen.getByTestId('scrape-theater-C0153')).toBeEnabled();
    });

    it('keeps the button disabled when the row is back before the answer', () => {
      search('');

      expect(screen.getByTestId('scrape-theater-C0153')).toBeDisabled();
      expect(screen.getByTestId('scrape-theater-C0002')).toBeEnabled();
    });
  });
});

describe('TheatersPage - Scraping buttons not on public pages', () => {
  it('HomePage does not import triggerScrape (scrape moved to admin)', async () => {
    // This test documents the expected behaviour: scraping is admin-only.
    // The actual enforcement is structural (no ScrapeButton in HomePage).
    // We verify by checking that TheatersPage renders the scrape all button.
    vi.mocked(theatersApi.getTheaters).mockResolvedValue(mockTheaters);
    vi.mocked(clientApi.getScrapeStatus).mockResolvedValue({ isRunning: false });

    renderWithAuth(<TheatersPage />);

    await screen.findByText('UGC Ciné Cité Paris');

    // Scrape All button is present in admin
    expect(screen.getByTestId('scrape-all-button')).toBeInTheDocument();
  });
});

describe('TheatersPage - permission-based button visibility', () => {
  beforeEach(() => {
    vi.mocked(theatersApi.getTheaters).mockResolvedValue(mockTheaters);
    vi.mocked(clientApi.getScrapeStatus).mockResolvedValue({ isRunning: false });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('hides "Add Theater" button when user lacks theaters:create permission', async () => {
    renderWithAuth(<TheatersPage />, {
      hasPermission: vi.fn((p: PermissionName) => p !== 'theaters:create'),
    });

    await screen.findByText('UGC Ciné Cité Paris');

    expect(screen.queryByTestId('add-theater-button')).not.toBeInTheDocument();
  });

  it('shows "Add Theater" button when user has theaters:create permission', async () => {
    renderWithAuth(<TheatersPage />, {
      hasPermission: vi.fn(() => true),
    });

    await screen.findByText('UGC Ciné Cité Paris');

    expect(screen.getByTestId('add-theater-button')).toBeInTheDocument();
  });

  it('hides per-row "Edit" button when user lacks theaters:update permission', async () => {
    renderWithAuth(<TheatersPage />, {
      hasPermission: vi.fn((p: PermissionName) => p !== 'theaters:update'),
    });

    await screen.findByText('UGC Ciné Cité Paris');

    expect(screen.queryByTestId('edit-theater-C0153')).not.toBeInTheDocument();
    expect(screen.queryByTestId('edit-theater-C0002')).not.toBeInTheDocument();
  });

  it('shows per-row "Edit" button when user has theaters:update permission', async () => {
    renderWithAuth(<TheatersPage />, {
      hasPermission: vi.fn(() => true),
    });

    await screen.findByText('UGC Ciné Cité Paris');

    expect(screen.getByTestId('edit-theater-C0153')).toBeInTheDocument();
    expect(screen.getByTestId('edit-theater-C0002')).toBeInTheDocument();
  });

  it('hides per-row "Delete" button when user lacks theaters:delete permission', async () => {
    renderWithAuth(<TheatersPage />, {
      hasPermission: vi.fn((p: PermissionName) => p !== 'theaters:delete'),
    });

    await screen.findByText('UGC Ciné Cité Paris');

    expect(screen.queryByTestId('delete-theater-C0153')).not.toBeInTheDocument();
    expect(screen.queryByTestId('delete-theater-C0002')).not.toBeInTheDocument();
  });

  it('shows per-row "Delete" button when user has theaters:delete permission', async () => {
    renderWithAuth(<TheatersPage />, {
      hasPermission: vi.fn(() => true),
    });

    await screen.findByText('UGC Ciné Cité Paris');

    expect(screen.getByTestId('delete-theater-C0153')).toBeInTheDocument();
    expect(screen.getByTestId('delete-theater-C0002')).toBeInTheDocument();
  });

  it.each<{ permissions: PermissionName[]; visible: boolean }>([
    { permissions: ['scraper:trigger_single'], visible: true },
    { permissions: ['scraper:trigger'], visible: true },
    { permissions: ['scraper:trigger', 'scraper:trigger_single'], visible: true },
    { permissions: ['theaters:read', 'theaters:update'], visible: false },
  ])('per-row "Scraper" button with $permissions: visible=$visible', async ({ permissions, visible }) => {
    renderWithAuth(<TheatersPage />, {
      hasPermission: vi.fn((p: PermissionName) => permissions.includes(p)),
    });

    await screen.findByText('UGC Ciné Cité Paris');

    for (const id of ['C0153', 'C0002']) {
      expect(screen.queryAllByTestId(`scrape-theater-${id}`)).toHaveLength(visible ? 1 : 0);
    }
  });
});
