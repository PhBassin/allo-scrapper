import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ShowtimeList from './ShowtimeList';
import type { Movie, Showtime, Theater } from '../types';

const movie: Movie = { id: 1, title: 'Film Test', genres: [], actors: [], source_url: 'https://example.com/1' };
const theater: Theater = { id: 'C1', name: 'Le Grand Action' };

function makeShowtime(id: string, time: string, version: string): Showtime {
  return {
    id,
    movie_id: 1,
    theater_id: 'C1',
    date: '2026-03-01',
    time,
    datetime_iso: `2026-03-01T${time}:00+01:00`,
    version,
    experiences: [],
    week_start: '2026-02-25',
  };
}

const showtimes = [makeShowtime('a', '14:00', 'VF'), makeShowtime('b', '20:30', 'VO')];

const showtimeButton = (time: string) => screen.getByRole('button', { name: time });

describe('ShowtimeList', () => {
  beforeEach(() => {
    // Each button gets its own position, taken from its time.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const hour = parseInt(this.textContent ?? '', 10) || 0;
      return new DOMRect(hour * 10, 0, 50, hour);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('says that there is no showtime when the list is empty', () => {
    render(<ShowtimeList showtimes={[]} movie={movie} theater={theater} />);

    expect(screen.getByText('Aucune séance disponible')).toBeInTheDocument();
  });

  it('opens the calendar menu below the clicked showtime, one at a time', () => {
    render(<ShowtimeList showtimes={showtimes} movie={movie} theater={theater} />);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    fireEvent.click(showtimeButton('14:00'));
    expect(screen.getByRole('menu')).toHaveStyle({ position: 'fixed', top: '18px', left: '140px' });

    fireEvent.click(showtimeButton('20:30'));
    expect(screen.getByRole('menu')).toHaveStyle({ position: 'fixed', top: '24px', left: '200px' });
    expect(showtimeButton('14:00')).toHaveAttribute('aria-expanded', 'false');
    expect(showtimeButton('20:30')).toHaveAttribute('aria-expanded', 'true');
  });

  it('closes the menu on a second click on its showtime', () => {
    render(<ShowtimeList showtimes={showtimes} movie={movie} theater={theater} />);

    for (let click = 0; click < 2; click++) {
      // A real click starts with a mousedown, which must not count as an outside click.
      fireEvent.mouseDown(showtimeButton('14:00'));
      fireEvent.click(showtimeButton('14:00'));
    }

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('closes the menu on a click outside', () => {
    render(<ShowtimeList showtimes={showtimes} movie={movie} theater={theater} />);
    fireEvent.click(showtimeButton('14:00'));

    fireEvent.mouseDown(document.body);

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});
