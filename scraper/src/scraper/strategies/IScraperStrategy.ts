import { type DB } from '../../db/client.js';
import { type FailedMovie, type Theater, type TheaterConfig } from '../../types/scraper.js';
import { type ProgressPublisher } from '../index.js';

/** What scraping one theater's date gave, once its page was fetched. */
export interface TheaterDateResult {
  /** Movies saved with their showtimes. */
  moviesCount: number;
  showtimesCount: number;
  /**
   * Movies the parser kept from the page: `moviesCount` plus the failed ones.
   * A movie without a readable id or without any showtime is left out before
   * this count, so it is not a failed movie either.
   */
  moviesFound: number;
  failedMovies: FailedMovie[];
}

export interface IScraperStrategy {
  readonly sourceName: string; // e.g., 'allocine'
  
  // URL matching and manipulation
  canHandleUrl(url: string): boolean;
  extractTheaterId(url: string): string | null;
  cleanTheaterUrl(url: string): string;

  // Core scraping actions
  loadTheaterMetadata(db: DB, theater: TheaterConfig): Promise<{ availableDates: string[]; theater: Theater }>;
  /**
   * Scrapes one date of a theater. A movie that fails is reported in
   * `failedMovies` and does not stop the others; rejects only when the date
   * as a whole fails (page not fetched or not readable, rate limit).
   */
  scrapeTheater(db: DB, theater: TheaterConfig, date: string, movieDelayMs: number, progress?: ProgressPublisher): Promise<TheaterDateResult>;
}
