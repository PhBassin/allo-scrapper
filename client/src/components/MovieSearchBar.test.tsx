/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import MovieSearchBar from './MovieSearchBar';
import type { Movie } from '../types';

// Mock the API client
vi.mock('../api/client', () => ({
  searchMovies: vi.fn(),
}));

// Mock useDebounce to return immediately (no delay in tests)
vi.mock('../hooks/useDebounce', () => ({
  useDebounce: (value: any) => value,
}));

// Mock highlightText
vi.mock('../utils/highlight', () => ({
  highlightText: (text: string) => text,
}));

import { searchMovies } from '../api/client';

const makeMovie = (id: number, title: string): Movie => ({
  id,
  title,
  genres: ['Action'],
  actors: [],
  source_url: '',
});

describe('MovieSearchBar — inline filter mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const renderSearchBar = (props: { onFilter?: (movies: Movie[] | null) => void } = {}) =>
    render(
      <MemoryRouter>
        <MovieSearchBar {...props} />
      </MemoryRouter>
    );

  it('calls onFilter with search results when user types', async () => {
    const onFilter = vi.fn();
    const mockResults = [makeMovie(1, 'Inception'), makeMovie(2, 'Interstellar')];
    (searchMovies as any).mockResolvedValue(mockResults);

    renderSearchBar({ onFilter });

    const input = screen.getByTestId('search-input');
    await userEvent.type(input, 'In');

    await waitFor(() => {
      expect(onFilter).toHaveBeenCalledWith(mockResults);
    });
  });

  it('calls onFilter with null when query is cleared (inactive)', async () => {
    const onFilter = vi.fn();
    const mockResults = [makeMovie(1, 'Inception')];
    (searchMovies as any).mockResolvedValue(mockResults);

    renderSearchBar({ onFilter });

    const input = screen.getByTestId('search-input');
    await userEvent.type(input, 'In');

    await waitFor(() => {
      expect(onFilter).toHaveBeenCalled();
    });

    onFilter.mockClear();
    await userEvent.clear(input);

    await waitFor(() => {
      expect(onFilter).toHaveBeenCalledWith(null);
    });
  });

  it('calls onFilter with empty array when search yields no matches (active empty)', async () => {
    const onFilter = vi.fn();
    (searchMovies as any).mockResolvedValue([]);

    renderSearchBar({ onFilter });

    const input = screen.getByTestId('search-input');
    await userEvent.type(input, 'zzz');

    await waitFor(() => {
      expect(onFilter).toHaveBeenCalledWith([]);
    });
  });

  it('still renders navigation links in dropdown when onFilter is provided', async () => {
    const onFilter = vi.fn();
    const mockResults = [makeMovie(1, 'Inception')];
    (searchMovies as any).mockResolvedValue(mockResults);

    renderSearchBar({ onFilter });

    const input = screen.getByTestId('search-input');
    await userEvent.type(input, 'In');

    await waitFor(() => {
      expect(screen.getByTestId('search-results')).toBeInTheDocument();
    });

    // The dropdown should contain a link to the movie page
    const link = screen.getByRole('link', { name: /Inception/i });
    expect(link).toHaveAttribute('href', '/movie/1');
  });

  it('does not call onFilter when onFilter is not provided (backward compat)', async () => {
    const mockResults = [makeMovie(1, 'Inception')];
    (searchMovies as any).mockResolvedValue(mockResults);

    renderSearchBar(); // no onFilter

    const input = screen.getByTestId('search-input');
    await userEvent.type(input, 'In');

    await waitFor(() => {
      expect(screen.getByTestId('search-results')).toBeInTheDocument();
    });

    // onFilter shouldn't be called because it wasn't provided
    // (no error thrown means the code handles the missing prop gracefully)
    expect(screen.getByRole('link', { name: /Inception/i })).toBeInTheDocument();
  });

  it('renders a "Voir la fiche" affordance in each dropdown result', async () => {
    const onFilter = vi.fn();
    const mockResults = [makeMovie(1, 'Inception'), makeMovie(2, 'Interstellar')];
    (searchMovies as any).mockResolvedValue(mockResults);

    renderSearchBar({ onFilter });

    await userEvent.type(screen.getByTestId('search-input'), 'In');

    await waitFor(() => {
      expect(screen.getByTestId('search-results')).toBeInTheDocument();
    });

    expect(screen.getByTestId('search-result-fiche-1')).toHaveTextContent('Voir la fiche');
    expect(screen.getByTestId('search-result-fiche-2')).toHaveTextContent('Voir la fiche');
  });

  it('clears local input state when resetKey prop changes', async () => {
    const onFilter = vi.fn();
    (searchMovies as any).mockResolvedValue([makeMovie(1, 'Inception')]);

    function Harness() {
      const [resetKey, setResetKey] = useState(0);
      return (
        <>
          <MovieSearchBar onFilter={onFilter} resetKey={resetKey} />
          <button data-testid="bump-reset" onClick={() => setResetKey(k => k + 1)}>
            bump
          </button>
        </>
      );
    }

    render(
      <MemoryRouter>
        <Harness />
      </MemoryRouter>
    );

    const input = screen.getByTestId('search-input') as HTMLInputElement;
    await userEvent.type(input, 'In');

    await waitFor(() => {
      expect(screen.getByTestId('search-results')).toBeInTheDocument();
    });
    expect(input.value).toBe('In');

    await userEvent.click(screen.getByTestId('bump-reset'));

    expect(input.value).toBe('');
    expect(screen.queryByTestId('search-results')).not.toBeInTheDocument();
  });
});

