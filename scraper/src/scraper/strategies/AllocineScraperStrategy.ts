import { type DB } from '../../db/client.js';
import {
  upsertShowtimes,
  upsertWeeklyPrograms,
} from '../../db/showtime-queries.js';
import {
  upsertMovie,
  getMovie,
} from '../../db/movie-queries.js';
import {
  upsertTheater,
} from '../../db/theater-queries.js';
import { ALLOCINE_BASE_URL, isValidAllocineUrl, extractTheaterIdFromUrl, cleanTheaterUrl } from '../utils.js';
import { parseTheaterPage } from '../theater-parser.js';
import { parseShowtimesJson } from '../theater-json-parser.js';
import { parseMoviePage } from '../movie-parser.js';
import { getWeekStartForDate } from '../../utils/date.js';
import { logger } from '../../utils/logger.js';
import type { FailedMovie, Movie, TheaterConfig, WeeklyProgram, Theater, MovieShowtimeData } from '../../types/scraper.js';
import { type ProgressPublisher } from '../index.js';
import { type IScraperStrategy, type TheaterDateResult } from './IScraperStrategy.js';
import { RateLimitError, HttpError } from '../../utils/errors.js';
import { type Transport } from '../transports/transport.js';

export function shouldRefreshMovieDetails(existingMovie?: {
  duration_minutes?: number;
  director?: string;
  screenwriters?: string[];
  trailer_url?: string;
} | null): boolean {
  if (!existingMovie) {
    return true;
  }

  const needsDuration = !existingMovie.duration_minutes;
  const needsDirector = !existingMovie.director;
  const needsScreenwriters = !existingMovie.screenwriters || existingMovie.screenwriters.length === 0;
  const needsTrailerUrl = !existingMovie.trailer_url;

  return needsDuration || needsDirector || needsScreenwriters || needsTrailerUrl;
}

type MoviePageFields = Partial<Pick<Movie, 'duration_minutes' | 'director' | 'screenwriters' | 'trailer_url'>>;

function applyMovieDetails(target: Movie, source: MoviePageFields): void {
  if (source.duration_minutes) target.duration_minutes = source.duration_minutes;
  if (source.director) target.director = source.director;
  if (source.screenwriters && source.screenwriters.length > 0) {
    target.screenwriters = source.screenwriters;
  }
  if (source.trailer_url) target.trailer_url = source.trailer_url;
}

function applyExistingFallback(target: Movie, existing: Movie): void {
  target.duration_minutes = target.duration_minutes ?? existing.duration_minutes;
  target.director = target.director ?? existing.director;
  target.trailer_url = target.trailer_url ?? existing.trailer_url;
  if (!target.screenwriters || target.screenwriters.length === 0) {
    if (existing.screenwriters && existing.screenwriters.length > 0) {
      target.screenwriters = existing.screenwriters;
    }
  }
}

async function fetchAndApplyMovieDetails(movie: Movie, fetchTransport: Transport): Promise<void> {
  try {
    const url = new URL(`/film/fichefilm_gen_cfilm=${movie.id}.html`, ALLOCINE_BASE_URL);
    const { html: movieHtml } = await fetchTransport.fetchPage(url.href);
    applyMovieDetails(movie, parseMoviePage(movieHtml));
  } catch (error) {
    logger.warn('Error fetching movie page', { movieId: movie.id, error });
  }
}

async function refreshMovieDetails(
  movie: Movie,
  existingMovie: Movie | undefined,
  movieDelayMs: number,
  fetchTransport: Transport,
  delay: (ms: number) => Promise<void>,
): Promise<void> {
  await fetchAndApplyMovieDetails(movie, fetchTransport);
  await delay(movieDelayMs);
  if (existingMovie) {
    applyExistingFallback(movie, existingMovie);
  }
}

