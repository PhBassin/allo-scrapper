import { act, render, screen } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import ScrapeProgress from './ScrapeProgress.js';
import { subscribeToProgress } from '../api/client.js';
import type { ProgressEvent } from '../types/index.js';

// Runs the real useScrapeProgress hook: only the SSE subscription is mocked
vi.mock('../api/client.js', () => ({
  subscribeToProgress: vi.fn(),
}));

/** Longer than every delay of the hook after the end of a run (100 ms, 1500 ms). */
const AFTER_ALL_DELAYS_MS = 5000;

const started = (total: number): ProgressEvent => ({ type: 'started', total_theaters: total, total_dates: 1 });

const theaterCompleted = (name: string): ProgressEvent => ({
  type: 'theater_completed',
  theater_name: name,
  total_movies: 1,
});

const movieStarted = (id: number): ProgressEvent => ({ type: 'movie_started', movie_id: id, movie_title: `Film ${id}` });

const movieCompleted = (id: number): ProgressEvent => ({
  type: 'movie_completed',
  movie_title: `Film ${id}`,
  showtimes_count: 2,
});

const completed = (total: number, failed = 0): ProgressEvent => ({
  type: 'completed',
  summary: {
    total_theaters: total,
    successful_theaters: total - failed,
    failed_theaters: failed,
    total_movies: 2,
    total_showtimes: 4,
    total_dates: 1,
    duration_ms: 1000,
    errors: [],
  },
});

describe('ScrapeProgress counters', () => {
  let emit: (...events: ProgressEvent[]) => void;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(subscribeToProgress).mockImplementation((onEvent) => {
      emit = (...events) => act(() => events.forEach(onEvent));
      return vi.fn();
    });
    render(<ScrapeProgress />);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  const waitForAllDelays = () => act(() => vi.advanceTimersByTime(AFTER_ALL_DELAYS_MS));

  function expectCounters(theaters: string, movies: string) {
    expect(screen.getByText('Cinémas traités').nextElementSibling).toHaveTextContent(theaters);
    expect(screen.getByText('Films traités').nextElementSibling).toHaveTextContent(movies);
  }

  it('keeps the counters of the run once it is completed', () => {
    emit(
      started(3),
      movieStarted(1),
      movieCompleted(1),
      theaterCompleted('A'),
      movieStarted(2),
      movieCompleted(2),
      theaterCompleted('B'),
      theaterCompleted('C')
    );
    expectCounters('3 / 3', '2 / 2');

    emit(completed(3));
    waitForAllDelays();

    expect(screen.getByText('Scraping terminé')).toBeInTheDocument();
    expectCounters('3 / 3', '2 / 2');
  });

  // The scraper publishes again a message that Redis did not acknowledge
  it('keeps the counters of the run when `completed` is received twice', () => {
    emit(started(1), movieStarted(1), movieCompleted(1), theaterCompleted('A'), completed(1), completed(1));
    waitForAllDelays();

    expect(screen.getByText('Scraping terminé')).toBeInTheDocument();
    expectCounters('1 / 1', '1 / 1');
  });

  it('does not count failed theaters and movies as processed at the end', () => {
    emit(
      started(3),
      theaterCompleted('A'),
      movieStarted(1),
      movieCompleted(1),
      movieStarted(2),
      { type: 'movie_failed', movie_title: 'Film 2', error: 'boom' },
      theaterCompleted('B'),
      completed(3, 1)
    );
    waitForAllDelays();

    expectCounters('2 / 3', '1 / 2');
  });

  it('starts again from zero when a new run starts in the same panel', () => {
    emit(started(3), movieStarted(1), movieCompleted(1), theaterCompleted('A'), completed(3));
    emit(started(5), theaterCompleted('A'));
    waitForAllDelays();

    expect(screen.getByText('Scraping en cours')).toBeInTheDocument();
    expectCounters('1 / 5', '0 / 0');
  });

  // Adding a theater by URL scrapes it without any `started` event
  it.each<[string, ProgressEvent]>([
    ['completed', completed(1)],
    ['failed', { type: 'failed', error: 'boom' }],
  ])('starts again from zero when a run without `started` follows a %s run', (_end, endOfRun) => {
    emit(started(1), movieStarted(1), movieCompleted(1), movieStarted(2), theaterCompleted('A'), endOfRun);
    emit(movieStarted(3), movieCompleted(3));

    expect(screen.getByText('Scraping en cours')).toBeInTheDocument();
    expectCounters('0 / 0', '1 / 1');
  });

  it('starts again from zero when a run that fails before `started` follows a completed run', () => {
    emit(started(1), movieStarted(1), movieCompleted(1), theaterCompleted('A'), completed(1));
    emit({ type: 'failed', error: 'boom' });

    expect(screen.getByText('Scraping échoué')).toBeInTheDocument();
    expectCounters('0 / 0', '0 / 0');
  });

  it('does not count twice the events replayed by the server on reconnection', () => {
    const run = [started(3), movieStarted(1), movieCompleted(1), theaterCompleted('A')];
    emit(...run);
    emit(...run);

    expectCounters('1 / 3', '1 / 1');
  });

  it('never goes back to the connecting state at the end of a run', () => {
    emit(started(1), theaterCompleted('A'), completed(1));

    for (let elapsed = 0; elapsed < AFTER_ALL_DELAYS_MS; elapsed += 100) {
      act(() => vi.advanceTimersByTime(100));
      expect(screen.queryByText('Connexion en cours...')).not.toBeInTheDocument();
      expectCounters('1 / 1', '0 / 0');
    }
  });
});
