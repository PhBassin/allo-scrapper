-- Migration 028: Partial scrape attempts (issue #1367)
-- An attempt whose date's page was fetched but where at least one movie failed
-- ends `partial`. The failed movies ([{ movie_id, title, error }]) and the
-- number of movies found on the page are kept on the attempt; both are NULL
-- when unknown (attempts recorded before this migration, or without a page).
-- This migration is idempotent - safe to run multiple times

BEGIN;

ALTER TABLE scrape_attempts
  ADD COLUMN IF NOT EXISTS failed_movies JSONB NULL,
  ADD COLUMN IF NOT EXISTS movies_found INTEGER NULL;

-- `scrape_attempts_status_check` is the name PostgreSQL gave to the inline
-- CHECK of migration 018.
ALTER TABLE scrape_attempts
  DROP CONSTRAINT IF EXISTS scrape_attempts_status_check;
ALTER TABLE scrape_attempts
  ADD CONSTRAINT scrape_attempts_status_check CHECK (
    status IN ('pending', 'success', 'partial', 'failed', 'rate_limited', 'not_attempted')
  );

COMMIT;
