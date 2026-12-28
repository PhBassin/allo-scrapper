import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { DB } from '../../../src/db/client.js';

const touchHeartbeat = vi.fn();
vi.mock('../../../src/db/report-queries.js', () => ({
  touchHeartbeat: (...args: unknown[]) => touchHeartbeat(...args),
}));
vi.mock('../../../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { withHeartbeat } from '../../../src/scraper/heartbeat.js';
import { logger } from '../../../src/utils/logger.js';

const DB = {} as DB;

/** A run that lasts until `end` or `fail` is called. */
function openRun() {
  let end!: (value: string) => void;
  let fail!: (error: Error) => void;
  const run = new Promise<string>((resolve, reject) => {
    end = resolve;
    fail = reject;
  });
  return { run: () => run, end, fail };
}

describe('withHeartbeat', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    touchHeartbeat.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('refreshes the heartbeat every 30 s, for as long as the run lasts', async () => {
    const { run, end } = openRun();
    const result = withHeartbeat(DB, 42, run);

    await vi.advanceTimersByTimeAsync(90_000);
    expect(touchHeartbeat.mock.calls).toEqual([[DB, 42], [DB, 42], [DB, 42]]);

    end('done');
    expect(await result).toBe('done');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops when the run rejects', async () => {
    const { run, fail } = openRun();
    const result = withHeartbeat(DB, 42, run);

    fail(new Error('boom'));

    await expect(result).rejects.toThrow('boom');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops when the run throws at once', async () => {
    await expect(withHeartbeat(DB, 42, () => { throw new Error('boom'); })).rejects.toThrow('boom');

    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not pile up queries on a slow database', async () => {
    let answer!: () => void;
    touchHeartbeat.mockReturnValueOnce(new Promise<void>((resolve) => { answer = resolve; }));
    const { run, end } = openRun();
    const result = withHeartbeat(DB, 42, run);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(touchHeartbeat).toHaveBeenCalledTimes(1);

    answer();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(touchHeartbeat).toHaveBeenCalledTimes(2);
    end('done');
    await result;
  });

  it('logs a failed heartbeat and goes on', async () => {
    touchHeartbeat.mockRejectedValueOnce(new Error('db down'));
    const { run, end } = openRun();
    const result = withHeartbeat(DB, 42, run);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(touchHeartbeat).toHaveBeenCalledTimes(2);
    end('done');
    expect(await result).toBe('done');
  });
});
