import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  CronScheduler,
  type CronSchedulerOptions,
  type ScheduleDefinition,
  parseReconcileIntervalMs,
} from '../../../src/cron/cron-scheduler.js';
import { cronActiveTasks, registry } from '../../../src/utils/metrics.js';

// ---------------------------------------------------------------------------
// Test doubles: a fake node-cron that records every planned task
// ---------------------------------------------------------------------------

interface FakeTask {
  expression: string;
  run: () => void;
  stop: ReturnType<typeof vi.fn>;
}

function createFakeCron() {
  const tasks: FakeTask[] = [];
  return {
    tasks,
    /** Tasks that were planned and not stopped yet. */
    live: () => tasks.filter((t) => t.stop.mock.calls.length === 0),
    validate: vi.fn((expression: string) => expression !== 'not a cron'),
    schedule: vi.fn((expression: string, run: () => void) => {
      const task: FakeTask = { expression, run, stop: vi.fn() };
      tasks.push(task);
      return task;
    }),
  };
}

const weekly: ScheduleDefinition = { id: 1, name: 'Weekly Wednesday Scrape', cron_expression: '0 3 * * 3' };
const daily: ScheduleDefinition = { id: 2, name: 'Daily', cron_expression: '0 6 * * *' };

const dbNotReady = () => new Error('connect ETIMEDOUT 10.43.180.73:5432');

