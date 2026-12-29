/**
 * The cleanup of the PostgreSQL tests, against a real PostgreSQL.
 *
 * Runs only when SCRAPER_TEST_DATABASE_URL points at a server where the test may
 * create and drop databases.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import pg from 'pg';
import { createMigratedDatabase, type TestDatabase } from '../_helpers/pg-database.js';

const databaseUrl = process.env.SCRAPER_TEST_DATABASE_URL;

/** Closes late, as a connection does on a busy machine. */
class SlowClosingClient extends pg.Client {
  override end(callback?: (err: Error) => void): any {
    setTimeout(() => super.end(callback!), 200);
  }
}

describe.skipIf(!databaseUrl)('drop of a test database (PostgreSQL)', () => {
  let admin: pg.Client;
  let database: TestDatabase;

  beforeEach(async () => {
    const connection = new pg.Client({ connectionString: databaseUrl });
    await connection.connect();
    admin = connection;
    database = await createMigratedDatabase(databaseUrl!, 'test_scraper_drop');
  }, 60_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    if (database) await admin.query(`DROP DATABASE IF EXISTS ${databaseName()} WITH (FORCE)`);
    await admin?.end();
  });

  const databaseName = () => new URL(database.url).pathname.slice(1);
  const databaseExists = async () => {
    return (await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName()])).rows.length > 0;
  };

  /** Makes the queries `shouldFail` selects fail, and gives the client that ran the last of them. */
  function failQueries(shouldFail: (client: pg.Client, text: string) => boolean) {
    const failed: { client?: pg.Client } = {};
    const query = pg.Client.prototype.query as (...args: any[]) => any;
    vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: any[]) {
      if (!shouldFail(this, args[0])) return query.apply(this, args);
      failed.client = this;
      return Promise.reject(new Error(`refused on ${this.database}`));
    } as any);
    return failed;
  }

  it('waits for the connections of a pool to be closed', async () => {
    const poolErrors: Error[] = [];
    const pool = new pg.Pool({ connectionString: database.url, Client: SlowClosingClient });
    pool.on('error', (error) => poolErrors.push(error));
    const closed = new Promise((resolve) => pool.once('remove', resolve));
    await pool.query('SELECT 1');

    await pool.end();
    await database.drop();
    await closed;

    expect(poolErrors).toEqual([]);
    expect(await databaseExists()).toBe(false);
  });

  it('drops the database, then reports it, when a connection stays open', async () => {
    const leaked = new pg.Client({ connectionString: database.url });
    // Two errors follow: the message of the server, then the loss of the connection.
    const terminated = new Promise<Error>((resolve) => leaked.on('error', resolve));
    await leaked.connect();

    await expect(database.drop(200)).rejects.toThrow(/1 connection\(s\) still open/);

    expect(await databaseExists()).toBe(false);
    expect(await terminated).toMatchObject({ code: '57P01' });
  });

  it('drops the database and closes its own connection when the wait fails', async () => {
    const failed = failQueries((_client, text) => text.includes('pg_stat_activity'));
    const end = vi.spyOn(pg.Client.prototype, 'end');

    await expect(database.drop()).rejects.toThrow('refused on');

    expect(await databaseExists()).toBe(false);
    expect(end.mock.contexts).toContain(failed.client);
  });

  it('keeps the error of the setup when the cleanup fails too', async () => {
    failQueries((client, text) => client.database!.startsWith('test_scraper_setup') || text.includes('pg_stat_activity'));

    await expect(createMigratedDatabase(databaseUrl!, 'test_scraper_setup')).rejects.toThrow(
      /refused on test_scraper_setup.*refused on (?!test_scraper_setup)/
    );

    vi.restoreAllMocks();
    await database.drop();
  });
});