describe('MovieSearchBar — Enter key', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function CurrentPath() {
    return <div data-testid="current-path">{useLocation().pathname}</div>;
  }

  const expectPath = (path: string) =>
    expect(screen.getByTestId('current-path')).toHaveTextContent(new RegExp(`^${path}$`));

  /** Types "In" and waits for the two results. */
  const searchTwoMovies = async () => {
    (searchMovies as any).mockResolvedValue([makeMovie(11, 'Inception'), makeMovie(22, 'Interstellar')]);
    render(
      <MemoryRouter>
        <MovieSearchBar />
        <CurrentPath />
      </MemoryRouter>
    );
    const input = screen.getByTestId('search-input');
    await userEvent.type(input, 'In');
    await screen.findByTestId('search-results');
    return input;
  };

  it.each([
    ['first', '{ArrowDown}', '/movie/11'],
    ['second', '{ArrowDown}{ArrowDown}', '/movie/22'],
  ])('opens the %s result when it is selected, and clears the search', async (_position, arrows, path) => {
    const input = await searchTwoMovies();

    await userEvent.type(input, `${arrows}{Enter}`);

    expectPath(path);
    expect(input).toHaveValue('');
    expect(screen.queryByTestId('search-results')).not.toBeInTheDocument();
  });

  it.each([
    ['nothing was selected', ''],
    ['the selection was removed', '{ArrowDown}{ArrowUp}'],
    ['the list was closed', '{ArrowDown}{Escape}'],
  ])('does not navigate when %s', async (_reason, keys) => {
    const input = await searchTwoMovies();

    await userEvent.type(input, `${keys}{Enter}`);

    expectPath('/');
    expect(input).toHaveValue('In');
  });

  it('does not navigate when the input was emptied', async () => {
    const input = await searchTwoMovies();
    await userEvent.type(input, '{ArrowDown}');
    await userEvent.clear(input);

    await userEvent.type(input, '{Enter}');

    expectPath('/');
  });

  it('does not navigate when the search found nothing', async () => {
    const input = await searchTwoMovies();
    (searchMovies as any).mockResolvedValue([]);
    await userEvent.type(input, '{ArrowDown}zzz');
    await screen.findByTestId('no-results');

    await userEvent.type(input, '{Enter}');

    expectPath('/');
  });

  it('does not navigate when the search failed', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const input = await searchTwoMovies();
    (searchMovies as any).mockRejectedValue(new Error('network down'));
    await userEvent.type(input, '{ArrowDown}c');
    await screen.findByTestId('no-results');

    await userEvent.type(input, '{Enter}');

    expectPath('/');
    consoleError.mockRestore();
  });

  it('ignores the previous selection while a new search hides the list', async () => {
    const input = await searchTwoMovies();
    (searchMovies as any).mockReturnValue(new Promise(() => {}));
    await userEvent.type(input, '{ArrowDown}c');
    expect(screen.queryByTestId('search-results')).not.toBeInTheDocument();

    await userEvent.type(input, '{Enter}');

    expectPath('/');
    expect(input).toHaveValue('Inc');
  });
});