function setup(overrides: Partial<CronSchedulerOptions> = {}) {
  const cron = createFakeCron();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const loadSchedules = vi.fn<() => Promise<ScheduleDefinition[]>>();
  const runSchedule = vi.fn<(s: ScheduleDefinition) => Promise<void>>().mockResolvedValue(undefined);
  const scheduler = new CronScheduler({
    loadSchedules,
    cron,
    runSchedule,
    logger,
    retryInitialDelayMs: 1_000,
    retryMaxDelayMs: 8_000,
    ...overrides,
  });
  return { scheduler, cron, logger, loadSchedules, runSchedule };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// CA1 — initial load is retried with a capped exponential backoff
// ---------------------------------------------------------------------------

describe('CronScheduler.start — initial load', () => {
  it('plans every enabled schedule when the DB answers at once', async () => {
    const { scheduler, cron, loadSchedules } = setup();
    loadSchedules.mockResolvedValue([weekly, daily]);

    await expect(scheduler.start()).resolves.toBe(true);

    expect(cron.live().map((t) => t.expression)).toEqual(['0 3 * * 3', '0 6 * * *']);
    expect(scheduler.taskCount).toBe(2);
  });

  it('retries when the DB is unavailable at startup, then loads the schedules once it is available', async () => {
    const { scheduler, cron, loadSchedules, logger } = setup();
    loadSchedules
      .mockRejectedValueOnce(dbNotReady())
      .mockRejectedValueOnce(new Error('relation "scrape_schedules" does not exist'))
      .mockResolvedValue([weekly]);

    const started = scheduler.start();

    await vi.advanceTimersByTimeAsync(0);
    expect(loadSchedules).toHaveBeenCalledTimes(1);
    expect(scheduler.taskCount).toBe(0);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(loadSchedules).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(loadSchedules).toHaveBeenCalledTimes(3);

    await expect(started).resolves.toBe(true);
    expect(scheduler.taskCount).toBe(1);
    expect(cron.live().map((t) => t.expression)).toEqual(['0 3 * * 3']);
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it('doubles the delay between attempts and caps it at the maximum', async () => {
    const { scheduler, loadSchedules } = setup();
    loadSchedules.mockRejectedValue(dbNotReady());

    void scheduler.start();
    await vi.advanceTimersByTimeAsync(0);

    // Delays: 1s, 2s, 4s, 8s, then capped at 8s.
    const expectedDelays = [1_000, 2_000, 4_000, 8_000, 8_000, 8_000];
    for (const [i, delay] of expectedDelays.entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(loadSchedules).toHaveBeenCalledTimes(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(loadSchedules).toHaveBeenCalledTimes(i + 2);
    }

    scheduler.stop();
  });

  it('starts with an empty but valid schedule list (no enabled schedule)', async () => {
    const { scheduler, loadSchedules, cron } = setup();
    loadSchedules.mockResolvedValue([]);

    await expect(scheduler.start()).resolves.toBe(true);

    expect(scheduler.taskCount).toBe(0);
    expect(cron.schedule).not.toHaveBeenCalled();
  });

  it('stops retrying when the scheduler is stopped during the backoff', async () => {
    const { scheduler, loadSchedules } = setup();
    loadSchedules.mockRejectedValue(dbNotReady());

    const started = scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(loadSchedules).toHaveBeenCalledTimes(1);

    scheduler.stop();

    await expect(started).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(loadSchedules).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores a load that completes after the scheduler was stopped', async () => {
    const { scheduler, loadSchedules, cron } = setup();
    let resolveLoad!: (value: ScheduleDefinition[]) => void;
    loadSchedules.mockReturnValue(new Promise((resolve) => { resolveLoad = resolve; }));

    const started = scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    scheduler.stop();
    resolveLoad([weekly]);

    await expect(started).resolves.toBe(false);
    expect(cron.schedule).not.toHaveBeenCalled();
    expect(scheduler.taskCount).toBe(0);
  });

  it('skips a schedule whose cron expression is invalid and plans the others', async () => {
    const { scheduler, loadSchedules, cron, logger } = setup();
    loadSchedules.mockResolvedValue([{ id: 3, name: 'Broken', cron_expression: 'not a cron' }, weekly]);

    await expect(scheduler.start()).resolves.toBe(true);

    expect(scheduler.taskCount).toBe(1);
    expect(cron.live().map((t) => t.expression)).toEqual(['0 3 * * 3']);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Invalid cron expression for "Broken"'));
  });

  it('runs the schedule when its cron task fires', async () => {
    const { scheduler, loadSchedules, cron, runSchedule } = setup();
    loadSchedules.mockResolvedValue([weekly]);
    await scheduler.start();

    cron.live()[0].run();

    expect(runSchedule).toHaveBeenCalledWith(weekly);
  });

  it('logs a run that rejects instead of leaving an unhandled rejection', async () => {
    const { scheduler, loadSchedules, cron, runSchedule, logger } = setup();
    loadSchedules.mockResolvedValue([weekly]);
    runSchedule.mockRejectedValue(new Error('boom'));
    await scheduler.start();

    cron.live()[0].run();
    await vi.advanceTimersByTimeAsync(0);

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Weekly Wednesday Scrape'),
      expect.any(Error),
    );
  });

  it('stop() stops every planned cron task', async () => {
    const { scheduler, loadSchedules, cron } = setup();
    loadSchedules.mockResolvedValue([weekly, daily]);
    await scheduler.start();

    scheduler.stop();

    expect(cron.live()).toHaveLength(0);
    expect(scheduler.taskCount).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// ScheduleChangeEvent handling (Redis `scraper:schedule:changed`)
// ---------------------------------------------------------------------------

describe('CronScheduler.handleScheduleChange', () => {
  async function started(initial: ScheduleDefinition[] = []) {
    const ctx = setup();
    ctx.loadSchedules.mockResolvedValue(initial);
    await ctx.scheduler.start();
    return ctx;
  }

  it('plans a created schedule', async () => {
    const { scheduler, cron } = await started();

    scheduler.handleScheduleChange({ action: 'created', scheduleId: 2, schedule: { ...daily, enabled: true } });

    expect(scheduler.taskCount).toBe(1);
    expect(cron.live().map((t) => t.expression)).toEqual(['0 6 * * *']);
  });

  it('does not plan a created schedule that is disabled', async () => {
    const { scheduler, cron } = await started();

    scheduler.handleScheduleChange({ action: 'created', scheduleId: 2, schedule: { ...daily, enabled: false } });

    expect(scheduler.taskCount).toBe(0);
    expect(cron.schedule).not.toHaveBeenCalled();
  });

  it('replaces, never duplicates, a task when "created" arrives for an already planned schedule', async () => {
    const { scheduler, cron } = await started([daily]);

    scheduler.handleScheduleChange({ action: 'created', scheduleId: 2, schedule: { ...daily, enabled: true } });

    expect(scheduler.taskCount).toBe(1);
    expect(cron.live()).toHaveLength(1);
  });

  it('replans an updated schedule with its new expression', async () => {
    const { scheduler, cron } = await started([weekly]);

    scheduler.handleScheduleChange({
      action: 'updated',
      scheduleId: 1,
      schedule: { ...weekly, cron_expression: '0 4 * * 4', enabled: true },
    });

    expect(scheduler.taskCount).toBe(1);
    expect(cron.live().map((t) => t.expression)).toEqual(['0 4 * * 4']);
  });

  it('removes a schedule that was updated to disabled', async () => {
    const { scheduler, cron } = await started([weekly]);

    scheduler.handleScheduleChange({ action: 'updated', scheduleId: 1, schedule: { ...weekly, enabled: false } });

    expect(scheduler.taskCount).toBe(0);
    expect(cron.live()).toHaveLength(0);
  });

  it('removes a deleted schedule', async () => {
    const { scheduler, cron } = await started([weekly, daily]);

    scheduler.handleScheduleChange({ action: 'deleted', scheduleId: 1 });

    expect(scheduler.taskCount).toBe(1);
    expect(cron.live().map((t) => t.expression)).toEqual(['0 6 * * *']);
  });

  it('drops the task when an update carries an invalid expression', async () => {
    const { scheduler, cron, logger } = await started([weekly]);

    scheduler.handleScheduleChange({
      action: 'updated',
      scheduleId: 1,
      schedule: { ...weekly, cron_expression: 'not a cron', enabled: true },
    });

    // The old expression is no longer the Schedule's: it is dropped, and the invalid one is not planned.
    expect(scheduler.taskCount).toBe(0);
    expect(cron.live()).toHaveLength(0);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Invalid cron expression'));
  });

  it('ignores events once the scheduler is stopped', async () => {
    const { scheduler, cron } = await started();
    scheduler.stop();

    scheduler.handleScheduleChange({ action: 'created', scheduleId: 2, schedule: { ...daily, enabled: true } });

    expect(scheduler.taskCount).toBe(0);
    expect(cron.schedule).not.toHaveBeenCalled();
  });

  it('applies events received while the initial load is still retrying', async () => {
    const { scheduler, loadSchedules, cron } = setup();
    // The admin creates `weekly` while the DB read is failing; the next read sees it.
    loadSchedules.mockRejectedValueOnce(dbNotReady()).mockResolvedValue([weekly, daily]);

    const startPromise = scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    scheduler.handleScheduleChange({ action: 'created', scheduleId: 1, schedule: { ...weekly, enabled: true } });
    expect(scheduler.taskCount).toBe(1);

    await vi.advanceTimersByTimeAsync(1_000);
    await startPromise;

    // One task per Schedule: the event's task is not planned a second time.
    expect(cron.live().map((t) => t.expression).sort()).toEqual(['0 3 * * 3', '0 6 * * *']);
  });
});

// ---------------------------------------------------------------------------
// CA2 — periodic reconciliation with the database
// ---------------------------------------------------------------------------

describe('CronScheduler — periodic reconciliation', () => {
  const INTERVAL = 300_000;

  async function startedWith(initial: ScheduleDefinition[]) {
    const ctx = setup({ reconcileIntervalMs: INTERVAL });
    ctx.loadSchedules.mockResolvedValueOnce(initial);
    await ctx.scheduler.start();
    return ctx;
  }

  it('adds a schedule that appeared in the DB (e.g. a missed Redis event)', async () => {
    const { scheduler, loadSchedules, cron } = await startedWith([weekly]);
    loadSchedules.mockResolvedValue([weekly, daily]);

    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(scheduler.taskCount).toBe(2);
    expect(cron.live().map((t) => t.expression)).toEqual(['0 3 * * 3', '0 6 * * *']);
    scheduler.stop();
  });

  it('removes a schedule deleted or disabled in the DB', async () => {
    const { scheduler, loadSchedules, cron } = await startedWith([weekly, daily]);
    loadSchedules.mockResolvedValue([daily]);

    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(scheduler.taskCount).toBe(1);
    expect(cron.live().map((t) => t.expression)).toEqual(['0 6 * * *']);
    scheduler.stop();
  });

  it('replans a schedule whose cron expression changed', async () => {
    const { scheduler, loadSchedules, cron } = await startedWith([weekly]);
    loadSchedules.mockResolvedValue([{ ...weekly, cron_expression: '30 2 * * 3' }]);

    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(cron.live().map((t) => t.expression)).toEqual(['30 2 * * 3']);
    scheduler.stop();
  });

  it('leaves an unchanged schedule untouched (no stop/replan churn)', async () => {
    const { scheduler, loadSchedules, cron } = await startedWith([weekly]);
    loadSchedules.mockResolvedValue([{ ...weekly }]);

    await vi.advanceTimersByTimeAsync(INTERVAL * 3);

    expect(cron.schedule).toHaveBeenCalledTimes(1);
    expect(cron.tasks[0].stop).not.toHaveBeenCalled();
    scheduler.stop();
  });

  it('keeps the current tasks when the DB read fails during a reconciliation', async () => {
    const { scheduler, loadSchedules, cron, logger } = await startedWith([weekly, daily]);
    loadSchedules.mockRejectedValue(dbNotReady());

    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(loadSchedules).toHaveBeenCalledTimes(2);
    expect(scheduler.taskCount).toBe(2);
    expect(cron.live()).toHaveLength(2);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('reconcile'), expect.any(Error));
    scheduler.stop();
  });

  it('keeps reconciling after a failed reconciliation', async () => {
    const { scheduler, loadSchedules } = await startedWith([weekly]);
    loadSchedules.mockRejectedValueOnce(dbNotReady()).mockResolvedValue([weekly, daily]);

    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(scheduler.taskCount).toBe(1);

    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(scheduler.taskCount).toBe(2);
    scheduler.stop();
  });

  it('starts reconciling only after the initial load succeeded', async () => {
    const { scheduler, loadSchedules } = setup({ reconcileIntervalMs: INTERVAL });
    loadSchedules.mockRejectedValueOnce(dbNotReady()).mockResolvedValue([weekly]);

    const started = scheduler.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await started;
    expect(loadSchedules).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(INTERVAL - 1);
    expect(loadSchedules).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(loadSchedules).toHaveBeenCalledTimes(3);
    scheduler.stop();
  });

  it('never runs two reconciliations at once when the DB is slow', async () => {
    const { scheduler, loadSchedules } = await startedWith([weekly]);
    loadSchedules.mockReturnValue(new Promise(() => {})); // never answers

    await vi.advanceTimersByTimeAsync(INTERVAL * 5);

    expect(loadSchedules).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });

  it('does not let a snapshot read before an event undo that event', async () => {
    const { scheduler, loadSchedules, cron } = await startedWith([weekly]);
    let resolveLoad!: (value: ScheduleDefinition[]) => void;
    loadSchedules.mockReturnValueOnce(new Promise((resolve) => { resolveLoad = resolve; }));

    await vi.advanceTimersByTimeAsync(INTERVAL); // reconciliation in flight
    scheduler.handleScheduleChange({ action: 'created', scheduleId: 2, schedule: { ...daily, enabled: true } });
    scheduler.handleScheduleChange({
      action: 'updated',
      scheduleId: 1,
      schedule: { ...weekly, cron_expression: '30 2 * * 3', enabled: true },
    });
    resolveLoad([weekly]); // stale: read before both events
    await vi.advanceTimersByTimeAsync(0);

    expect(cron.live().map((t) => t.expression).sort()).toEqual(['0 6 * * *', '30 2 * * 3']);
    scheduler.stop();
  });

  it('stops reconciling on stop(), even with a reconciliation in flight', async () => {
    const { scheduler, loadSchedules, cron } = await startedWith([weekly]);
    let resolveLoad!: (value: ScheduleDefinition[]) => void;
    loadSchedules.mockReturnValueOnce(new Promise((resolve) => { resolveLoad = resolve; }));

    await vi.advanceTimersByTimeAsync(INTERVAL);
    scheduler.stop();
    resolveLoad([weekly, daily]);
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);

    expect(loadSchedules).toHaveBeenCalledTimes(2);
    expect(cron.live()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('logs an invalid expression once, not at every reconciliation', async () => {
    const broken = { id: 3, name: 'Broken', cron_expression: 'not a cron' };
    const { scheduler, loadSchedules, logger } = await startedWith([broken]);
    loadSchedules.mockResolvedValue([broken]);

    await vi.advanceTimersByTimeAsync(INTERVAL * 3);

    expect(logger.error).toHaveBeenCalledTimes(1);
    scheduler.stop();
  });
});

describe('parseReconcileIntervalMs', () => {
  const logger = { warn: vi.fn() };

  beforeEach(() => logger.warn.mockClear());

  it('defaults to 5 minutes when the variable is unset or empty', () => {
    expect(parseReconcileIntervalMs(undefined, logger)).toBe(300_000);
    expect(parseReconcileIntervalMs('', logger)).toBe(300_000);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('reads a number of seconds', () => {
    expect(parseReconcileIntervalMs('60', logger)).toBe(60_000);
    expect(parseReconcileIntervalMs(' 120 ', logger)).toBe(120_000);
  });

  it.each(['abc', '1.5', '0', '-10', '5m', '99999999'])('falls back to the default and warns on %j', (raw) => {
    expect(parseReconcileIntervalMs(raw, logger)).toBe(300_000);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('SCHEDULE_RECONCILE_INTERVAL_SECONDS'));
  });
});

// ---------------------------------------------------------------------------
// CA3 — active cron tasks exposed as a Prometheus gauge
// ---------------------------------------------------------------------------

describe('CronScheduler — active tasks gauge', () => {
  const INTERVAL = 300_000;

  async function gaugeValue(): Promise<number | undefined> {
    return (await cronActiveTasks.get()).values[0]?.value;
  }

  function setupWithGauge() {
    cronActiveTasks.set(-1); // sentinel: proves the scheduler wrote it
    return setup({ activeTasksGauge: cronActiveTasks, reconcileIntervalMs: INTERVAL });
  }

  it('is exported on the scraper metrics registry', async () => {
    expect(await registry.metrics()).toContain('# TYPE scraper_cron_active_tasks gauge');
  });

  it('is 0 while the initial load is failing, so "no task" can be alerted on', async () => {
    const { scheduler, loadSchedules } = setupWithGauge();
    loadSchedules.mockRejectedValue(dbNotReady());

    void scheduler.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(await gaugeValue()).toBe(0);
    scheduler.stop();
  });

  it('follows the initial load, the reconciliation and the events', async () => {
    const { scheduler, loadSchedules } = setupWithGauge();
    loadSchedules.mockResolvedValueOnce([weekly]);

    await scheduler.start();
    expect(await gaugeValue()).toBe(1);

    loadSchedules.mockResolvedValue([weekly, daily]);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(await gaugeValue()).toBe(2);

    scheduler.handleScheduleChange({ action: 'deleted', scheduleId: 2 });
    expect(await gaugeValue()).toBe(1);

    scheduler.handleScheduleChange({ action: 'created', scheduleId: 3, schedule: { ...daily, id: 3, enabled: true } });
    expect(await gaugeValue()).toBe(2);

    scheduler.handleScheduleChange({ action: 'updated', scheduleId: 3, schedule: { ...daily, id: 3, enabled: false } });
    expect(await gaugeValue()).toBe(1);

    scheduler.stop();
    expect(await gaugeValue()).toBe(0);
  });
});
