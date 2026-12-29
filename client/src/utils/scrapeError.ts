import { ApiError } from '../api/core.js';

const DEFAULT_MESSAGE = 'Erreur lors du démarrage du scraping';

/**
 * Message to show when the trigger of a scrape fails. `null` for a 409: a scrape
 * is already running, so the caller shows its progress instead of an error.
 */
export function getScrapeTriggerError(error: unknown): string | null {
  if (!(error instanceof ApiError)) return DEFAULT_MESSAGE;
  if (error.status === 409) return null;
  return error.data?.error || DEFAULT_MESSAGE;
}
