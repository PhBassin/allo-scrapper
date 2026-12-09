import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  CronScheduler,
  type CronSchedulerOptions,
  type ScheduleDefinition,
} from '../../../src/cron/cron-scheduler.js';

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
