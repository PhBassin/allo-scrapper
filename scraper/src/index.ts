import { logger } from './utils/logger.js';
import { registry, cronActiveTasks, scrapeJobsTotal, scrapeDurationSeconds, moviesScrapedTotal, showtimesScrapedTotal } from './utils/metrics.js';
import { initTracing } from './utils/tracer.js';

import { trySweepOrphanReports } from 'allo-scrapper-scraper-protocol';
import { runScraper, addTheaterAndScrape, type ProgressPublisher } from './scraper/index.js';
import { getRedisPublisher, getRedisConsumer, getRedisSubscriber, disconnectRedis, type ScrapeJob, type ScrapeJobScrape, type ScrapeJobAddTheater } from './redis/client.js';
import { db } from './db/client.js';
import { createScrapeReport, pickUpScrapeReport, updateScrapeReport } from './db/report-queries.js';
import { getEnabledSchedules, updateScheduleRunStatus } from './db/schedule-queries.js';
import type { ScheduleDefinition } from './cron/cron-scheduler.js';
import { runCronMode } from './cron/cron-mode.js';
import { completeScrapeReport, failScrapeReport } from './scraper/report-status.js';
import { withHeartbeat } from './scraper/heartbeat.js';

// ---------------------------------------------------------------------------
// Metrics HTTP server (always-on, port 9091)
// ---------------------------------------------------------------------------

const METRICS_PORT = parseInt(process.env.METRICS_PORT ?? '9091', 10);

async function startMetricsServer(): Promise<void> {
  const { default: express } = await import('express');
  const metricsApp = express();

  metricsApp.get('/metrics', async (_req, res) => {
    try {
      res.set('Content-Type', registry.contentType);
      res.end(await registry.metrics());
    } catch (err) {
      res.status(500).end(String(err));
    }
  });

  metricsApp.listen(METRICS_PORT, () => {
    logger.info(`Metrics server listening on port ${METRICS_PORT}`);
  });
}


// ---------------------------------------------------------------------------
// Mode detection
// ---------------------------------------------------------------------------

/**
 * RUN_MODE controls how this container behaves:
 *  - "oneshot"  : Pop one job from Redis queue, execute it, then exit. (default)
 *  - "consumer" : Long-running process that polls Redis queue continuously.
 *  - "cron"     : Long-running process that runs the enabled Schedules (the
 *                 scrape_schedules table, managed in the admin). Retries their
 *                 initial load until the DB is ready, reconciles them every
 *                 SCHEDULE_RECONCILE_INTERVAL_SECONDS and applies the Redis
 *                 ScheduleChangeEvents (see cron/cron-mode.ts).
 *  - "direct"   : Run scraper immediately once and exit (for local dev / manual use).
 */
type RunMode = 'oneshot' | 'consumer' | 'cron' | 'direct';

const RUN_MODE: RunMode = (process.env.RUN_MODE as RunMode) ?? 'oneshot';

// ---------------------------------------------------------------------------
// Job executor
// ---------------------------------------------------------------------------

export async function executeJob(job: ScrapeJob): Promise<void> {
  const publisher = getRedisPublisher();
  // Support legacy jobs that predate the discriminated union (no 'type' field)
  const jobType = ('type' in job) ? job.type : 'scrape';

  let mayRun = true;
  try {
    mayRun = await pickUpScrapeReport(db, job.reportId);
  } catch (err) {
    logger.warn(`[scraper] Could not update report ${job.reportId}:`, err);
  }
  if (!mayRun) {
    logger.warn(`[scraper] Job ${job.reportId} skipped: it was lost, and its pairs are scraped by another report`);
    return;
  }

  await withHeartbeat(db, job.reportId, () =>
    jobType === 'add_theater'
      ? runAddTheaterJob(job as ScrapeJobAddTheater, publisher)
      : runScrapeJob(job as ScrapeJobScrape, publisher)
  );
}

async function runAddTheaterJob(job: ScrapeJobAddTheater, publisher: ProgressPublisher): Promise<void> {
  try {
    await addTheaterAndScrape(db, job.url, publisher);
    await updateScrapeReport(db, job.reportId, {
      status: 'success',
      completed_at: new Date().toISOString(),
      errors: [],
    });
    logger.info(`[scraper] add_theater job ${job.reportId} completed successfully`);
  } catch (err) {
    logger.error(`[scraper] add_theater job ${job.reportId} failed:`, err);
    await failScrapeReport(db, job.reportId, err);
  }
}

async function runScrapeJob(job: ScrapeJobScrape, publisher: ProgressPublisher): Promise<void> {
  const durationTimer = scrapeDurationSeconds.startTimer({ theater: 'all' });

  try {
    // The report id rides along so every (theater, date) pair is recorded as a
    // ScrapeAttempt of this report — the basis of its status and of Resume.
    const summary = await runScraper(publisher, { ...job.options, reportId: job.reportId });

    durationTimer();
    moviesScrapedTotal.inc({ theater: 'all' }, summary.total_movies);
    showtimesScrapedTotal.inc({ theater: 'all' }, summary.total_showtimes);

    const status = await completeScrapeReport(db, job.reportId, summary, {
      resumeMode: job.options?.resumeMode,
    });
    scrapeJobsTotal.inc({ status, trigger: job.triggerType });

    logger.info(`[scraper] Job ${job.reportId} completed with status: ${status}`);
  } catch (err) {
    logger.error(`[scraper] Job ${job.reportId} failed:`, err);
    scrapeJobsTotal.inc({ status: 'failed', trigger: job.triggerType });
    await failScrapeReport(db, job.reportId, err);
  }
}

