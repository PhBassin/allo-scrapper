import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { DB } from '../../src/db/client.js';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../migrations');

export interface TestDatabase {
  client: pg.Client;
  db: DB;
  /** Another connection to the same database, as another container has. */
  connect: () => Promise<DB>;
  url: string;
  /** Drops the database once its connections are closed, or at the deadline, which is then reported. */
  drop: (timeoutMs?: number) => Promise<void>;
}

/** The scraper's `db`, on one connection instead of a pool. */
function dbOn(client: pg.Client): DB {
  return {
    query: (text: string, params?: unknown[]) => client.query(text, params),
    transaction: async <T>(fn: (tx: pg.Client) => Promise<T>): Promise<T> => {
      await client.query('BEGIN');
      try {
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    },
  } as unknown as DB;
}

/**
 * Waits until nobody is connected to the database, and returns how many still
 * are at the deadline. The `end()` of a pool resolves before its connections are
 * closed, so only PostgreSQL knows.
 */
async function waitForDisconnection(admin: pg.Client, name: string, timeoutMs: number): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await admin.query<{ open: number }>(
      `SELECT count(*)::int AS open FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend'`,
      [name]
    );
    if (rows[0].open === 0 || Date.now() >= deadline) return rows[0].open;
    await sleep(10);
  }
}

function throwAll(errors: unknown[]): void {
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, errors.map(String).join('; '));
}

/**
 * Creates a throwaway database holding the real schema: every file of
 * `migrations/`, in order. A database rather than a schema, because the
 * migrations look tables up by name in information_schema.
 */
export async function createMigratedDatabase(serverUrl: string, prefix: string): Promise<TestDatabase> {
  const name = `${prefix}_${process.pid}_${Date.now()}`;
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);

  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: url.toString() });
  const others: pg.Client[] = [];

  async function connect(): Promise<DB> {
    const other = new pg.Client({ connectionString: url.toString() });
    others.push(other);
    await other.connect();
    return dbOn(other);
  }

  async function drop(timeoutMs = 5_000): Promise<void> {
    for (const connection of [client, ...others]) {
      await connection.end().catch(() => undefined);
    }
    // The database is dropped even when a step fails; every failure is then reported.
    const errors: unknown[] = [];
    const collect = (error: unknown) => { errors.push(error); };
    const open = await waitForDisconnection(admin, name, timeoutMs).catch(collect);
    if (open) errors.push(new Error(`${open} connection(s) still open on ${name} after ${timeoutMs} ms`));
    // WITH (FORCE) is the last resort for a connection that is still open.
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(collect);
    await admin.end().catch(collect);
    throwAll(errors);
  }

  try {
    await client.connect();
    const files = (await fs.readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      await client.query(await fs.readFile(path.join(migrationsDir, file), 'utf8'));
    }
  } catch (error) {
    await drop().catch((cleanupError: unknown) => throwAll([error, cleanupError]));
    throw error;
  }

  return { client, db: dbOn(client), connect, url: url.toString(), drop };
}
