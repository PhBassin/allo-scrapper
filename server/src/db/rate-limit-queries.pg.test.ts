/**
 * Behaviour tests for the rate-limit configuration queries against a real
 * PostgreSQL: a mocked `query` cannot show whether an update is atomic.
 *
 * They run only when SERVER_TEST_DATABASE_URL points at a server where the
 * test may create and drop databases (see migrations.pg.test.ts).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import pg from 'pg';
import type { DB } from './index.js';
import { DEFAULT_CONFIG } from '../services/rate-limit-source.js';
import { connectClient, dropTestDatabase } from '../test-utils/pg-database.js';
import { resetRateLimits, updateRateLimits } from './rate-limit-queries.js';

const databaseUrl = process.env.SERVER_TEST_DATABASE_URL;

vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

describe.skipIf(!databaseUrl)('rate-limit configuration (PostgreSQL)', () => {
  const databaseName = `test_rate_limits_${process.pid}_${Date.now()}`;
  let admin: pg.Client;
  /** A connection of the test's own, outside the server's pool. */
  let client: pg.Client;
  let db: DB;
  let userId: number;

  beforeAll(async () => {
    admin = await connectClient(databaseUrl!);
    await admin.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${databaseName}`;
    client = new pg.Client({ connectionString: url.toString() });
    await client.connect();

    // The pool reads its connection settings when internal/client.js loads.
    vi.stubEnv('DATABASE_URL', url.toString());
    vi.resetModules();
    ({ db } = await import('./internal/client.js'));
    vi.unstubAllEnvs();
    const { runMigrations } = await import('./migrations.js');
    await db.withSession((session) => runMigrations(session as unknown as DB));
    userId = (await client.query('SELECT id FROM users ORDER BY id LIMIT 1')).rows[0].id;
  }, 60_000);

  afterAll(async () => {
    try {
      await dropTestDatabase(admin, databaseName, [db, client]);
    } finally {
      await admin?.end();
    }
  });

  beforeEach(async () => {
    await client.query('ALTER TABLE rate_limit_audit_log DROP CONSTRAINT IF EXISTS refuse_scraper_max');
    await client.query('TRUNCATE rate_limit_audit_log');
    await client.query('DELETE FROM rate_limit_configs');
    await client.query('INSERT INTO rate_limit_configs (id) VALUES (1)');
  });

  const configRow = async () => (await client.query('SELECT * FROM rate_limit_configs WHERE id = 1')).rows[0];
  const auditRows = async () =>
    (await client.query('SELECT field_name, old_value, new_value FROM rate_limit_audit_log ORDER BY id')).rows;

  /**
   * Run `fn` with a `db` whose pool never serves two `db.query` calls from the
   * same connection, as happens under load: each connection used is then kept
   * busy until `fn` ends.
   */
  async function withBusyPool<T>(fn: (busyDb: DB) => Promise<T>): Promise<T> {
    let release!: () => void;
    const finished = new Promise<void>((resolve) => { release = resolve; });
    const held: Promise<void>[] = [];
    const query = async (text: string, params?: unknown[]) =>
      new Promise((resolve, reject) => {
        held.push(
          db.withSession(async (session) => {
            await session.query(text, params).then(resolve, reject);
            await finished;
            await session.query('ROLLBACK');
          })
        );
      });
    try {
      return await fn({ ...db, query } as unknown as DB);
    } finally {
      release();
      await Promise.all(held);
    }
  }

  const update = (target: DB, updates: Parameters<typeof updateRateLimits>[1]) =>
    updateRateLimits(target, updates, userId, 'admin', 'admin', '127.0.0.1', 'Test');

  it('stores the new limits and one audit entry per changed field', async () => {
    const result = await withBusyPool((busyDb) => update(busyDb, { generalMax: 150, scraperMax: 20, authMax: 5 }));

    expect(result.config).toMatchObject({ generalMax: 150, scraperMax: 20, authMax: 5 });
    expect(await configRow()).toMatchObject({ general_max: 150, scraper_max: 20, updated_by: userId });
    expect(await auditRows()).toEqual([
      { field_name: 'general_max', old_value: '100', new_value: '150' },
      { field_name: 'scraper_max', old_value: '10', new_value: '20' },
    ]);
  });

  it('undoes the update and the earlier audit entries when an audit entry fails', async () => {
    await client.query(
      `ALTER TABLE rate_limit_audit_log ADD CONSTRAINT refuse_scraper_max CHECK (field_name <> 'scraper_max')`
    );
    const before = await configRow();

    await expect(
      withBusyPool((busyDb) => update(busyDb, { generalMax: 150, scraperMax: 20 }))
    ).rejects.toThrow(/refuse_scraper_max/);

    expect(await configRow()).toEqual(before);
    expect(await auditRows()).toEqual([]);
  });

  it('writes nothing when the values are already stored', async () => {
    const before = await configRow();

    const result = await update(db, { generalMax: 100 });

    expect(result.config.generalMax).toBe(100);
    expect(await configRow()).toEqual(before);
    expect(await auditRows()).toEqual([]);
  });

  it('resets every limit in one transaction too', async () => {
    await update(db, { generalMax: 150, scraperMax: 20 });
    await client.query('TRUNCATE rate_limit_audit_log');
    const before = await configRow();
    await client.query(
      `ALTER TABLE rate_limit_audit_log ADD CONSTRAINT refuse_scraper_max CHECK (field_name <> 'scraper_max')`
    );
    const reset = (target: DB) => resetRateLimits(target, userId, 'admin', 'admin', '127.0.0.1', 'Test');

    await expect(withBusyPool(reset)).rejects.toThrow(/refuse_scraper_max/);
    expect(await configRow()).toEqual(before);

    await client.query('ALTER TABLE rate_limit_audit_log DROP CONSTRAINT refuse_scraper_max');
    expect((await withBusyPool(reset)).config).toEqual(DEFAULT_CONFIG);
    expect(await auditRows()).toHaveLength(2);
  });
});
