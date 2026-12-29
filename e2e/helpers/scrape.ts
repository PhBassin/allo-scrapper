import { expect, type Page } from '@playwright/test';

/**
 * Waits for the end of the scrapes that earlier tests started: the admin page
 * would show their progress, and the next job would wait behind them.
 * `page` must be logged in as an admin.
 */
export async function waitForIdleScraper(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        const response = await page.request.get('/api/scraper/status');
        return (await response.json()).data?.isRunning;
      },
      { timeout: 60_000 },
    )
    .toBe(false);
}
