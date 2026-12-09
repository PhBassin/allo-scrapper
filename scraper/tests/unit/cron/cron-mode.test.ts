import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ScheduleChangeEvent } from 'allo-scrapper-scraper-protocol';
import { runCronMode, SCHEDULE_CHANGED_CHANNEL, type CronModeDeps } from '../../../src/cron/cron-mode.js';
import type { ScheduleDefinition } from '../../../src/cron/cron-scheduler.js';

// ---------------------------------------------------------------------------
// runCronMode wires the CronScheduler to the database read, node-cron, Redis,
// the gauge, the environment and the process signals (RUN_MODE=cron).
// ---------------------------------------------------------------------------

const weekly: ScheduleDefinition = { id: 1, name: 'Weekly Wednesday Scrape', cron_expression: '0 3 * * 3' };
const daily: ScheduleDefinition = { id: 2, name: 'Daily', cron_expression: '0 6 * * *' };
const dbNotReady = () => new Error('relation "scrape_schedules" does not exist');

function setup(env: Record<string, string | undefined> = {}) {
  const signals = new Map<string, () => void>();
  let onEvent: ((event: ScheduleChangeEvent) => void) | undefined;
  const liveTasks = new Set<string>();
  const deps = {
    loadSchedules: vi.fn<() => Promise<ScheduleDefinition[]>>(),
    cron: {
      validate: vi.fn(() => true),
      schedule: vi.fn((expression: string) => {
        liveTasks.add(expression);
        return { stop: vi.fn(() => liveTasks.delete(expression)) };
      }),
    },
    runSchedule: vi.fn<(s: ScheduleDefinition) => Promise<void>>().mockResolvedValue(undefined),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    activeTasksGauge: { set: vi.fn() },
    subscribe: vi.fn(async (_channel: string, handler: (event: ScheduleChangeEvent) => void) => {
      onEvent = handler;
    }),
    env,
    onSignal: vi.fn((signal: string, handler: () => void) => {
      signals.set(signal, handler);
    }),
    closers: [vi.fn().mockResolvedValue(undefined), vi.fn().mockResolvedValue(undefined)],
    exit: vi.fn(),
  } satisfies CronModeDeps;
  return {
    deps,
    liveTasks,
    signal: (name: 'SIGTERM' | 'SIGINT') => signals.get(name)!(),
    emit: (event: ScheduleChangeEvent) => onEvent!(event),
    lastGauge: () => deps.activeTasksGauge.set.mock.lastCall?.[0],
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('runCronMode — wiring', () => {
  it('loads the schedules, plans them and reports them on the gauge', async () => {
    const ctx = setup();
    ctx.deps.loadSchedules.mockResolvedValue([weekly]);

    await runCronMode(ctx.deps);

    expect([...ctx.liveTasks]).toEqual(['0 3 * * 3']);
    expect(ctx.lastGauge()).toBe(1);
    expect(ctx.deps.logger.info).toHaveBeenCalledWith(
      '[scraper] 1 cron task(s) scheduled. Listening for schedule changes...',
    );
  });

  it('retries the initial load until the database is ready', async () => {
    const ctx = setup();
    ctx.deps.loadSchedules.mockRejectedValueOnce(dbNotReady()).mockResolvedValue([weekly]);

    const running = runCronMode(ctx.deps);
    await vi.advanceTimersByTimeAsync(1_000);
    await running;

    expect(ctx.deps.loadSchedules).toHaveBeenCalledTimes(2);
    expect(ctx.lastGauge()).toBe(1);
  });

  it('subscribes to schedule change events before the initial load and applies them', async () => {
    const ctx = setup();
    ctx.deps.loadSchedules.mockImplementation(async () => {
      expect(ctx.deps.subscribe).toHaveBeenCalledWith(SCHEDULE_CHANGED_CHANNEL, expect.any(Function));
      return [];
    });

    await runCronMode(ctx.deps);
    expect(SCHEDULE_CHANGED_CHANNEL).toBe('scraper:schedule:changed');
    ctx.emit({ action: 'created', scheduleId: 2, schedule: { ...daily, enabled: true } });

    expect([...ctx.liveTasks]).toEqual(['0 6 * * *']);
    expect(ctx.lastGauge()).toBe(1);
  });

  it('reconciles at the interval set by SCHEDULE_RECONCILE_INTERVAL_SECONDS', async () => {
    const ctx = setup({ SCHEDULE_RECONCILE_INTERVAL_SECONDS: '30' });
    ctx.deps.loadSchedules.mockResolvedValueOnce([weekly]).mockResolvedValue([weekly, daily]);

    await runCronMode(ctx.deps);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(ctx.deps.loadSchedules).toHaveBeenCalledTimes(2);
    expect(ctx.lastGauge()).toBe(2);
    ctx.signal('SIGTERM');
  });

  it('reconciles every 5 minutes by default', async () => {
    const ctx = setup();
    ctx.deps.loadSchedules.mockResolvedValue([weekly]);

    await runCronMode(ctx.deps);
    await vi.advanceTimersByTimeAsync(299_999);
    expect(ctx.deps.loadSchedules).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(ctx.deps.loadSchedules).toHaveBeenCalledTimes(2);
    ctx.signal('SIGTERM');
  });
});

describe('runCronMode — shutdown', () => {
  it('on SIGTERM or SIGINT: stops the tasks, closes every connection and exits 0', async () => {
    for (const name of ['SIGTERM', 'SIGINT'] as const) {
      const ctx = setup();
      ctx.deps.loadSchedules.mockResolvedValue([weekly]);
      await runCronMode(ctx.deps);

      ctx.signal(name);
      await vi.advanceTimersByTimeAsync(0);

      expect(ctx.liveTasks.size).toBe(0);
      expect(ctx.lastGauge()).toBe(0);
      for (const close of ctx.deps.closers) expect(close).toHaveBeenCalledTimes(1);
      expect(ctx.deps.exit).toHaveBeenCalledExactlyOnceWith(0);
    }
  });

  it('ignores a second signal received while shutting down', async () => {
    const ctx = setup();
    ctx.deps.loadSchedules.mockResolvedValue([weekly]);
    let finishClose!: () => void;
    ctx.deps.closers[0].mockReturnValue(new Promise<void>((resolve) => { finishClose = resolve; }));
    await runCronMode(ctx.deps);

    ctx.signal('SIGTERM');
    ctx.signal('SIGINT');
    finishClose();
    await vi.advanceTimersByTimeAsync(0);

    for (const close of ctx.deps.closers) expect(close).toHaveBeenCalledTimes(1);
    expect(ctx.deps.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('still closes the other connections and exits 0 when one close rejects', async () => {
    const ctx = setup();
    ctx.deps.loadSchedules.mockResolvedValue([]);
    ctx.deps.closers[0].mockRejectedValue(new Error('Connection is closed.'));
    await runCronMode(ctx.deps);

    ctx.signal('SIGTERM');
    await vi.advanceTimersByTimeAsync(0);

    expect(ctx.deps.closers[1]).toHaveBeenCalledTimes(1);
    expect(ctx.deps.logger.error).toHaveBeenCalledWith(
      expect.stringContaining('shutdown'),
      expect.any(Error),
    );
    expect(ctx.deps.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('ends the initial-load retries when stopped during them', async () => {
    const ctx = setup();
    ctx.deps.loadSchedules.mockRejectedValue(dbNotReady());

    const running = runCronMode(ctx.deps);
    await vi.advanceTimersByTimeAsync(0);
    ctx.signal('SIGTERM');
    await running;
    await vi.advanceTimersByTimeAsync(120_000);

    expect(ctx.deps.loadSchedules).toHaveBeenCalledTimes(1);
    expect(ctx.deps.logger.info).not.toHaveBeenCalledWith(expect.stringContaining('cron task(s) scheduled'));
    expect(ctx.deps.exit).toHaveBeenCalledExactlyOnceWith(0);
  });
});
