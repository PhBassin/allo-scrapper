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
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import pg from 'pg';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import type { DB } from './index.js';
import { applyMigration, createSchemaTable, runMigrations } from './migrations.js';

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
      for (const client of clients) {
        await client.end().catch((error: unknown) => errors.push(error));
      }
      // WITH (FORCE) also ends a connection a failed client.end() left open.
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch((error: unknown) => errors.push(error));
    }
    if (errors.length > 0) throw errors[0];
  });

  afterAll(async () => {
    await admin?.end();
  });

  async function emptyDatabase(): Promise<{ client: pg.Client; db: DB; connect: () => Promise<DB> }> {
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
    return { client: entry.clients[0], db, connect };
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
});
