-- Migration 000: Baseline schema (theaters, movies, showtimes, weekly_programs,
-- scrape_reports, pg_trgm)
-- Issue: #1375
--
-- Until v4.10 this schema lived in docker/init.sql, run by the postgres image
-- on an empty data volume only. As a migration, the app builds its whole schema
-- itself on any empty database (managed PostgreSQL, Kubernetes, CI...).
--
-- FROZEN: never edit this file. The runner checksums applied migrations; any
-- schema change goes into a new numbered migration.
--
-- It only runs on an empty database. On an existing one (showtimes exists,
-- whatever the release that created it) it does nothing: a database from
-- before v4.7.0 still has cinemas/films, which migration 023 renames, so
-- creating theaters/movies here would break that rename.

DO $$
BEGIN
  IF to_regclass('showtimes') IS NOT NULL THEN
    RAISE NOTICE 'Existing database (showtimes exists), skipping baseline';
    RETURN;
  END IF;

  -- Enable pg_trgm extension for fuzzy text search
  CREATE EXTENSION IF NOT EXISTS pg_trgm;

  -- Table: theaters
  CREATE TABLE IF NOT EXISTS theaters (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    address TEXT,
    postal_code TEXT,
    city TEXT,
    image_url TEXT,
    url TEXT,
    source TEXT DEFAULT 'allocine'
  );

  -- Table: movies
  CREATE TABLE IF NOT EXISTS movies (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    original_title TEXT,
    poster_url TEXT,
    duration_minutes INTEGER,
    release_date TEXT,
    rerelease_date TEXT,
    genres TEXT, -- JSON array
    nationality TEXT,
    director TEXT,
    screenwriters TEXT, -- JSON array
    actors TEXT, -- JSON array
    synopsis TEXT,
    certificate TEXT,
    press_rating REAL,
    audience_rating REAL,
    source_url TEXT NOT NULL,
    trailer_url TEXT
  );

  -- Index for movies title (trigram similarity for fuzzy search)
  CREATE INDEX IF NOT EXISTS idx_movies_title_trgm ON movies USING gin(title gin_trgm_ops);

  -- Table: showtimes
  CREATE TABLE IF NOT EXISTS showtimes (
    id TEXT PRIMARY KEY,
    movie_id INTEGER NOT NULL,
    theater_id TEXT NOT NULL,
    date TEXT NOT NULL,
    time TEXT NOT NULL,
    datetime_iso TEXT NOT NULL,
    version TEXT,
    format TEXT,
    experiences TEXT, -- JSON array
    week_start TEXT NOT NULL,
    FOREIGN KEY (movie_id) REFERENCES movies(id),
    FOREIGN KEY (theater_id) REFERENCES theaters(id) ON DELETE CASCADE
  );

  -- Indexes for showtimes
  CREATE INDEX IF NOT EXISTS idx_showtimes_theater_date ON showtimes(theater_id, date);
  CREATE INDEX IF NOT EXISTS idx_showtimes_movie_date ON showtimes(movie_id, date);
  CREATE INDEX IF NOT EXISTS idx_showtimes_week ON showtimes(week_start);

  -- Table: weekly_programs
  CREATE TABLE IF NOT EXISTS weekly_programs (
    id SERIAL PRIMARY KEY,
    theater_id TEXT NOT NULL,
    movie_id INTEGER NOT NULL,
    week_start TEXT NOT NULL,
    is_new_this_week INTEGER NOT NULL DEFAULT 0,
    scraped_at TEXT NOT NULL,
    FOREIGN KEY (theater_id) REFERENCES theaters(id) ON DELETE CASCADE,
    FOREIGN KEY (movie_id) REFERENCES movies(id),
    UNIQUE(theater_id, movie_id, week_start)
  );

  -- Index for weekly_programs
  CREATE INDEX IF NOT EXISTS idx_weekly_programs_week ON weekly_programs(week_start);

  -- Table: scrape_reports
  CREATE TABLE IF NOT EXISTS scrape_reports (
    id SERIAL PRIMARY KEY,
    started_at TIMESTAMPTZ NOT NULL,
    completed_at TIMESTAMPTZ,
    status TEXT NOT NULL, -- 'running', 'success', 'partial_success', 'failed'
    trigger_type TEXT NOT NULL, -- 'manual', 'cron'
    total_theaters INTEGER,
    successful_theaters INTEGER,
    failed_theaters INTEGER,
    total_movies_scraped INTEGER,
    total_showtimes_scraped INTEGER,
    errors JSONB, -- Array of error objects
    progress_log JSONB -- Array of progress events
  );

  -- Indexes for scrape_reports
  CREATE INDEX IF NOT EXISTS idx_scrape_reports_started_at ON scrape_reports(started_at DESC);
  CREATE INDEX IF NOT EXISTS idx_scrape_reports_status ON scrape_reports(status);

  -- users and the default admin come from migrations 003 and 007.
END $$;
