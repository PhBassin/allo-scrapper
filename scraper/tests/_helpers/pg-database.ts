import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { DB } from '../../src/db/client.js';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../migrations');

export interface TestDatabase {
  client: pg.Client;
  db: DB;
  drop: () => Promise<void>;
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

  async function drop(): Promise<void> {
    await client.end().catch(() => undefined);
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

  const db = { query: (text: string, params?: unknown[]) => client.query(text, params) } as unknown as DB;
  return { client, db, drop };
}
