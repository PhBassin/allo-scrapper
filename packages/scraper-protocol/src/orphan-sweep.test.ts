/**
 * Decisions of the sweep that need no database. Its behaviour (what is stale,
 * what is written, concurrent sweeps) is tested against a real PostgreSQL in
 * `scraper/tests/unit/db/orphan-sweep.pg.test.ts`.
 */
import { describe, it, expect, vi } from 'vitest';
import { resumedNothingSql, sweptReportSql, sweepOrphanReports, trySweepOrphanReports, type SqlClient } from './orphan-sweep.js';

/** A database whose stale reports are `ids`; closing one runs `close`. */
function fakeDb(ids: number[], close: (tx: SqlClient, id: number) => Promise<{ rows: unknown[] }>) {
  const query = vi.fn(async (_text: string, _params?: unknown[]) => ({ rows: ids.map((id) => ({ id })) }));
  const transaction = vi.fn(async <T>(fn: (tx: SqlClient) => Promise<T>): Promise<T> => {
    const tx: SqlClient = { query: (_text, params) => close(tx, params![0] as number) as never };
    return fn(tx);
  });
  return { query, transaction };
}

describe('sweepOrphanReports', () => {
  it('costs one query and no transaction when nothing is stale', async () => {
    const db = fakeDb([], async () => ({ rows: [] }));

    expect(await sweepOrphanReports(db)).toEqual({ interrupted: [], lost: [], failures: [] });
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('leaves out a report that is no longer stale under the lock', async () => {
    const db = fakeDb([7], async () => ({ rows: [] }));

    expect(await sweepOrphanReports(db)).toEqual({ interrupted: [], lost: [], failures: [] });
  });

  it('goes on with the other reports when one cannot be closed', async () => {
    const error = new Error('broken row');
    const db = fakeDb([1, 2], async (_tx, id) => {
      if (id === 1) throw error;
      return { rows: [{ status: 'running' }] };
    });

    expect(await sweepOrphanReports(db)).toEqual({
      interrupted: [2],
      lost: [],
      failures: [{ reportId: 1, error }],
    });
  });

  it('fails when the stale reports cannot be read', async () => {
    const db = fakeDb([], async () => ({ rows: [] }));
    db.query.mockRejectedValue(new Error('db down'));

    await expect(sweepOrphanReports(db)).rejects.toThrow('db down');
  });
});

describe('trySweepOrphanReports', () => {
  const newLogger = () => ({ warn: vi.fn(), error: vi.fn() });

  it('says which reports it closed', async () => {
    const logger = newLogger();
    const db = fakeDb([7, 8], async (_tx, id) => ({ rows: [{ status: id === 7 ? 'running' : 'queued' }] }));
    // Attempts are read with the same fake: the queued report has one too.
    await trySweepOrphanReports(db, logger);

    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), { interrupted: [7, 8], lost: [] });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs nothing when nothing is stale', async () => {
    const logger = newLogger();

    await trySweepOrphanReports(fakeDb([], async () => ({ rows: [] })), logger);

    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs a report it cannot close, without throwing', async () => {
    const logger = newLogger();
    const error = new Error('broken row');

    await trySweepOrphanReports(fakeDb([7], async () => { throw error; }), logger);

    expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), { reportId: 7, error });
  });

  it('logs a sweep that fails, without throwing', async () => {
    const logger = newLogger();
    const error = new Error('db down');
    const db = fakeDb([], async () => ({ rows: [] }));
    db.query.mockRejectedValue(error);

    await trySweepOrphanReports(db, logger);

    expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), { error });
  });
});

describe('the SQL conditions', () => {
  it('test the columns of the given table alias', () => {
    expect(sweptReportSql('child')).toContain('child.errors');
    expect(resumedNothingSql('child')).toContain('child.errors');
    expect(resumedNothingSql('child')).toContain('report_id = child.id');
  });
});
