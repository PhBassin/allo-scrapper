/**
 * Seeds the database of the e2e stack (docker-compose.e2e.yml) with what the
 * Playwright specs expect: the `admin` / `admin` account, permissive rate
 * limits, and a fixed set of theaters, movies, showtimes and scrape reports.
 *
 * `npm run e2e:stack:up` runs it. It lives outside `src/`, so that it is not
 * compiled into the production image, and it refuses any database whose name
 * does not end with `_e2e` (production uses `ics`).
 */
import { pathToFileURL } from 'node:url';
import type { DB } from '../src/db/index.js';
import { upsertMovie } from '../src/db/movie-queries.js';
import { getValidationConstraints } from '../src/db/rate-limit-queries.js';
import { upsertShowtimes, upsertWeeklyPrograms } from '../src/db/showtime-queries.js';
import { getUserByUsername, updateUserPassword } from '../src/db/user-queries.js';
import type { Movie, Showtime, TheaterConfig, WeeklyProgram } from '../src/types/scraper.js';
import { getTodayDate } from '../src/utils/date.js';
import { hashPassword } from '../src/utils/password.js';

const ADMIN_USERNAME = 'admin';
const ADMIN_PASSWORD = 'admin';
const SHOWTIME_DAYS = 7;
/** More than one page of the reports list (20 per page). */
const REPORT_COUNT = 25;

type FixtureTheater = TheaterConfig & { address: string; postal_code: string; city: string };

// The ids have the shape the specs expect (C + 4 digits). The URLs are needed: a
// database without any theater URL gets the default theaters at the next server start.
const THEATERS: FixtureTheater[] = [
  { id: 'C9001', name: 'Fixture Palace', address: '1 rue du Test', postal_code: '75001', city: 'Paris' },
  { id: 'C9002', name: 'Fixture Rialto', address: '2 rue du Test', postal_code: '75002', city: 'Paris' },
  { id: 'C9003', name: 'Fixture Lumière', address: '3 rue du Test', postal_code: '69001', city: 'Lyon' },
].map((theater) => ({ ...theater, url: `https://www.allocine.fr/seance/salle_gen_csalle=${theater.id}.html` }));

// The specs search for "Matrix", "mar", "mat" and "the". No poster: it would need the network.
const MOVIES: Movie[] = [
  { id: 990001, title: 'Matrix', original_title: 'The Matrix', duration_minutes: 136, genres: ['Science-fiction'], director: 'Réalisatrice Une' },
  { id: 990002, title: 'La Marche du test', duration_minutes: 95, genres: ['Drame'], director: 'Réalisateur Deux' },
  { id: 990003, title: 'Le Jardin déterministe', original_title: 'The Deterministic Garden', duration_minutes: 108, genres: ['Comédie'], director: 'Réalisatrice Trois' },
  { id: 990004, title: 'Matin rouge', duration_minutes: 87, genres: ['Thriller'], director: 'Réalisateur Quatre' },
].map((movie) => ({
  ...movie,
  release_date: '2026-01-07',
  actors: ['Actrice Test', 'Acteur Test'],
  synopsis: `Synopsis de « ${movie.title} », film de test.`,
  press_rating: 3.5,
  audience_rating: 4,
  source_url: `https://www.allocine.fr/film/fichefilm_gen_cfilm=${movie.id}.html`,
}));

const SCREENINGS = [
  { time: '14:00', version: 'VF' },
  { time: '20:30', version: 'VO' },
];

const SHOWTIMES_PER_THEATER_AND_DAY = MOVIES.length * SCREENINGS.length;

function addDays(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

/** `date` and the days after it: the seven days one scrape covers. */
function scrapedDates(date: string): string[] {
  return Array.from({ length: SHOWTIME_DAYS }, (_, day) => addDays(date, day));
}

/** The Wednesday that starts the program week of `date`. */
function weekStartOf(date: string): string {
  const wednesday = 3;
  const dayOfWeek = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((dayOfWeek - wednesday + 7) % 7));
}

/** `tx` is one connection in a transaction, so what is checked here is what gets written. */
async function assertE2eDatabase(tx: Pick<DB, 'query'>): Promise<void> {
  const { rows } = await tx.query<{ name: string }>('SELECT current_database() AS name');
  const name = rows[0]?.name;
  if (!name?.endsWith('_e2e')) {
    throw new Error(
      `The e2e seed sets the password "${ADMIN_PASSWORD}" and deletes data: it only runs on a database ` +
      `whose name ends with "_e2e", not on "${name}"`,
    );
  }
}

async function seedAdminPassword(tx: DB): Promise<void> {
  const admin = await getUserByUsername(tx, ADMIN_USERNAME);
  if (!admin) throw new Error(`The database has no "${ADMIN_USERNAME}" user: start the server once first`);
  await updateUserPassword(tx, admin.id, await hashPassword(ADMIN_PASSWORD));
}

/** The server reads this row at startup, then every 60 seconds. */
async function seedRateLimits(tx: DB): Promise<void> {
  const limits = getValidationConstraints();
  await tx.query(
    `UPDATE rate_limit_configs SET
       window_ms = $1, general_max = $2, auth_max = $3, register_max = $4, register_window_ms = $5,
       protected_max = $6, scraper_max = $7, public_max = $8, health_max = $9, updated_at = NOW()
     WHERE id = 1`,
    [
      limits.windowMs.min, limits.generalMax.max, limits.authMax.max, limits.registerMax.max,
      limits.registerWindowMs.min, limits.protectedMax.max, limits.scraperMax.max, limits.publicMax.max,
      limits.healthMax.max,
    ],
  );
}

