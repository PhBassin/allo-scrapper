import type { ScheduleChangeEvent } from 'allo-scrapper-scraper-protocol';
import {
  CronScheduler,
  parseReconcileIntervalMs,
  RECONCILE_INTERVAL_ENV,
  type CronSchedulerOptions,
} from './cron-scheduler.js';

/** Redis pub/sub channel of the ScheduleChangeEvents. */
export const SCHEDULE_CHANGED_CHANNEL = 'scraper:schedule:changed';

/** Everything the cron mode touches outside the CronScheduler, injected for tests. */
export interface CronModeDeps {
  /** Reads the enabled Schedules (`getEnabledSchedules(db)`). */
  loadSchedules: CronSchedulerOptions['loadSchedules'];
  /** The cron engine (`node-cron`). */
  cron: CronSchedulerOptions['cron'];
  /** Runs one scheduled scrape. */
  runSchedule: CronSchedulerOptions['runSchedule'];
  logger: CronSchedulerOptions['logger'];
  /** `scraper_cron_active_tasks`. */
  activeTasksGauge: { set(value: number): void };
  /** Subscribes to a Redis channel of ScheduleChangeEvents. */
  subscribe(channel: string, handler: (event: ScheduleChangeEvent) => void): Promise<void>;
  /** Environment (`process.env`): reads SCHEDULE_RECONCILE_INTERVAL_SECONDS. */
  env: Record<string, string | undefined>;
  /** Registers a process signal handler (`process.on`). */
  onSignal(signal: 'SIGTERM' | 'SIGINT', handler: () => void): void;
  /** Connections to close on shutdown (Redis, PostgreSQL), each tried once. */
  closers: Array<() => Promise<unknown>>;
  /** Ends the process (`process.exit`). */
  exit(code: number): void;
}

/**
 * Runs the scraper's cron mode (`RUN_MODE=cron`): plans the enabled Schedules
 * with a CronScheduler, applies the ScheduleChangeEvents and shuts down on
 * SIGTERM/SIGINT. Resolves once the initial load is over (or was stopped);
 * the cron tasks and the reconciliation then keep the process alive.
 */
export async function runCronMode(deps: CronModeDeps): Promise<void> {
  const { logger } = deps;
  const scheduler = new CronScheduler({
    loadSchedules: deps.loadSchedules,
    cron: deps.cron,
    runSchedule: deps.runSchedule,
    logger,
    reconcileIntervalMs: parseReconcileIntervalMs(deps.env[RECONCILE_INTERVAL_ENV], logger),
    activeTasksGauge: deps.activeTasksGauge,
  });

  // Registered before the initial load: a stop must also end its retries.
  let shuttingDown = false;
  async function shutdown(): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('[scraper] Shutting down cron mode...');
    try {
      scheduler.stop();
      for (const close of deps.closers) {
        await close().catch((err) => logger.error('[scraper] Error during cron mode shutdown:', err));
      }
    } finally {
      deps.exit(0);
    }
  }
  deps.onSignal('SIGTERM', () => void shutdown());
  deps.onSignal('SIGINT', () => void shutdown());

  // Subscribed first, so that an admin change made while the initial load is
  // still retrying is not lost.
  await deps.subscribe(SCHEDULE_CHANGED_CHANNEL, (event) => scheduler.handleScheduleChange(event));

  if (await scheduler.start()) {
    logger.info(`[scraper] ${scheduler.taskCount} cron task(s) scheduled. Listening for schedule changes...`);
  }
}
