-- Migration 029: Queued reports and run heartbeat (issue #1368)
-- A report whose job waits in the Redis queue is `queued`; the scraper sets it
-- `running` when it takes the job. While a run is alive it refreshes
-- `heartbeat_at`, so that a run whose scraper died can be told from a live one.
-- NULL when unknown: a queued report, or one written before this migration.
-- This migration is idempotent - safe to run multiple times

BEGIN;

ALTER TABLE scrape_reports
  ADD COLUMN IF NOT EXISTS heartbeat_at TIMESTAMPTZ NULL;

-- `scrape_reports_status_check` was named by migration 017.
ALTER TABLE scrape_reports
  DROP CONSTRAINT IF EXISTS scrape_reports_status_check;
ALTER TABLE scrape_reports
  ADD CONSTRAINT scrape_reports_status_check CHECK (
    status IN ('queued', 'running', 'success', 'partial_success', 'failed', 'rate_limited')
  );

COMMIT;
