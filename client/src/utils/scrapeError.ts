import { ApiError } from '../api/core';

const DEFAULT_MESSAGE = 'Erreur lors du démarrage du scraping';

/** Message to show when the server refuses to start a scrape. */
export function getScrapeTriggerError(error: unknown): string {
  return (error instanceof ApiError && error.data?.error) || DEFAULT_MESSAGE;
}
