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
  query: <T extends pg.QueryResultRow = any>(text: string, params?: any[]) => Promise<pg.QueryResult<T>>;
}

export const db = {
  query: <T extends pg.QueryResultRow = any>(text: string, params?: any[]) => pool.query<T>(text, params),
  /** Runs `fn` in a transaction, on one connection. Same as the server's. */
  transaction: async <T>(fn: (client: TransactionClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  },
  end: () => pool.end()
};

export type DB = typeof db;
