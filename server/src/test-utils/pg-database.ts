import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

/** What a test opened on its database: a client, or the server's `db` and its pool. */
interface Closable {
  end: () => Promise<unknown>;
}

const POLL_INTERVAL_MS = 10;

/** Resolves once connected: a query on a client that failed to connect would wait forever. */
export async function connectClient(connectionString: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  return client;
}

/** Waits until nobody is connected to the database, and returns how many still are at the deadline. */
async function waitForDisconnection(admin: pg.Client, databaseName: string, timeoutMs: number): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await admin.query<{ open: number }>(
      `SELECT count(*)::int AS open FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend'`,
      [databaseName]
    );
    if (rows[0].open === 0 || Date.now() >= deadline) return rows[0].open;
    await sleep(POLL_INTERVAL_MS);
  }
}

/**
 * Closes the connections to a throwaway database, then drops it.
 *
 * `pool.end()` resolves before its connections are closed, and never resolves
 * when a client was not released. So PostgreSQL is asked whether they are
 * closed: dropping the database earlier would terminate them, an error the pool
 * emits and nothing handles.
 *
 * The database is dropped even when the cleanup fails; every failure is then reported.
 */
export async function dropTestDatabase(
  admin: pg.Client | undefined,
  databaseName: string,
  connections: (Closable | undefined)[],
  timeoutMs = 5_000
): Promise<void> {
  // The setup failed before it could create the database.
  if (!admin) return;

  const errors: unknown[] = [];
  const collect = (error: unknown) => { errors.push(error); };

  for (const connection of connections) {
    connection?.end().catch(collect);
  }
  const open = await waitForDisconnection(admin, databaseName, timeoutMs).catch(collect);
  if (open) errors.push(new Error(`${open} connection(s) still open on ${databaseName} after ${timeoutMs} ms`));
  // WITH (FORCE) is the last resort for a connection that is still open.
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`).catch(collect);

  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, errors.map(String).join('; '));
}
