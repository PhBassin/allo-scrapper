/**
 * The cleanup of the PostgreSQL tests, against a real PostgreSQL.
 *
 * Runs only when SCRAPER_TEST_DATABASE_URL points at a server where the test may
 * create and drop databases.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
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
    admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    database = await createMigratedDatabase(databaseUrl!, 'test_scraper_drop');
  });

  afterEach(async () => {
    await admin.end();
  });

  const databaseExists = async () => {
    const name = new URL(database.url).pathname.slice(1);
    return (await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rows.length > 0;
  };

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
});
