import { trySweepOrphanReports } from 'allo-scrapper-scraper-protocol';
import type { DB } from '../db/index.js';
import { logger } from '../utils/logger.js';

/**
 * Closes the orphan reports before a read or a resume decision, so that it sees
 * no run or job that is dead. Never throws: a report left as is by a failed
 * sweep must not make it unreadable.
 */
export async function sweepOrphans(db: DB): Promise<void> {
  await trySweepOrphanReports(db, logger);
}
