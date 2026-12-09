import type { ScheduleChangeEvent } from 'allo-scrapper-scraper-protocol';
import type { ScrapeSchedule } from '../db/schedule-queries.js';
import { parseStrictInt } from '../utils/number.js';

/** The part of a Schedule row the cron mode needs to plan and run it. */
export type ScheduleDefinition = Pick<ScrapeSchedule, 'id' | 'name' | 'cron_expression'>;

export interface CronTaskHandle {
  stop(): void;
}

export interface CronSchedulerOptions {
  /** Reads the enabled Schedules (`getEnabledSchedules(db)` in production). */
  loadSchedules(): Promise<ScheduleDefinition[]>;
  /** The cron engine (`node-cron` in production). */
  cron: {
    validate(expression: string): boolean;
    schedule(expression: string, run: () => void): CronTaskHandle;
  };
  /** Runs one scheduled scrape when its cron task fires. */
  runSchedule(schedule: ScheduleDefinition): Promise<void>;
  logger: {
    info(message: string, ...meta: unknown[]): void;
    warn(message: string, ...meta: unknown[]): void;
    error(message: string, ...meta: unknown[]): void;
  };
  /** Delay before the first retry of a failed initial load. */
  retryInitialDelayMs?: number;
  /** Upper bound of the exponential backoff between retries. */
  retryMaxDelayMs?: number;
  /** Period of the reconciliation with the database. */
  reconcileIntervalMs?: number;
  /** Receives the number of active cron tasks whenever it may have changed. */
  activeTasksGauge?: { set(value: number): void };
}

export const DEFAULT_RETRY_INITIAL_DELAY_MS = 1_000;
export const DEFAULT_RETRY_MAX_DELAY_MS = 60_000;
export const DEFAULT_RECONCILE_INTERVAL_MS = 5 * 60_000;

/** Longest delay `setTimeout` accepts; anything above fires at once. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export const RECONCILE_INTERVAL_ENV = 'SCHEDULE_RECONCILE_INTERVAL_SECONDS';

/**
 * Reads `SCHEDULE_RECONCILE_INTERVAL_SECONDS` (a positive whole number of
 * seconds). Unset or empty gives the 5-minute default; an invalid value is
 * reported and also gives the default.
 */
export function parseReconcileIntervalMs(
  raw: string | undefined,
  logger: { warn(message: string): void },
): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_RECONCILE_INTERVAL_MS;

  const seconds = parseStrictInt(raw);
  if (Number.isNaN(seconds) || seconds <= 0 || seconds * 1_000 > MAX_TIMER_DELAY_MS) {
    logger.warn(
      `[scraper] Invalid ${RECONCILE_INTERVAL_ENV}="${raw}" (expected a positive number of seconds), ` +
        `using ${DEFAULT_RECONCILE_INTERVAL_MS / 1_000} s`,
    );
    return DEFAULT_RECONCILE_INTERVAL_MS;
  }
  return seconds * 1_000;
}

function isSameSchedule(a: ScheduleDefinition | undefined, b: ScheduleDefinition): boolean {
  return a !== undefined && a.name === b.name && a.cron_expression === b.cron_expression;
}

interface CronTask {
  schedule: ScheduleDefinition;
  handle: CronTaskHandle;
}

/**
 * Owns the in-process cron tasks of the scraper's cron mode: one task per
 * enabled Schedule.
 *
 * - The initial load of the Schedules is retried with a capped exponential
 *   backoff until it succeeds, so the cron mode does not depend on the
 *   database (or its migrations) being ready first.
 * - A ScheduleChangeEvent applies an admin change at once.
 * - Schedule reconciliation re-reads the Schedules periodically and makes the
 *   tasks match them, so a missed event or a transient outage cannot leave the
 *   scheduler stale. A failed read leaves the tasks as they are.
 */
export class CronScheduler {
  private readonly tasks = new Map<number, CronTask>();
  /** Invalid expressions already reported, by Schedule id. */
  private readonly rejected = new Map<number, string>();
  /** Schedules changed by an event while a database read is in flight. */
  private changedDuringLoad: Set<number> | null = null;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private wakeUp: (() => void) | null = null;

  constructor(private readonly options: CronSchedulerOptions) {}

  get taskCount(): number {
    return this.tasks.size;
  }

  /**
   * Loads the enabled Schedules and plans them, retrying until the load
   * succeeds, then starts the periodic reconciliation. Resolves `true` once
   * loaded, `false` if stopped before.
   */
  async start(): Promise<boolean> {
    const maxDelay = this.options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS;
    let delay = this.options.retryInitialDelayMs ?? DEFAULT_RETRY_INITIAL_DELAY_MS;
    this.reportTaskCount();

    while (!this.stopped) {
      try {
        if (await this.syncWithDatabase()) {
          this.options.logger.info(`[scraper] Loaded ${this.tasks.size} schedule(s) from database`);
          this.scheduleReconciliation();
          return true;
        }
        break; // stopped while loading
      } catch (err) {
        if (this.stopped) break;
        this.options.logger.warn(
          `[scraper] Failed to load schedules from database, retrying in ${delay} ms:`,
          err,
        );
      }
      await this.sleep(delay);
      delay = Math.min(delay * 2, maxDelay);
    }
    return false;
  }

