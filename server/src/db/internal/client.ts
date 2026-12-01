import pg from 'pg';

// Configuration de la connexion PostgreSQL
const config = {
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD as string,
  host: process.env.POSTGRES_HOST || 'localhost',
  port: parseInt(process.env.POSTGRES_PORT || '5432'),
  database: process.env.POSTGRES_DB || 'its',
};

// Si une URL de base de données est fournie (ex: format Heroku ou Docker interne), elle est prioritaire
const connectionString = process.env.DATABASE_URL;

if (!connectionString && !process.env.POSTGRES_PASSWORD) {
  throw new Error('Either DATABASE_URL or POSTGRES_PASSWORD environment variable is required');
}

const pool = new pg.Pool(
  connectionString ? { connectionString } : config
);

interface TransactionClient {
  query: (text: string, params?: any[]) => Promise<pg.QueryResult<any>>;
}

/** One pooled connection, held for the whole callback (see `db.withSession`). */
export interface SessionClient {
  query: <T extends pg.QueryResultRow = any>(text: string, params?: any[]) => Promise<pg.QueryResult<T>>;
}

// Wrapper pour garder une API similaire si nécessaire, ou on utilise directement pool
export const db = {
  query: <T extends pg.QueryResultRow = any>(text: string, params?: any[]) => pool.query<T>(text, params),
  transaction: async <T>(fn: (client: TransactionClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
      }
      throw error;
    } finally {
      client.release();
    }
  },
  /**
   * Run `fn` on a single connection, outside any transaction. Needed for
   * session state such as `pg_advisory_lock`, which `db.query` cannot hold:
   * each `db.query` may run on a different pooled connection.
   */
  withSession: async <T>(fn: (session: SessionClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    // After a failure the session may still hold a lock or an open
    // transaction: close the connection rather than hand it back to the pool.
    let discard = false;
    try {
      return await fn({
        query: <R extends pg.QueryResultRow = any>(text: string, params?: any[]) => client.query<R>(text, params),
      });
    } catch (error) {
      discard = true;
      throw error;
    } finally {
      client.release(discard);
    }
  },
  // Méthode utilitaire pour fermer la connexion (utile pour les scripts one-off)
  end: () => pool.end()
};

export type DB = typeof db;
