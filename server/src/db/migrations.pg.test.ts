/**
 * Behaviour tests for the migration runner against a real PostgreSQL.
 *
 * They run only when SERVER_TEST_DATABASE_URL points at a server where the
 * test may create and drop databases. CI sets it and starts a postgres service
 * (.github/workflows/ci.yml). Locally, for example:
 *
 *   docker run -d --rm --name pg-test -e POSTGRES_PASSWORD=x -p 55432:5432 postgres:15-alpine
 *   SERVER_TEST_DATABASE_URL=postgres://postgres:x@localhost:55432/postgres \
 *     npx vitest run src/db/migrations.pg.test.ts
 *
 * Each test works in its own throwaway database, dropped afterwards: the
 * migrations look tables up by name in information_schema and install a
 * database-wide extension, so a schema per test would not isolate them.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import pg from 'pg';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import type { DB } from './index.js';
import { dropTestDatabase } from '../test-utils/pg-database.js';
import { UserService } from '../services/user-service.js';
import { getRateLimitAuditLog } from './rate-limit-queries.js';
import { resetSettings } from './settings-queries.js';
import { getAllSchedules, getScheduleById, updateSchedule } from './schedule-queries.js';
import { applyMigration, createSchemaTable, MIGRATION_LOCK_KEY, runMigrations } from './migrations.js';

const databaseUrl = process.env.SERVER_TEST_DATABASE_URL;
const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../migrations');
const BASELINE = '000_baseline.sql';

describe.skipIf(!databaseUrl)('migration runner (PostgreSQL)', () => {
  let admin: pg.Client;
  const created: { name: string; clients: pg.Client[] }[] = [];

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
  });

  afterEach(async () => {
    // Each database is dropped even when a step for another one fails, so a
    // broken connection never leaves throwaway databases behind.
    const errors: unknown[] = [];
    for (const { name, clients } of created.splice(0)) {
      await dropTestDatabase(admin, name, clients).catch((error: unknown) => errors.push(error));
    }
    if (errors.length > 0) throw errors[0];
  });

  afterAll(async () => {
    await admin?.end();
  });

  async function emptyDatabase(): Promise<{ client: pg.Client; db: DB; connect: () => Promise<DB>; url: string }> {
    const name = `test_migrations_${process.pid}_${Date.now()}_${created.length}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const entry = { name, clients: [] as pg.Client[] };
    created.push(entry);
    const url = new URL(databaseUrl!);
    url.pathname = `/${name}`;
    // Another connection to the same database, as a second server replica has.
    async function connect(): Promise<DB> {
      const client = new pg.Client({ connectionString: url.toString() });
      entry.clients.push(client);
      await client.connect();
      return { query: (text: string, params?: unknown[]) => client.query(text, params) } as unknown as DB;
    }
    const db = await connect();
    return { client: entry.clients[0], db, connect, url: url.toString() };
  }

  async function migrationFiles(): Promise<string[]> {
    return (await fs.readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
  }

  async function tables(client: pg.Client): Promise<string[]> {
    const result = await client.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`
    );
    return result.rows.map((r) => r.table_name);
  }

  async function schemaSnapshot(client: pg.Client) {
    const columns = await client.query(`
      SELECT table_name, column_name, data_type, column_default, is_nullable
      FROM information_schema.columns WHERE table_schema = 'public'
      ORDER BY table_name, column_name`);
    const indexes = await client.query(`
      SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
      ORDER BY indexname`);
    const constraints = await client.query(`
      SELECT conrelid::regclass::text AS table_name, conname, pg_get_constraintdef(oid) AS def
      FROM pg_constraint WHERE connamespace = 'public'::regnamespace
      ORDER BY table_name, conname`);
    return { columns: columns.rows, indexes: indexes.rows, constraints: constraints.rows };
  }

  it('builds the whole schema on an empty database', async () => {
    const { client, db } = await emptyDatabase();

    await runMigrations(db);

    const applied = await client.query('SELECT version FROM schema_migrations ORDER BY version');
    expect(applied.rows.map((r) => r.version)).toEqual(await migrationFiles());
    expect(await tables(client)).toEqual(
      expect.arrayContaining(['theaters', 'movies', 'showtimes', 'weekly_programs', 'scrape_reports', 'users', 'roles'])
    );
    const extension = await client.query(`SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'`);
    expect(extension.rowCount).toBe(1);
    const admins = await client.query(
      `SELECT u.username FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'admin'`
    );
    expect(admins.rows).toEqual([{ username: 'admin' }]);
  });

  it('applies the baseline as a no-op on a database initialized by a previous release', async () => {
    const { client, db } = await emptyDatabase();
    // A previous release: the base schema came from docker/init.sql (the
    // baseline's content), run by the postgres image, then 001+ by the runner.
    await client.query(await fs.readFile(path.join(migrationsDir, BASELINE), 'utf8'));
    await createSchemaTable(db);
    for (const file of (await migrationFiles()).filter((f) => f !== BASELINE)) {
      await applyMigration(db, file);
    }
    await client.query(`INSERT INTO theaters (id, name, url) VALUES ('C0072', 'Le Grand Rex', 'https://example.com/c0072')`);
    await client.query(`INSERT INTO movies (id, title, source_url) VALUES (1, 'Film', 'https://example.com/m1')`);
    await client.query(`
      INSERT INTO showtimes (id, movie_id, theater_id, date, time, datetime_iso, version, format, week_start)
      VALUES ('s1', 1, 'C0072', '2026-12-02', '20:00', '2026-12-02T20:00', 'VF', '2D', '2026-12-02')`);
    const schemaBefore = await schemaSnapshot(client);
    const dataBefore = await client.query('SELECT * FROM showtimes JOIN theaters ON theaters.id = theater_id');

    await runMigrations(db);

    const applied = await client.query('SELECT version FROM schema_migrations ORDER BY version');
    expect(applied.rows.map((r) => r.version)).toEqual(await migrationFiles());
    expect(await schemaSnapshot(client)).toEqual(schemaBefore);
    const dataAfter = await client.query('SELECT * FROM showtimes JOIN theaters ON theaters.id = theater_id');
    expect(dataAfter.rows).toEqual(dataBefore.rows);
  });

  it('leaves a database that predates the theater/movie rename to migration 023', async () => {
    const { client, db } = await emptyDatabase();
    // Before v4.7.0 the base tables were cinemas/films with cinema_id/film_id.
    await client.query(`CREATE TABLE cinemas (id TEXT PRIMARY KEY, name TEXT NOT NULL)`);
    await client.query(`
      CREATE TABLE showtimes (
        id TEXT PRIMARY KEY, film_id INTEGER NOT NULL,
        cinema_id TEXT NOT NULL REFERENCES cinemas(id), date TEXT NOT NULL)`);

    await createSchemaTable(db);
    await applyMigration(db, BASELINE);

    expect(await tables(client)).toEqual(['cinemas', 'schema_migrations', 'showtimes']);
  });

  it('applies each migration once when two replicas start together', async () => {
    const { client, db, connect } = await emptyDatabase();
    const secondReplica = await connect();

    await Promise.all([runMigrations(db), runMigrations(secondReplica)]);

    const applied = await client.query('SELECT version FROM schema_migrations ORDER BY version');
    expect(applied.rows.map((r) => r.version)).toEqual(await migrationFiles());
    const users = await client.query('SELECT username FROM users');
    expect(users.rows).toEqual([{ username: 'admin' }]);
  });

  it('frees the lock and the session when a migration fails inside its own transaction', async () => {
    const { client, db, connect } = await emptyDatabase();
    // The baseline fails after its own BEGIN, as a real migration file would,
    // leaving the session in an aborted transaction.
    const failing = {
      query: (text: string, params?: unknown[]) =>
        text.startsWith('-- Migration 000')
          ? db.query('BEGIN; SELECT 1/0; COMMIT;')
          : db.query(text, params as never),
    } as unknown as DB;

    await expect(runMigrations(failing)).rejects.toThrow('division by zero');

    // Same session: usable again (no aborted transaction left).
    await expect(client.query('SELECT 1')).resolves.toBeDefined();
    // Another session: the lock is free.
    const other = await connect();
    const lock = await other.query('SELECT pg_try_advisory_lock($1) AS locked', [MIGRATION_LOCK_KEY]);
    expect(lock.rows[0].locked).toBe(true);
  });

  describe('028: partial attempts', () => {
    const MIGRATION = '028_partial_scrape_attempts.sql';

    async function insertAttempt(client: pg.Client, date: string, status: string) {
      await client.query(
        `INSERT INTO scrape_attempts (report_id, theater_id, date, status, movies_scraped)
         VALUES ((SELECT id FROM scrape_reports), 'C0072', $1, $2, 6)`,
        [date, status]
      );
    }

    async function statusChecks(client: pg.Client): Promise<string[]> {
      const result = await client.query(`
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'scrape_attempts'::regclass AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%status%'`);
      return result.rows.map((r) => r.conname);
    }

    /** A database at migration 027, with one report and its attempts. */
    async function databaseAt027() {
      const { client, db } = await emptyDatabase();
      await createSchemaTable(db);
      for (const file of (await migrationFiles()).filter((f) => f < '028')) {
        await applyMigration(db, file);
      }
      await client.query(`INSERT INTO theaters (id, name, url) VALUES ('C0072', 'Le Grand Rex', 'https://example.com/c0072')`);
      await client.query(`INSERT INTO scrape_reports (started_at, status, trigger_type) VALUES (NOW(), 'success', 'manual')`);
      await insertAttempt(client, '2026-12-01', 'success');
      await insertAttempt(client, '2026-12-02', 'failed');
      return { client, db };
    }

    it('keeps the attempts of a database at 027 and lets them be partial', async () => {
      const { client, db } = await databaseAt027();
      const before = await client.query('SELECT * FROM scrape_attempts ORDER BY id');

      await runMigrations(db);

      const after = await client.query('SELECT * FROM scrape_attempts ORDER BY id');
      expect(after.rows).toEqual(before.rows.map((r) => ({ ...r, failed_movies: null, movies_found: null })));
      await insertAttempt(client, '2026-12-03', 'partial');
      await expect(insertAttempt(client, '2026-12-04', 'mystery')).rejects.toThrow(/check constraint/);
      expect(await statusChecks(client)).toEqual(['scrape_attempts_status_check']);
    });

    it('re-applies as a no-op, partial attempts included', async () => {
      const { client, db } = await databaseAt027();
      await runMigrations(db);
      await insertAttempt(client, '2026-12-03', 'partial');
      const schemaBefore = await schemaSnapshot(client);
      const dataBefore = await client.query('SELECT * FROM scrape_attempts ORDER BY id');

      await client.query(await fs.readFile(path.join(migrationsDir, MIGRATION), 'utf8'));

      expect(await schemaSnapshot(client)).toEqual(schemaBefore);
      const dataAfter = await client.query('SELECT * FROM scrape_attempts ORDER BY id');
      expect(dataAfter.rows).toEqual(dataBefore.rows);
    });
  });

  describe('029: queued reports and heartbeat', () => {
    const MIGRATION = '029_queued_reports_and_heartbeat.sql';

    async function insertReport(client: pg.Client, status: string) {
      await client.query(
        `INSERT INTO scrape_reports (started_at, status, trigger_type, errors) VALUES (NOW(), $1, 'manual', '[]')`,
        [status]
      );
    }

    async function statusChecks(client: pg.Client): Promise<string[]> {
      const result = await client.query(`
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'scrape_reports'::regclass AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%status%'`);
      return result.rows.map((r) => r.conname);
    }

    async function heartbeatColumn(client: pg.Client) {
      const result = await client.query(`
        SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_name = 'scrape_reports' AND column_name = 'heartbeat_at'`);
      return result.rows;
    }

    async function expectQueuedSchema(client: pg.Client) {
      expect(await heartbeatColumn(client)).toEqual([
        { data_type: 'timestamp with time zone', is_nullable: 'YES', column_default: null },
      ]);
      expect(await statusChecks(client)).toEqual(['scrape_reports_status_check']);
      for (const status of ['queued', 'running', 'success', 'partial_success', 'failed', 'rate_limited']) {
        await insertReport(client, status);
      }
      await expect(insertReport(client, 'mystery')).rejects.toThrow(/check constraint/);
    }

    /** A database at migration 028, with one finished and one running report. */
    async function databaseAt028() {
      const { client, db } = await emptyDatabase();
      await createSchemaTable(db);
      for (const file of (await migrationFiles()).filter((f) => f < '029')) {
        await applyMigration(db, file);
      }
      await insertReport(client, 'success');
      await insertReport(client, 'running');
      return { client, db };
    }

    it('accepts queued reports on a fresh database', async () => {
      const { client, db } = await emptyDatabase();

      await runMigrations(db);

      await expectQueuedSchema(client);
    });

    it('keeps the reports of a database at 028 and lets them be queued', async () => {
      const { client, db } = await databaseAt028();
      const before = await client.query('SELECT * FROM scrape_reports ORDER BY id');

      await runMigrations(db);

      const after = await client.query('SELECT * FROM scrape_reports ORDER BY id');
      expect(after.rows).toEqual(before.rows.map((r) => ({ ...r, heartbeat_at: null })));
      await expectQueuedSchema(client);
    });

    it('re-applies as a no-op, queued reports and heartbeats included', async () => {
      const { client, db } = await databaseAt028();
      await runMigrations(db);
      await insertReport(client, 'queued');
      await client.query(`UPDATE scrape_reports SET heartbeat_at = NOW() WHERE status = 'running'`);
      const schemaBefore = await schemaSnapshot(client);
      const dataBefore = await client.query('SELECT * FROM scrape_reports ORDER BY id');

      await client.query(await fs.readFile(path.join(migrationsDir, MIGRATION), 'utf8'));

      expect(await schemaSnapshot(client)).toEqual(schemaBefore);
      const dataAfter = await client.query('SELECT * FROM scrape_reports ORDER BY id');
      expect(dataAfter.rows).toEqual(dataBefore.rows);
    });
  });

  describe('031: factory body font', () => {
    const MIGRATION = '031_default_body_font_inter.sql';

    async function fonts(client: pg.Client) {
      const result = await client.query('SELECT font_primary, font_secondary FROM app_settings');
      return result.rows;
    }

    async function fontDefaults(client: pg.Client) {
      const result = await client.query(`
        SELECT column_default FROM information_schema.columns
        WHERE table_name = 'app_settings' AND column_name IN ('font_primary', 'font_secondary')
        ORDER BY column_name`);
      return result.rows.map((r) => r.column_default);
    }

    async function databaseAt030() {
      const { client, db } = await emptyDatabase();
      await createSchemaTable(db);
      for (const file of (await migrationFiles()).filter((f) => f < '031')) {
        await applyMigration(db, file);
      }
      return { client, db };
    }

    it('gives a fresh database Inter for the headings and the text', async () => {
      const { client, db } = await emptyDatabase();

      await runMigrations(db);

      expect(await fonts(client)).toEqual([{ font_primary: 'Inter', font_secondary: 'Inter' }]);
      expect(await fontDefaults(client)).toEqual([`'Inter'::text`, `'Inter'::text`]);
    });

    it('replaces the stored Roboto of a database at 030, and nothing else', async () => {
      const { client, db } = await databaseAt030();
      const { rows: [before] } = await client.query('SELECT * FROM app_settings');
      expect(before.font_secondary).toBe('Roboto');

      await runMigrations(db);

      const after = await client.query('SELECT * FROM app_settings');
      expect(after.rows).toEqual([{ ...before, font_secondary: 'Inter' }]);
    });

    it('keeps another body font, and a Roboto heading font', async () => {
      const { client, db } = await databaseAt030();
      await client.query(`UPDATE app_settings SET font_primary = 'Roboto', font_secondary = 'Lato'`);

      await runMigrations(db);

      expect(await fonts(client)).toEqual([{ font_primary: 'Roboto', font_secondary: 'Lato' }]);
    });

    it('re-applies as a no-op, a later choice of Roboto included', async () => {
      const { client, db } = await databaseAt030();
      await runMigrations(db);
      await client.query(`UPDATE app_settings SET font_secondary = 'Roboto'`);
      const schemaBefore = await schemaSnapshot(client);

      await client.query(await fs.readFile(path.join(migrationsDir, MIGRATION), 'utf8'));

      expect(await schemaSnapshot(client)).toEqual(schemaBefore);
      expect(await fonts(client)).toEqual([{ font_primary: 'Inter', font_secondary: 'Roboto' }]);
    });

    it('resets the settings to Inter', async () => {
      const { client, db } = await emptyDatabase();
      await runMigrations(db);
      await client.query(`UPDATE app_settings SET font_primary = 'Lora', font_secondary = 'Karla'`);

      await resetSettings(db, 1);

      expect(await fonts(client)).toEqual([{ font_primary: 'Inter', font_secondary: 'Inter' }]);
    });
  });

  describe('030: user deletion', () => {
    const MIGRATION = '030_set_null_on_user_deletion.sql';
    const SET_NULL_COLUMNS = [
      'app_settings.updated_by',
      'rate_limit_audit_log.changed_by',
      'rate_limit_configs.updated_by',
      'scrape_schedules.created_by',
      'scrape_schedules.updated_by',
    ];
    const admin = { id: 1, username: 'admin' };

    /** The foreign keys to users, as `table.column` -> ON DELETE rule. */
    async function keysToUsers(client: pg.Client): Promise<Record<string, string>> {
      const result = await client.query(`
        SELECT c.conrelid::regclass || '.' || a.attname AS key, c.confdeltype
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass`);
      const rules: Record<string, string> = { a: 'NO ACTION', c: 'CASCADE', n: 'SET NULL' };
      return Object.fromEntries(result.rows.map((r) => [r.key, rules[r.confdeltype]]));
    }

    /** What a user leaves behind: a schedule, the settings, the limits and their history. */
    async function linkedUser(client: pg.Client): Promise<number> {
      const { rows: [{ id }] } = await client.query(`
        INSERT INTO users (username, password_hash, role_id)
        VALUES ('alice', 'x', (SELECT id FROM roles WHERE name = 'operator')) RETURNING id`);
      await client.query(
        `INSERT INTO scrape_schedules (name, cron_expression, target_theaters, created_by, updated_by)
         VALUES ('Nightly', '0 3 * * *', '["C0072"]', $1, $1)`, [id]);
      await client.query('UPDATE app_settings SET updated_by = $1', [id]);
      await client.query('UPDATE rate_limit_configs SET updated_by = $1, general_max = 150', [id]);
      await client.query(
        `INSERT INTO rate_limit_audit_log (changed_by, changed_by_username, changed_by_role, field_name, old_value, new_value)
         VALUES ($1, 'alice', 'operator', 'general_max', '100', '150')`, [id]);
      await client.query(
        `INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, 'h', NOW() + INTERVAL '1 day')`, [id]);
      return id;
    }

    async function linkedRows(client: pg.Client) {
      const rows = async (sql: string) => (await client.query(sql)).rows;
      return {
        schedules: await rows('SELECT * FROM scrape_schedules ORDER BY id'),
        settings: await rows('SELECT * FROM app_settings'),
        limits: await rows('SELECT * FROM rate_limit_configs'),
        history: await rows('SELECT * FROM rate_limit_audit_log ORDER BY id'),
      };
    }

    /** A database at migration 029 with a user linked to every column. */
    async function databaseAt029() {
      const { client, db } = await emptyDatabase();
      await createSchemaTable(db);
      for (const file of (await migrationFiles()).filter((f) => f < '030')) {
        await applyMigration(db, file);
      }
      return { client, db, userId: await linkedUser(client) };
    }

    it('changes the five keys that blocked a deletion, and only them', async () => {
      const { client, db } = await databaseAt029();
      const before = await keysToUsers(client);
      expect(Object.keys(before).filter((key) => before[key] === 'NO ACTION').sort()).toEqual(SET_NULL_COLUMNS);

      await runMigrations(db);

      expect(await keysToUsers(client)).toEqual({
        ...before,
        ...Object.fromEntries(SET_NULL_COLUMNS.map((key) => [key, 'SET NULL'])),
      });
      expect(before['refresh_tokens.user_id']).toBe('CASCADE');
    });

    it('finds the keys whatever their names', async () => {
      const { client, db } = await databaseAt029();
      await client.query('ALTER TABLE scrape_schedules RENAME CONSTRAINT scrape_schedules_created_by_fkey TO old_name');

      await runMigrations(db);

      expect((await keysToUsers(client))['scrape_schedules.created_by']).toBe('SET NULL');
    });

    it('keeps the data of a database at 029', async () => {
      const { client, db } = await databaseAt029();
      const before = await linkedRows(client);

      // 030 alone: a later migration changes the settings (031, the body font).
      await applyMigration(db, MIGRATION);

      expect(await linkedRows(client)).toEqual(before);
    });

    it('re-applies as a no-op, with rows of a deleted user', async () => {
      const { client, db, userId } = await databaseAt029();
      await runMigrations(db);
      await client.query('DELETE FROM users WHERE id = $1', [userId]);
      const schemaBefore = await schemaSnapshot(client);
      const dataBefore = await linkedRows(client);

      await client.query(await fs.readFile(path.join(migrationsDir, MIGRATION), 'utf8'));

      expect(await schemaSnapshot(client)).toEqual(schemaBefore);
      expect(await linkedRows(client)).toEqual(dataBefore);
    });

    it('lets a linked user be deleted and keeps every row, with the name in the history', async () => {
      const { client, db } = await emptyDatabase();
      await runMigrations(db);
      const userId = await linkedUser(client);
      const before = await linkedRows(client);

      await new UserService(db).deleteUser(userId, admin);

      expect((await client.query('SELECT 1 FROM users WHERE id = $1', [userId])).rowCount).toBe(0);
      expect((await client.query('SELECT 1 FROM refresh_tokens')).rowCount).toBe(0);
      expect(await linkedRows(client)).toEqual({
        schedules: before.schedules.map((row) =>
          row.name === 'Nightly' ? { ...row, created_by: null, updated_by: null, updated_at: expect.any(Date) } : row),
        settings: before.settings.map((row) => ({ ...row, updated_by: null })),
        limits: before.limits.map((row) => ({ ...row, updated_by: null })),
        history: before.history.map((row) => ({ ...row, changed_by: null })),
      });
      const { logs } = await getRateLimitAuditLog(db, { limit: 10, offset: 0 });
      expect(logs).toEqual([
        expect.objectContaining({ changed_by: null, changed_by_username: 'alice', changed_by_role: 'operator' }),
      ]);
    });

    it('leaves the schedule of a deleted user usable', async () => {
      const { client, db } = await emptyDatabase();
      await runMigrations(db);
      const userId = await linkedUser(client);
      const { id } = (await getAllSchedules(db)).find((schedule) => schedule.name === 'Nightly')!;

      await new UserService(db).deleteUser(userId, admin);

      expect(await getScheduleById(db, id)).toMatchObject({
        name: 'Nightly', cron_expression: '0 3 * * *', enabled: true, target_theaters: ['C0072'], created_by: null,
      });
      expect(await updateSchedule(db, id, { cron_expression: '0 4 * * *' }, admin.id)).toMatchObject({
        cron_expression: '0 4 * * *', created_by: null, updated_by: admin.id,
      });
    });
  });

  describe('server startup path (db.withSession on the real pool)', () => {
    // The pool reads its connection settings when internal/client.js loads:
    // load a fresh copy pointed at the throwaway database.
    async function loadServerDb(url: string) {
      const previous = process.env.DATABASE_URL;
      process.env.DATABASE_URL = url;
      vi.resetModules();
      try {
        const { db } = await import('./internal/client.js');
        const { initializeDatabase } = await import('./schema.js');
        return { db, initializeDatabase };
      } finally {
        if (previous === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = previous;
      }
    }

    it('applies each migration once when two instances run initializeDatabase together', async () => {
      const { client, url } = await emptyDatabase();
      const { db, initializeDatabase } = await loadServerDb(url);

      try {
        await Promise.all([initializeDatabase(), initializeDatabase()]);
      } finally {
        await db.end();
      }

      const applied = await client.query('SELECT version FROM schema_migrations ORDER BY version');
      expect(applied.rows.map((r) => r.version)).toEqual(await migrationFiles());
      const users = await client.query('SELECT username FROM users');
      expect(users.rows).toEqual([{ username: 'admin' }]);
    });

    it('closes the connection, and so drops its locks, when the callback fails', async () => {
      const { url, connect } = await emptyDatabase();
      const { db } = await loadServerDb(url);
      const other = await connect();

      try {
        await expect(
          db.withSession(async (session) => {
            await session.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
            throw new Error('callback failed');
          })
        ).rejects.toThrow('callback failed');

        // Released to the pool, the connection would keep the lock.
        await vi.waitFor(async () => {
          const lock = await other.query('SELECT pg_try_advisory_lock($1) AS locked', [MIGRATION_LOCK_KEY]);
          expect(lock.rows[0].locked).toBe(true);
        });
      } finally {
        await db.end();
      }
    });
  });
});
