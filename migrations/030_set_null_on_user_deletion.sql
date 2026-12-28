-- Migration 030: Let a user be deleted without losing what they changed (issue #1411)
-- Five foreign keys to users(id) had no ON DELETE rule, so deleting a user who
-- had created or changed a schedule, the settings or the rate limits failed.
-- They become ON DELETE SET NULL: the rows stay, without the user's id. The
-- rate limit history keeps the name and the role, stored in its own columns.
-- The keys are looked up by table and column, not by name.
-- The other keys to users are left alone (refresh_tokens stays CASCADE).
-- This migration is idempotent - safe to run multiple times
--
-- Rollback: recreate the five keys without ON DELETE SET NULL. Restoring
-- NOT NULL on changed_by is only possible while no row has a NULL there.

BEGIN;

ALTER TABLE rate_limit_audit_log ALTER COLUMN changed_by DROP NOT NULL;

DO $$
DECLARE
  fk RECORD;
BEGIN
  FOR fk IN
    SELECT c.conrelid::regclass AS table_name, c.conname, a.attname
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f'
      AND c.confrelid = 'users'::regclass
      AND cardinality(c.conkey) = 1
      AND c.confdeltype <> 'n'
      AND (c.conrelid, a.attname) IN (
        ('app_settings'::regclass, 'updated_by'),
        ('scrape_schedules'::regclass, 'created_by'),
        ('scrape_schedules'::regclass, 'updated_by'),
        ('rate_limit_configs'::regclass, 'updated_by'),
        ('rate_limit_audit_log'::regclass, 'changed_by')
      )
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.table_name, fk.conname);
    EXECUTE format(
      'ALTER TABLE %s ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES users(id) ON DELETE SET NULL',
      fk.table_name, fk.conname, fk.attname
    );
  END LOOP;
END $$;

COMMIT;