async function seedPrograms(tx: DB, today: string): Promise<void> {
  const dates = scrapedDates(today);
  const scraped_at = `${today}T06:00:00Z`;

  for (const theater of THEATERS) {
    await tx.query(
      'INSERT INTO theaters (id, name, address, postal_code, city, url) VALUES ($1, $2, $3, $4, $5, $6)',
      [theater.id, theater.name, theater.address, theater.postal_code, theater.city, theater.url],
    );
  }
  for (const movie of MOVIES) await upsertMovie(tx, movie);

  const showtimes: Showtime[] = [];
  const programs: WeeklyProgram[] = [];
  for (const { id: theater_id } of THEATERS) {
    for (const { id: movie_id } of MOVIES) {
      for (const week_start of new Set(dates.map(weekStartOf))) {
        programs.push({ theater_id, movie_id, week_start, is_new_this_week: false, scraped_at });
      }
      for (const date of dates) {
        for (const { time, version } of SCREENINGS) {
          showtimes.push({
            // Same id as the scraper's (migration 022)
            id: `${theater_id}_${movie_id}_${date}_${time}_${version}_`,
            theater_id,
            movie_id,
            date,
            time,
            datetime_iso: `${date}T${time}:00`,
            version,
            experiences: [],
            week_start: weekStartOf(date),
          });
        }
      }
    }
  }
  await upsertShowtimes(tx, showtimes);
  await upsertWeeklyPrograms(tx, programs);
}

/** One finished daily report per past day. The latest is partial: its last theater failed. */
async function seedReports(tx: DB, today: string): Promise<void> {
  const theaterIds = THEATERS.map((theater) => theater.id);
  const failedTheater = THEATERS[THEATERS.length - 1];

  for (let daysAgo = REPORT_COUNT; daysAgo >= 1; daysAgo--) {
    const failed = daysAgo === 1 ? [failedTheater] : [];
    const succeededCount = THEATERS.length - failed.length;
    const day = addDays(today, -daysAgo);
    const startedAt = `${day}T06:00:00Z`;
    const completedAt = `${day}T06:05:00Z`;

    const { rows } = await tx.query<{ id: number }>(
      `INSERT INTO scrape_reports (
         started_at, completed_at, heartbeat_at, status, trigger_type, total_theaters, successful_theaters,
         failed_theaters, total_movies_scraped, total_showtimes_scraped, errors, progress_log
       ) VALUES ($1, $2, $2, $3, 'cron', $4, $5, $6, $7, $8, $9, '[]')
       RETURNING id`,
      [
        startedAt,
        completedAt,
        failed.length > 0 ? 'partial_success' : 'success',
        THEATERS.length,
        succeededCount,
        failed.length,
        MOVIES.length,
        succeededCount * SHOWTIME_DAYS * SHOWTIMES_PER_THEATER_AND_DAY,
        JSON.stringify(failed.map((theater) => ({ theater_name: theater.name, theater_id: theater.id, error: 'Fixture error' }))),
      ],
    );

    await tx.query(
      `INSERT INTO scrape_attempts (
         report_id, theater_id, date, status, error_type, error_message, movies_scraped, showtimes_scraped, attempted_at
       )
       SELECT $1, theater_id, date,
              CASE WHEN failed THEN 'failed' ELSE 'success' END,
              CASE WHEN failed THEN 'network' END,
              CASE WHEN failed THEN 'Fixture error' END,
              CASE WHEN failed THEN 0 ELSE $5::int END,
              CASE WHEN failed THEN 0 ELSE $6::int END,
              $7
       FROM unnest($2::text[]) AS theater_id
       CROSS JOIN unnest($3::text[]) AS date
       CROSS JOIN LATERAL (SELECT theater_id = ANY($4::text[]) AS failed) AS outcome`,
      [
        rows[0].id, theaterIds, scrapedDates(day), failed.map((theater) => theater.id),
        MOVIES.length, SHOWTIMES_PER_THEATER_AND_DAY, startedAt,
      ],
    );
  }
}

/** All or nothing, and repeatable: the theaters, movies, showtimes and reports already there are replaced. */
export async function seedE2e(db: DB, today: string = getTodayDate()): Promise<void> {
  await db.transaction(async (client) => {
    // The query helpers take the pool, but only call `query`
    const tx = client as unknown as DB;
    await assertE2eDatabase(tx);
    await seedAdminPassword(tx);
    await seedRateLimits(tx);
    await tx.query(
      `TRUNCATE theaters, movies, showtimes, weekly_programs, scrape_reports, scrape_attempts RESTART IDENTITY`,
    );
    await seedPrograms(tx, today);
    await seedReports(tx, today);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Imported here only: it opens the connection pool from the POSTGRES_* variables
  const { db } = await import('../src/db/internal/client.js');
  try {
    await seedE2e(db);
    console.log(`Seeded ${THEATERS.length} theaters, ${MOVIES.length} movies and ${REPORT_COUNT} scrape reports`);
  } finally {
    await db.end();
  }
}
