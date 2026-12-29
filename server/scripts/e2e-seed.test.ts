import { describe, it, expect, vi } from 'vitest';
import type { DB } from '../src/db/index.js';
import { seedE2e } from './e2e-seed.js';

vi.mock('../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A database called `name`, that records the statements it receives. */
function databaseNamed(name: string | undefined) {
  const statements: string[] = [];
  const query = async (sql: string) => {
    statements.push(sql);
    return { rows: name === undefined ? [] : [{ name }] };
  };
  const db = { query, transaction: (fn: (tx: unknown) => unknown) => fn({ query }) } as unknown as DB;
  return { db, statements };
}

describe('e2e seed guard', () => {
  it.each(['ics', 'its', 'postgres', '', 'e2e', 'ics_e2e_backup', 'ics_E2E', undefined])(
    'refuses the database %j without writing anything',
    async (name) => {
      const { db, statements } = databaseNamed(name);

      await expect(seedE2e(db)).rejects.toThrow(/only runs on a database whose name ends with "_e2e"/);

      expect(statements).toEqual(['SELECT current_database() AS name']);
    },
  );
});
