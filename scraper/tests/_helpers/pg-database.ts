import fs from 'node:fs/promises';
import path from 'node:path';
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
  drop: () => Promise<void>;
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

  async function drop(): Promise<void> {
    for (const connection of [client, ...others]) {
      await connection.end().catch(() => undefined);
    }
    // WITH (FORCE) also ends a connection a failed client.end() left open.
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  }

  try {
    await client.connect();
    const files = (await fs.readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      await client.query(await fs.readFile(path.join(migrationsDir, file), 'utf8'));
    }
  } catch (error) {
    await drop();
    throw error;
  }

  return { client, db: dbOn(client), connect, url: url.toString(), drop };
}
