import type { DB } from '../db/client.js';
import { touchHeartbeat } from '../db/report-queries.js';
import { logger } from '../utils/logger.js';

/** The sweep closes a run silent for 5 minutes: this leaves it nine misses. */
const HEARTBEAT_INTERVAL_MS = 30_000;

/** Refreshes a report's heartbeat. A failure is only logged: the run goes on. */
export async function beat(db: DB, reportId: number): Promise<void> {
  try {
    await touchHeartbeat(db, reportId);
  } catch (error) {
    logger.warn('Could not refresh the heartbeat of a report', { reportId, error });
  }
}

/** Keeps a report's heartbeat fresh for as long as `run` lasts, however it ends. */
export async function withHeartbeat<T>(db: DB, reportId: number, run: () => Promise<T>): Promise<T> {
  let beating = false;
  const timer = setInterval(async () => {
    // The previous query is still waiting for a slow database.
    if (beating) return;
    beating = true;
    await beat(db, reportId);
    beating = false;
  }, HEARTBEAT_INTERVAL_MS);
  timer.unref();

  try {
    return await run();
  } finally {
    clearInterval(timer);
  }
}
