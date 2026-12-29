/**
 * The cleanup of the PostgreSQL tests, against a real PostgreSQL.
 *
 * Runs only when SERVER_TEST_DATABASE_URL points at a server where the test may
 * create and drop databases (see src/db/migrations.pg.test.ts).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import pg from 'pg';
import { dropTestDatabase } from './pg-database.js';

const databaseUrl = process.env.SERVER_TEST_DATABASE_URL;

/** Closes late, as a connection does on a busy machine. */
class SlowClosingClient extends pg.Client {
  override end(callback?: (err: Error) => void): any {
    setTimeout(() => super.end(callback!), 200);
  }
}

describe.skipIf(!databaseUrl)('dropTestDatabase (PostgreSQL)', () => {
  let admin: pg.Client;
  let databaseName: string;
  let connectionString: string;
  let poolErrors: Error[];

  beforeEach(async () => {
    admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    databaseName = `test_drop_${process.pid}_${Date.now()}`;
    await admin.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${databaseName}`;
    connectionString = url.toString();
    poolErrors = [];
  });

  afterEach(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await admin.end();
  });

  function createPool(config: pg.PoolConfig = {}): pg.Pool {
    const pool = new pg.Pool({ connectionString, ...config });
    pool.on('error', (error) => poolErrors.push(error));
    return pool;
  }

  const databaseExists = async () =>
    (await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName])).rows.length > 0;

  it('waits for the connections of a pool to be closed before it drops the database', async () => {
    const pool = createPool({ Client: SlowClosingClient });
    const closed = new Promise((resolve) => pool.once('remove', resolve));
    await pool.query('SELECT 1');

    await dropTestDatabase(admin, databaseName, [pool]);
    await closed;

    expect(poolErrors).toEqual([]);
    expect(await databaseExists()).toBe(false);
  });

  it('drops the database, then reports it, when a connection stays open', async () => {
    const pool = createPool();
    const leaked = await pool.connect();
    // Two errors follow: the message of the server, then the loss of the connection.
    const terminated = new Promise<Error>((resolve) => leaked.on('error', resolve));

    await expect(dropTestDatabase(admin, databaseName, [pool], 200)).rejects.toThrow(/1 connection\(s\) still open/);

    expect(await databaseExists()).toBe(false);
    expect(await terminated).toMatchObject({ code: '57P01' });
  });

  it('drops the database, then reports the error, when a connection fails to close', async () => {
    const broken = { end: () => Promise.reject(new Error('cannot close')) };

    await expect(dropTestDatabase(admin, databaseName, [broken])).rejects.toThrow('cannot close');

    expect(await databaseExists()).toBe(false);
  });

  it('drops the database when the setup failed before it opened every connection', async () => {
    const neverConnected = new pg.Client({ connectionString });

    await dropTestDatabase(admin, databaseName, [undefined, neverConnected]);

    expect(await databaseExists()).toBe(false);
  });

  it('reports the database left behind along with the connection still open', async () => {
    // PostgreSQL refuses to drop the database this connection is on.
    const inside = new pg.Client({ connectionString });
    await inside.connect();

    try {
      await expect(dropTestDatabase(inside, databaseName, [], 50)).rejects.toThrow(
        /still open.*cannot drop the currently open database/
      );
    } finally {
      await inside.end();
    }
  });

  it('has nothing to drop when the setup failed before it reached the server', async () => {
    await expect(dropTestDatabase(undefined, databaseName, [undefined])).resolves.toBeUndefined();
  });
});
