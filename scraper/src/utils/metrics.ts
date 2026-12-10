import { Registry, Counter, Gauge, Histogram, collectDefaultMetrics } from 'prom-client';

/**
 * Prometheus metrics registry for the scraper microservice.
 * Exposes scrape performance and throughput metrics.
 */
export const registry = new Registry();

// Collect default Node.js metrics (heap, event loop lag, GC, etc.)
collectDefaultMetrics({ register: registry, prefix: 'ics_scraper_' });

// ---------------------------------------------------------------------------
// Business metrics
// ---------------------------------------------------------------------------

/** Total number of scrape jobs executed, labeled by status and trigger type. */
export const scrapeJobsTotal = new Counter({
  name: 'scrape_jobs_total',
  help: 'Total number of scrape jobs executed',
  labelNames: ['status', 'trigger'] as const,
  registers: [registry],
});

/** Scrape duration per theater in seconds. */
export const scrapeDurationSeconds = new Histogram({
  name: 'scrape_duration_seconds',
  help: 'Duration of scrape operations per theater in seconds',
  labelNames: ['theater'] as const,
  buckets: [1, 5, 10, 30, 60, 120, 300],
  registers: [registry],
});

/** Total movies scraped, labeled by theater. */
export const moviesScrapedTotal = new Counter({
  name: 'movies_scraped_total',
  help: 'Total number of movies scraped',
  labelNames: ['theater'] as const,
  registers: [registry],
});

/** Total showtimes scraped, labeled by theater. */
export const showtimesScrapedTotal = new Counter({
  name: 'showtimes_scraped_total',
  help: 'Total number of showtimes scraped',
  labelNames: ['theater'] as const,
  registers: [registry],
});

/** Redis queue depth gauge (updated periodically). */
const redisQueueDepth = new Counter({
  name: 'redis_queue_depth_total',
  help: 'Total jobs popped from the Redis scrape queue',
  labelNames: [] as const,
  registers: [registry],
});

/**
 * Number of cron tasks planned by the cron mode (one per enabled, valid
 * Schedule). Stays at 0 while the Schedules cannot be read: alert on it.
 */
export const cronActiveTasks = new Gauge({
  name: 'scraper_cron_active_tasks',
  help: 'Number of cron tasks currently planned by the scraper cron mode',
  registers: [registry],
});
