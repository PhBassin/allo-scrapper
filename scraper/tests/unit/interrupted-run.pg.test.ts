/**
 * Whole jobs run by the real `executeJob` against a real PostgreSQL: what a run
 * leaves in the database, alive, killed, failed or swept by mistake. Only the
 * source site and Redis are replaced.
 *
 * They run only when SCRAPER_TEST_DATABASE_URL points at a server where the
 * test may create and drop databases (see db/theater-queries.pg.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { sweepOrphanReports } from 'allo-scrapper-scraper-protocol';
import type { DB } from '../../src/db/client.js';
import { createMigratedDatabase, type TestDatabase } from '../_helpers/pg-database.js';

const databaseUrl = process.env.SCRAPER_TEST_DATABASE_URL;
const DATES = ['2026-03-10', '2026-03-11'];
const SCRAPED = { moviesCount: 3, showtimesCount: 9, moviesFound: 3, failedMovies: [] };

const scrapeTheater = vi.fn();
const loadTheaterMetadata = vi.fn();
const emit = vi.fn();

vi.mock('../../src/scraper/strategy-factory.js', () => {
  const strategy = {
    sourceName: 'allocine',
    extractTheaterId: () => 'C0001',
    cleanTheaterUrl: (url: string) => url,
    loadTheaterMetadata: (...args: unknown[]) => loadTheaterMetadata(...args),
    scrapeTheater: (...args: unknown[]) => scrapeTheater(...args),
  };
  return { getStrategyByUrl: () => strategy, getStrategyBySource: () => strategy };
});
vi.mock('../../src/scraper/http-client.js', () => ({
  delay: vi.fn().mockResolvedValue(undefined),
  closeBrowser: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../src/utils/date.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/utils/date.js')>()),
  getScrapeDates: () => DATES,
}));
vi.mock('../../src/redis/client.js', () => ({
  getRedisPublisher: () => ({ emit }),
  getRedisConsumer: () => ({ start: vi.fn(), stop: vi.fn() }),
  disconnectRedis: vi.fn(),
}));
vi.mock('../../src/utils/tracer.js', () => ({ initTracing: vi.fn() }));
vi.mock('../../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

describe.skipIf(!databaseUrl)('a run and its report (PostgreSQL)', () => {
  let database: TestDatabase;
  /** Another container. */
  let other: DB;
  let db: DB;
  let executeJob: typeof import('../../src/index.js').executeJob;

  beforeAll(async () => {
    database = await createMigratedDatabase(databaseUrl!, 'test_scraper_runs');
    other = await database.connect();
    await database.client.query(`
      INSERT INTO theaters (id, name, url, source) VALUES
        ('C0001', 'Le Champo', 'https://example.com/1', 'allocine'),
        ('C0002', 'Reflet Médicis', 'https://example.com/2', 'allocine')`);

    // The pool reads its settings, and index.js its mode, when they load.
    vi.stubEnv('DATABASE_URL', database.url);
    vi.stubEnv('RUN_MODE', 'consumer');
    vi.stubEnv('METRICS_PORT', '0');
    ({ executeJob } = await import('../../src/index.js'));
    ({ db } = await import('../../src/db/client.js'));
    vi.unstubAllEnvs();
  }, 60_000);

  afterAll(async () => {
    // Not awaited: it never resolves if a run kept a client. drop() waits for the connections, and reports them.
    db?.end().catch(() => undefined);
    await database?.drop();
  });

  beforeEach(async () => {
    await database.client.query('TRUNCATE scrape_attempts, scrape_reports RESTART IDENTITY CASCADE');
    emit.mockReset().mockResolvedValue(undefined);
    scrapeTheater.mockReset().mockResolvedValue(SCRAPED);
    loadTheaterMetadata.mockReset().mockImplementation(async (_db: unknown, theater: { id: string }) => ({
      availableDates: DATES,
      theater,
    }));
  });

  async function insertQueued(parent: number | null = null): Promise<number> {
    const { rows } = await database.client.query(
      `INSERT INTO scrape_reports (started_at, status, trigger_type, parent_report_id)
       VALUES (NOW(), 'queued', 'manual', $1) RETURNING id`,
      [parent]
    );
    return rows[0].id;
  }

  const scrape = (reportId: number, options?: object) =>
    executeJob({ type: 'scrape', triggerType: 'manual', reportId, options } as never);
  const addTheater = (reportId: number) =>
    executeJob({ type: 'add_theater', triggerType: 'manual', reportId, url: 'https://example.com/1' });

  async function reportRow(id: number) {
    const { rows } = await database.client.query(
      `SELECT *, heartbeat_at > NOW() - INTERVAL '1 minute' AS alive FROM scrape_reports WHERE id = $1`, [id]
    );
    return rows[0];
  }

  async function pairsOf(id: number): Promise<string[]> {
    const { rows } = await database.client.query(
      `SELECT theater_id, date, status, error_type FROM scrape_attempts WHERE report_id = $1 ORDER BY theater_id, date`,
      [id]
    );
    return rows.map((r) => `${r.theater_id}@${r.date}:${r.error_type ?? r.status}`);
  }

  /** Makes the run hang on its second date, as if its scraper had just died. */
  function hangOnSecondDate() {
    let release!: () => void;
    let reached!: () => void;
    const hanging = new Promise<void>((resolve) => { reached = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    scrapeTheater.mockResolvedValueOnce(SCRAPED).mockImplementationOnce(async () => {
      reached();
      await gate;
      return SCRAPED;
    });
    return { hanging, release };
  }

  const goSilent = (id: number) =>
    database.client.query(`UPDATE scrape_reports SET heartbeat_at = NOW() - INTERVAL '6 minutes' WHERE id = $1`, [id]);

  it('has its whole plan and a heartbeat before its first date is scraped', async () => {
    const id = await insertQueued();
    let seen: unknown;
    loadTheaterMetadata.mockImplementationOnce(async () => {
      seen = { report: await reportRow(id), pairs: await pairsOf(id) };
      return { availableDates: DATES };
    });

    await scrape(id);

    expect(seen).toEqual({
      report: expect.objectContaining({ status: 'running', alive: true, completed_at: null }),
      pairs: [
        'C0001@2026-03-10:not_attempted', 'C0001@2026-03-11:not_attempted',
        'C0002@2026-03-10:not_attempted', 'C0002@2026-03-11:not_attempted',
      ],
    });
    expect(await pairsOf(id)).toEqual([
      'C0001@2026-03-10:success', 'C0001@2026-03-11:success',
      'C0002@2026-03-10:success', 'C0002@2026-03-11:success',
    ]);
    expect(await reportRow(id)).toMatchObject({ status: 'success', errors: [] });
  });

  it('keeps no attempt for a date a theater does not publish', async () => {
    loadTheaterMetadata.mockResolvedValueOnce({ availableDates: [DATES[0]] });
    const id = await insertQueued();

    await scrape(id);

    expect(await pairsOf(id)).toEqual([
      'C0001@2026-03-10:success', 'C0002@2026-03-10:success', 'C0002@2026-03-11:success',
    ]);
    expect(await reportRow(id)).toMatchObject({ status: 'success' });
  });

  it('keeps every requested date of the theaters a rate limit left out', async () => {
    const { RateLimitError } = await import('../../src/utils/errors.js');
    scrapeTheater.mockRejectedValueOnce(new RateLimitError('HTTP 429', 429, 'https://example.com/1'));
    const id = await insertQueued();

    await scrape(id);

    expect(await pairsOf(id)).toEqual([
      'C0001@2026-03-10:http_429', 'C0001@2026-03-11:not_attempted',
      'C0002@2026-03-10:not_attempted', 'C0002@2026-03-11:not_attempted',
    ]);
    expect(await reportRow(id)).toMatchObject({ status: 'rate_limited' });
  });

  it('still records its attempts when the plan could not be inserted', async () => {
    await database.client.query(`ALTER TABLE scrape_attempts ADD CONSTRAINT no_plan CHECK (status <> 'not_attempted')`);
    try {
      const id = await insertQueued();

      await scrape(id);

      expect(await pairsOf(id)).toHaveLength(4);
      expect(await reportRow(id)).toMatchObject({ status: 'success' });
    } finally {
      await database.client.query('ALTER TABLE scrape_attempts DROP CONSTRAINT no_plan');
    }
  });

  it('a resume that can scrape none of its pairs plans nothing and is failed', async () => {
    const id = await insertQueued(await insertQueued());

    await scrape(id, { resumeMode: true, pendingAttempts: [{ theater_id: 'C0001', date: '2026-03-01' }] });

    expect(await pairsOf(id)).toEqual([]);
    expect(await reportRow(id)).toMatchObject({ status: 'failed' });
  });

  it('killed in the middle leaves its unfinished pairs to a resume', async () => {
    const killed = await insertQueued();
    const { hanging, release } = hangOnSecondDate();
    const run = scrape(killed);
    await hanging;
    await goSilent(killed);

    expect(await sweepOrphanReports(other)).toMatchObject({ interrupted: [killed] });

    const unfinished = [
      'C0001@2026-03-11:interrupted', 'C0002@2026-03-10:not_attempted', 'C0002@2026-03-11:not_attempted',
    ];
    expect(await pairsOf(killed)).toEqual(['C0001@2026-03-10:success', ...unfinished]);
    expect(await reportRow(killed)).toMatchObject({ status: 'partial_success' });

    const child = await insertQueued(killed);
    await scrape(child, {
      resumeMode: true,
      pendingAttempts: unfinished.map((pair) => {
        const [theater_id, date] = pair.split(/[@:]/);
        return { theater_id, date };
      }),
    });
    expect(await pairsOf(child)).toEqual([
      'C0001@2026-03-11:success', 'C0002@2026-03-10:success', 'C0002@2026-03-11:success',
    ]);

    release();
    await run;
  });

  it('swept by mistake goes on, and its own result wins', async () => {
    const id = await insertQueued();
    const { hanging, release } = hangOnSecondDate();
    const run = scrape(id);
    await hanging;
    await goSilent(id);
    await sweepOrphanReports(other);
    expect(await reportRow(id)).toMatchObject({ status: 'partial_success' });

    release();
    await run;

    expect(await pairsOf(id)).toEqual([
      'C0001@2026-03-10:success', 'C0001@2026-03-11:success',
      'C0002@2026-03-10:success', 'C0002@2026-03-11:success',
    ]);
    expect(await reportRow(id)).toMatchObject({ status: 'success', errors: [] });
  });

  describe('keeps a heartbeat between its dates', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Holds the run on a date while `check` looks at its report. */
    async function duringADate(run: (id: number) => Promise<void>, id: number, check: () => Promise<void>) {
      let checked: unknown;
      scrapeTheater.mockImplementationOnce(async () => {
        checked = await check().then(() => 'ok', (error: unknown) => error);
        return SCRAPED;
      });
      await run(id);
      expect(checked).toBe('ok');
    }

    const nextBeat = async (id: number) => {
      vi.advanceTimersByTime(30_000);
      await vi.waitFor(async () => expect(await reportRow(id)).toMatchObject({ status: 'running', alive: true }), 2_000);
    };

    it.each([['scrape', scrape], ['add_theater', addTheater]])('in a %s job', async (_type, run) => {
      const id = await insertQueued();

      await duringADate(run, id, async () => {
        await goSilent(id);
        await nextBeat(id);
      });

      expect(await reportRow(id)).toMatchObject({ status: 'success' });
    });

    it.each([['scrape', scrape], ['add_theater', addTheater]])(
      'which opens the report of a live %s job swept by mistake again',
      async (_type, run) => {
        const id = await insertQueued();

        await duringADate(run, id, async () => {
          await goSilent(id);
          await sweepOrphanReports(other);
          expect(await reportRow(id)).toMatchObject({ status: 'failed' });
          await nextBeat(id);
          expect(await reportRow(id)).toMatchObject({ completed_at: null, errors: null });
        });

        expect(await reportRow(id)).toMatchObject({ status: 'success', errors: [] });
      }
    );

    it('which sets its report running when the pickup could not', async () => {
      const id = await insertQueued();
      vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('db down'));

      await duringADate(addTheater, id, async () => {
        expect(await reportRow(id)).toMatchObject({ status: 'queued' });
        await nextBeat(id);
      });

      expect(await reportRow(id)).toMatchObject({ status: 'success' });
    });
  });

  it('is left alone by the sweep of another container while it is alive', async () => {
    const id = await insertQueued();
    await database.client.query(`UPDATE scrape_reports SET started_at = NOW() - INTERVAL '3 hours' WHERE id = $1`, [id]);
    const { hanging, release } = hangOnSecondDate();
    const run = scrape(id);
    await hanging;

    expect(await sweepOrphanReports(other)).toEqual({ interrupted: [], lost: [], failures: [] });
    expect(await reportRow(id)).toMatchObject({ status: 'running' });

    release();
    await run;
    expect(await reportRow(id)).toMatchObject({ status: 'success' });
  });

  it('that throws is failed, and its pending attempt is interrupted', async () => {
    // Its attempt cannot be ended, then the run fails.
    scrapeTheater.mockRejectedValueOnce(new Error('HTTP 500'));
    emit.mockImplementation(async (event: { type: string }) => {
      if (event.type !== 'date_failed') return;
      await database.client.query(`UPDATE scrape_attempts SET status = 'pending' WHERE status = 'failed'`);
      throw new Error('Redis down');
    });
    const id = await insertQueued();

    await scrape(id);

    expect(await reportRow(id)).toMatchObject({
      status: 'failed',
      completed_at: expect.any(Date),
      errors: [{ theater_name: 'System', error: 'Redis down' }],
    });
    expect(await pairsOf(id)).toEqual([
      'C0001@2026-03-10:interrupted', 'C0001@2026-03-11:not_attempted',
      'C0002@2026-03-10:not_attempted', 'C0002@2026-03-11:not_attempted',
    ]);
  });

  describe('of a lost job that shows up after all', () => {
    async function insertLost(parent: number): Promise<number> {
      const id = await insertQueued(parent);
      await database.client.query(`UPDATE scrape_reports SET started_at = NOW() - INTERVAL '2 hours' WHERE id = $1`, [id]);
      await sweepOrphanReports(other);
      expect(await reportRow(id)).toMatchObject({ status: 'failed', errors: [{ error_type: 'lost' }] });
      return id;
    }

    async function insertFinished(): Promise<number> {
      const id = await insertQueued();
      await database.client.query(`UPDATE scrape_reports SET status = 'failed' WHERE id = $1`, [id]);
      return id;
    }

    it('runs', async () => {
      const id = await insertLost(await insertFinished());

      await scrape(id);

      expect(await reportRow(id)).toMatchObject({ status: 'success', errors: [] });
    });

    it('does not run once its parent has been resumed again', async () => {
      const parent = await insertFinished();
      const id = await insertLost(parent);
      await insertQueued(parent);

      await scrape(id);

      expect(loadTheaterMetadata).not.toHaveBeenCalled();
      expect(await pairsOf(id)).toEqual([]);
      expect(await reportRow(id)).toMatchObject({ status: 'failed', errors: [{ error_type: 'lost' }] });
    });
  });

  describe('that adds a theater', () => {
    it('is running with a heartbeat, then success without a trace of a mistaken sweep', async () => {
      const id = await insertQueued();
      let during: unknown;
      scrapeTheater.mockImplementationOnce(async () => {
        during = await reportRow(id);
        await goSilent(id);
        await sweepOrphanReports(other);
        return SCRAPED;
      });

      await addTheater(id);

      expect(during).toMatchObject({ status: 'running', alive: true });
      expect(await reportRow(id)).toMatchObject({ status: 'success', errors: [] });
    });

    it('is failed when it throws', async () => {
      loadTheaterMetadata.mockRejectedValueOnce(new Error('HTTP 404'));
      const id = await insertQueued();

      await addTheater(id);

      expect(await reportRow(id)).toMatchObject({ status: 'failed', errors: [{ error: 'HTTP 404' }] });
    });
  });
});
