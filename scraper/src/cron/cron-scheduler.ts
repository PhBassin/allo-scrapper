import type { ScheduleChangeEvent } from 'allo-scrapper-scraper-protocol';
import type { ScrapeSchedule } from '../db/schedule-queries.js';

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
}

export const DEFAULT_RETRY_INITIAL_DELAY_MS = 1_000;
export const DEFAULT_RETRY_MAX_DELAY_MS = 60_000;

function isSameSchedule(a: ScheduleDefinition | undefined, b: ScheduleDefinition): boolean {
  return a !== undefined && a.name === b.name && a.cron_expression === b.cron_expression;
}

interface CronTask {
  schedule: ScheduleDefinition;
  handle: CronTaskHandle;
}

/**
 * Owns the in-process cron tasks of the scraper's cron mode: one task per
 * enabled Schedule. The initial load of the Schedules is retried with a
 * capped exponential backoff until it succeeds, so the cron mode does not
 * depend on the database (or its migrations) being ready first.
 */
export class CronScheduler {
  private readonly tasks = new Map<number, CronTask>();
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private wakeUp: (() => void) | null = null;

  constructor(private readonly options: CronSchedulerOptions) {}

  get taskCount(): number {
    return this.tasks.size;
  }

  /**
   * Loads the enabled Schedules and plans them, retrying until the load
   * succeeds. Resolves `true` once loaded, `false` if stopped before.
   */
  async start(): Promise<boolean> {
    const initialDelay = this.options.retryInitialDelayMs ?? DEFAULT_RETRY_INITIAL_DELAY_MS;
    const maxDelay = this.options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS;
    let delay = initialDelay;

    while (!this.stopped) {
      try {
        const schedules = await this.options.loadSchedules();
        if (this.stopped) break;
        this.apply(schedules);
        this.options.logger.info(`[scraper] Loaded ${this.tasks.size} schedule(s) from database`);
        return true;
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

    this.unplan(scheduleId);
    if (action === 'deleted') {
      this.options.logger.info(`[scraper] Removed schedule task: id=${scheduleId}`);
    } else if (schedule && schedule.enabled !== false) {
      this.plan({ id: scheduleId, name: schedule.name, cron_expression: schedule.cron_expression });
    } else {
      this.options.logger.info(`[scraper] Schedule ${scheduleId} is disabled, not scheduling`);
    }
  }

  /** Stops every cron task and any pending retry. */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.wakeUp?.();
    for (const id of [...this.tasks.keys()]) this.unplan(id);
  }

  /** Makes the planned tasks match `schedules`. */
  private apply(schedules: ScheduleDefinition[]): void {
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
      logger.error(`[scraper] Invalid cron expression for "${schedule.name}": ${schedule.cron_expression}`);
      return;
    }
    logger.info(`[scraper] Scheduling "${schedule.name}" with cron: ${schedule.cron_expression}`);
    const handle = cron.schedule(schedule.cron_expression, () => this.run(schedule));
    this.tasks.set(schedule.id, { schedule, handle });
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
        this.timer = null;
        this.wakeUp = null;
        resolve();
      };
      this.timer = setTimeout(this.wakeUp, ms);
    });
  }
}
