-- Migration 031: Make Inter the factory body font (issue #1424)
-- The chosen fonts are now applied to the pages, which have always shown Inter.
-- The factory value of font_secondary was 'Roboto': applying it would change
-- the default look. The settings page could not save a font before this
-- release, so a stored 'Roboto' is the factory value, unless it was written
-- through the API or an import.
-- This migration is idempotent - safe to run multiple times: it does nothing
-- once the column default is no longer 'Roboto', so a later choice of Roboto
-- is kept.
--
-- Rollback: ALTER TABLE app_settings ALTER COLUMN font_secondary SET DEFAULT 'Roboto';

BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'app_settings'
      AND column_name = 'font_secondary'
      AND column_default LIKE '''Roboto''%'
  ) THEN
    UPDATE app_settings SET font_secondary = 'Inter' WHERE font_secondary = 'Roboto';
    ALTER TABLE app_settings ALTER COLUMN font_secondary SET DEFAULT 'Inter';
  END IF;
END $$;

COMMIT;