async function processMovieShowtimes(
  db: DB,
  movieData: MovieShowtimeData,
  theater: TheaterConfig,
  date: string,
  movieDelayMs: number,
  fetchTransport: Transport,
  delay: (ms: number) => Promise<void>,
  progress?: ProgressPublisher
): Promise<{ weeklyProgram: WeeklyProgram; showtimesCount: number }> {
  const movie = movieData.movie;

  await progress?.emit({ type: 'movie_started', movie_title: movie.title, movie_id: movie.id });

  const existingMovie = await getMovie(db, movie.id);

  if (shouldRefreshMovieDetails(existingMovie)) {
    logger.info('Fetching movie details', { title: movie.title, id: movie.id });
    await refreshMovieDetails(movie, existingMovie, movieDelayMs, fetchTransport, delay);
  } else if (existingMovie) {
    movie.duration_minutes = existingMovie.duration_minutes;
    movie.director = existingMovie.director;
    movie.screenwriters = existingMovie.screenwriters;
    movie.trailer_url = existingMovie.trailer_url;
  }

  await upsertMovie(db, movie);
  logger.info('Movie upserted', { title: movie.title });

  await upsertShowtimes(db, movieData.showtimes);
  logger.info('Showtimes upserted', { count: movieData.showtimes.length });

  const weeklyProgram: WeeklyProgram = {
    theater_id: theater.id,
    movie_id: movie.id,
    week_start: movieData.showtimes[0]?.week_start ?? getWeekStartForDate(date),
    is_new_this_week: movieData.is_new_this_week,
    scraped_at: new Date().toISOString(),
  };

  await progress?.emit({
    type: 'movie_completed',
    movie_title: movie.title,
    showtimes_count: movieData.showtimes.length,
  });

  return { weeklyProgram, showtimesCount: movieData.showtimes.length };
}

export class AllocineScraperStrategy implements IScraperStrategy {
  readonly sourceName = 'allocine';

  constructor(
    private readonly browserTransport: Transport,
    private readonly fetchTransport: Transport,
    private readonly delay: (ms: number) => Promise<void>,
  ) {}

  canHandleUrl(url: string): boolean {
    return isValidAllocineUrl(url);
  }

  extractTheaterId(url: string): string | null {
    return extractTheaterIdFromUrl(url);
  }

  cleanTheaterUrl(url: string): string {
    return cleanTheaterUrl(url);
  }

  async loadTheaterMetadata(
    db: DB,
    theater: TheaterConfig
  ): Promise<{ availableDates: string[]; theater: Theater }> {
    const { html, availableDates } = await this.browserTransport.fetchPage(theater.url);

    const pageData = parseTheaterPage(html, theater.id);
    const mergedTheater: Theater = {
      ...pageData.theater,
      url: theater.url,
      source: this.sourceName
    };
    await upsertTheater(db, mergedTheater);
    logger.info('Theater metadata upserted', { theater: mergedTheater.name });

    return { availableDates: availableDates ?? [], theater: mergedTheater };
  }

  async scrapeTheater(
    db: DB,
    theater: TheaterConfig,
    date: string,
    movieDelayMs: number,
    progress?: ProgressPublisher
  ): Promise<TheaterDateResult> {
    logger.info('Scraping theater for date', { theater: theater.name, id: theater.id, date });
    await progress?.emit({ type: 'date_started', date, theater_name: theater.name });

    let moviesCount = 0;
    let showtimesCount = 0;
    const failedMovies: FailedMovie[] = [];

    try {
      const url = new URL(`/_/showtimes/theater-${theater.id}/d-${date}/`, ALLOCINE_BASE_URL);
      const { html } = await this.fetchTransport.fetchPage(url.href);
      const json = JSON.parse(html) as unknown;
      const movieShowtimesData = parseShowtimesJson(json, theater.id, date);
      logger.info('Movies found for date', { count: movieShowtimesData.length, date });

      const weeklyPrograms: WeeklyProgram[] = [];

      for (const movieData of movieShowtimesData) {
        try {
          const { weeklyProgram, showtimesCount: count } = await processMovieShowtimes(
            db, movieData, theater, date, movieDelayMs, this.fetchTransport, this.delay, progress
          );
          moviesCount++;
          showtimesCount += count;
          weeklyPrograms.push(weeklyProgram);
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          const { id, title } = movieData.movie;
          logger.error('Error processing movie', { title, error });
          failedMovies.push({ movie_id: id, title, error: errorMessage });
          await progress?.emit({ type: 'movie_failed', movie_title: title, error: errorMessage });
        }
      }

      if (weeklyPrograms.length > 0) {
        await upsertWeeklyPrograms(db, weeklyPrograms);
        logger.info('Weekly programs updated', { count: weeklyPrograms.length });
      }

      logger.info('Theater date scraped', { theater: theater.name, date, movies: movieShowtimesData.length });
      await progress?.emit({ type: 'date_completed', date, movies_count: moviesCount });

      return { moviesCount, showtimesCount, moviesFound: movieShowtimesData.length, failedMovies };
    } catch (error) {
      if (error instanceof RateLimitError) {
        logger.error('Rate limit detected - stopping scrape', { theater: theater.name, date, error });
        throw error;
      }
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Error scraping theater for date', { theater: theater.name, date, error });
      throw new Error(errorMessage);
    }
  }
}