// ---------------------------------------------------------------------------
// Oneshot mode: pop one job and exit
// ---------------------------------------------------------------------------

async function runOneshot(startupSweep: Promise<void>): Promise<void> {
  logger.info('[scraper] Mode: oneshot');
  const consumer = getRedisConsumer();

  // Use a non-blocking pop (LPOP) for oneshot
  const { default: Redis } = await import('ioredis');
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');

  try {
    const raw = await redis.lpop('scrape:jobs');
    if (!raw) {
      logger.info('[scraper] No job in queue. Exiting.');
      return;
    }

    const job: ScrapeJob = JSON.parse(raw);
    logger.info(`[scraper] Processing job: reportId=${job.reportId}`);
    await executeJob(job);
  } finally {
    await redis.quit();
    await disconnectRedis();
    await startupSweep;
    await db.end();
  }
}

// ---------------------------------------------------------------------------
// Consumer mode: long-running queue consumer
// ---------------------------------------------------------------------------

async function runConsumer(): Promise<void> {
  logger.info('[scraper] Mode: consumer (long-running)');
  const consumer = getRedisConsumer();

  // Graceful shutdown
  process.on('SIGTERM', async () => {
    logger.info('[scraper] SIGTERM received, shutting down...');
    consumer.stop();
    await disconnectRedis();
    await db.end();
    process.exit(0);
  });

  process.on('SIGINT', async () => {
    logger.info('[scraper] SIGINT received, shutting down...');
    consumer.stop();
    await disconnectRedis();
    await db.end();
    process.exit(0);
  });

  await consumer.start(async (job) => {
    await executeJob(job);
  });
}

// ---------------------------------------------------------------------------
// Cron mode: scheduled scraping with dynamic reload
// ---------------------------------------------------------------------------

async function runCron(): Promise<void> {
  const { default: cron } = await import('node-cron');

  async function executeSchedule(schedule: ScheduleDefinition): Promise<void> {
    logger.info(`[scraper] Cron triggered for "${schedule.name}", starting scrape...`);

    let reportId: number;
    try {
      reportId = await createScrapeReport(db, 'cron');
    } catch (err) {
      logger.error('[scraper] Failed to create scrape report:', err);
      return;
    }

    const publisher = getRedisPublisher();

    try {
      const status = await withHeartbeat(db, reportId, async () => {
        const summary = await runScraper(publisher, { reportId });
        return completeScrapeReport(db, reportId, summary, { scheduleId: schedule.id });
      });

      logger.info(`[scraper] Cron scrape for "${schedule.name}" completed: ${status}`);
    } catch (err) {
      logger.error(`[scraper] Cron scrape for "${schedule.name}" failed:`, err);
      await failScrapeReport(db, reportId, err);
      await updateScheduleRunStatus(db, schedule.id, 'failed').catch(() => {});
    }
  }

  await runCronMode({
    loadSchedules: () => getEnabledSchedules(db),
    cron,
    runSchedule: executeSchedule,
    logger,
    activeTasksGauge: cronActiveTasks,
    subscribe: (channel, handler) => getRedisSubscriber().subscribe(channel, handler),
    env: process.env,
    onSignal: (signal, handler) => process.on(signal, handler),
    closers: [disconnectRedis, () => db.end()],
    exit: (code) => process.exit(code),
  });
}

// ---------------------------------------------------------------------------
// Direct mode: run once immediately and exit
// ---------------------------------------------------------------------------

async function runDirect(startupSweep: Promise<void>): Promise<void> {
  logger.info('[scraper] Mode: direct (immediate one-time run)');

  let reportId: number | undefined;
  try {
    reportId = await createScrapeReport(db, 'manual');
  } catch (err) {
    logger.error('[scraper] Failed to create scrape report:', err);
  }

  try {
    const publisher = getRedisPublisher();
    if (reportId === undefined) {
      await runScraper(publisher, undefined);
    } else {
      const id = reportId;
      await withHeartbeat(db, id, async () => {
        const summary = await runScraper(publisher, { reportId: id });
        await completeScrapeReport(db, id, summary);
      });
    }

    logger.info('[scraper] Direct run completed.');
  } catch (err) {
    if (reportId !== undefined) await failScrapeReport(db, reportId, err);
    throw err;
  } finally {
    await disconnectRedis();
    await startupSweep;
    await db.end();
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  logger.info(`[scraper] Starting in ${RUN_MODE} mode...`);

  // Initialise distributed tracing (OTLP → Tempo)
  initTracing();

  // Start metrics HTTP endpoint (non-blocking)
  await startMetricsServer();

  // Close what a previous container left behind. Not awaited here: the database
  // may not be ready yet. The modes that end wait for it before they close the
  // database; it never rejects.
  const startupSweep = trySweepOrphanReports(db, logger);

  switch (RUN_MODE) {
    case 'oneshot':
      await runOneshot(startupSweep);
      break;
    case 'consumer':
      await runConsumer();
      break;
    case 'cron':
      await runCron();
      break;
    case 'direct':
      await runDirect(startupSweep);
      break;
    default:
      throw new Error(`Unknown RUN_MODE: ${RUN_MODE}`);
  }
}

main().catch((err) => {
  logger.error('[scraper] Fatal error:', err);
  process.exit(1);
});