  /** Applies a ScheduleChangeEvent published by the server after an admin edit. */
  handleScheduleChange(event: ScheduleChangeEvent): void {
    if (this.stopped) return;
    const { action, scheduleId, schedule } = event;
    this.options.logger.info(`[scraper] Received schedule change event: ${action} for schedule ${scheduleId}`);
    this.changedDuringLoad?.add(scheduleId);

    this.unplan(scheduleId);
    if (action === 'deleted') {
      this.options.logger.info(`[scraper] Removed schedule task: id=${scheduleId}`);
    } else if (schedule && schedule.enabled !== false) {
      this.plan({ id: scheduleId, name: schedule.name, cron_expression: schedule.cron_expression });
    } else {
      this.options.logger.info(`[scraper] Schedule ${scheduleId} is disabled, not scheduling`);
    }
    this.reportTaskCount();
  }

  /** Stops every cron task, any pending retry and the reconciliation. */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.wakeUp?.();
    for (const id of [...this.tasks.keys()]) this.unplan(id);
    this.reportTaskCount();
  }

  /**
   * Reads the enabled Schedules and makes the tasks match them. Throws when
   * the read fails (tasks untouched); returns `false` if stopped meanwhile.
   */
  private async syncWithDatabase(): Promise<boolean> {
    const changed = new Set<number>();
    this.changedDuringLoad = changed;
    let schedules: ScheduleDefinition[];
    try {
      schedules = await this.options.loadSchedules();
    } finally {
      this.changedDuringLoad = null;
    }
    if (this.stopped) return false;
    // An event received during the read is newer than the snapshot: keep it.
    this.apply(schedules.filter((s) => !changed.has(s.id)), changed);
    this.reportTaskCount();
    return true;
  }

  private scheduleReconciliation(): void {
    const interval = this.options.reconcileIntervalMs ?? DEFAULT_RECONCILE_INTERVAL_MS;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.reconcile();
    }, interval);
  }

  private async reconcile(): Promise<void> {
    try {
      await this.syncWithDatabase();
    } catch (err) {
      this.options.logger.warn('[scraper] Failed to reconcile schedules with the database, keeping current tasks:', err);
    }
    // Next run only once this one is over: two reconciliations never overlap.
    if (!this.stopped) this.scheduleReconciliation();
  }

  /** Makes the tasks match `schedules`, leaving the ids in `keep` alone. */
  private apply(schedules: ScheduleDefinition[], keep: ReadonlySet<number>): void {
    const enabled = new Set(schedules.map((s) => s.id));
    for (const id of [...this.tasks.keys()]) {
      if (!enabled.has(id) && !keep.has(id)) {
        this.unplan(id);
        this.options.logger.info(`[scraper] Removed schedule task: id=${id} (no longer enabled in database)`);
      }
    }
    for (const id of [...this.rejected.keys()]) {
      if (!enabled.has(id)) this.rejected.delete(id);
    }
    for (const schedule of schedules) {
      if (!isSameSchedule(this.tasks.get(schedule.id)?.schedule, schedule)) {
        this.plan(schedule);
      }
    }
  }

  /** Plans `schedule`, replacing the task already planned for its id. */
  private plan(schedule: ScheduleDefinition): void {
    const { cron, logger } = this.options;
    this.unplan(schedule.id);
    if (!cron.validate(schedule.cron_expression)) {
      if (this.rejected.get(schedule.id) !== schedule.cron_expression) {
        logger.error(`[scraper] Invalid cron expression for "${schedule.name}": ${schedule.cron_expression}`);
        this.rejected.set(schedule.id, schedule.cron_expression);
      }
      return;
    }
    this.rejected.delete(schedule.id);
    logger.info(`[scraper] Scheduling "${schedule.name}" with cron: ${schedule.cron_expression}`);
    const handle = cron.schedule(schedule.cron_expression, () => this.run(schedule));
    this.tasks.set(schedule.id, { schedule, handle });
  }

  private reportTaskCount(): void {
    this.options.activeTasksGauge?.set(this.tasks.size);
  }

  private unplan(id: number): void {
    this.tasks.get(id)?.handle.stop();
    this.tasks.delete(id);
  }

  private run(schedule: ScheduleDefinition): void {
    this.options.runSchedule(schedule).catch((err) => {
      this.options.logger.error(`[scraper] Cron scrape for "${schedule.name}" failed:`, err);
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.wakeUp = () => {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.wakeUp = null;
        resolve();
      };
      this.timer = setTimeout(this.wakeUp, ms);
    });
  }
}
