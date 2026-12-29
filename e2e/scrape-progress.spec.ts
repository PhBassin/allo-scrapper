import { test, expect, type Page } from '@playwright/test';
import { loginAsAdmin } from './helpers/auth';
import { waitForIdleScraper } from './helpers/scrape';

/**
 * E2E tests for the scrape progress panel of the "Theaters" admin tab, fed by
 * the server-sent events of a real scrape. The scraper of the e2e stack cannot
 * reach the source site: the scrape fails for each theater, one every few
 * seconds, then completes.
 */

const SEEDED_THEATERS = 3;

const progressPanel = (page: Page) => page.getByTestId('scrape-progress');
const runningPanel = (page: Page) => progressPanel(page).filter({ hasText: 'Scraping en cours' });

async function startScrape(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Scraper tous les cinémas' }).click();
}

test.describe('Scrape Progress Visibility', () => {
  test.beforeEach(async ({ page }) => {
    // The previous test may leave a scrape running: it comes on top of this one
    test.setTimeout(90_000);
    await loginAsAdmin(page);
    await waitForIdleScraper(page);
    await page.goto('/admin?tab=theaters');
  });

  test('clicking the scrape button queues a scrape and says so', async ({ page }) => {
    await expect(progressPanel(page)).toHaveCount(0);
    const triggered = page.waitForResponse('**/api/scraper/trigger');

    await startScrape(page);

    expect((await triggered).status()).toBe(200);
    await expect(page.getByRole('button', { name: 'Scraping démarré !' })).toBeVisible();
    await expect(progressPanel(page)).toBeVisible();
  });

  test('progress panel shows a loading state before the first event', async ({ page }) => {
    // Hold the event stream back: the first event may come at once
    let connect = () => {};
    const held = new Promise<void>((resolve) => { connect = resolve; });
    await page.route('**/api/scraper/progress', async (route) => {
      await held;
      await route.continue();
    });

    await startScrape(page);
    await expect(progressPanel(page)).toHaveText('Connexion en cours...');

    connect();
    await expect(runningPanel(page)).toBeVisible();
  });

  test('progress panel shows the theaters and movies counters', async ({ page }) => {
    await startScrape(page);

    await expect(runningPanel(page)).toBeVisible();
    await expect(progressPanel(page)).toContainText(`Cinémas traités0 / ${SEEDED_THEATERS}`);
    await expect(progressPanel(page)).toContainText('Films traités0 / 0');
  });

  test('progress panel stays until the end of the scrape, then closes', async ({ page }) => {
    await startScrape(page);
    await expect(runningPanel(page)).toBeVisible();

    await expect(progressPanel(page)).toContainText('Scraping terminé', { timeout: 60_000 });

    await expect(progressPanel(page)).toHaveCount(0);
  });

  test('progress resumes on page refresh during active scrape', async ({ page }) => {
    await startScrape(page);
    await expect(runningPanel(page)).toBeVisible();

    await page.reload();

    await expect(runningPanel(page)).toBeVisible();
    await expect(progressPanel(page)).toContainText(`Cinémas traités0 / ${SEEDED_THEATERS}`);
  });

  test('clicking the scrape button during an active scrape still follows it to the end, without error', async ({ page }) => {
    await startScrape(page);
    await expect(runningPanel(page)).toBeVisible();
    // The button shows its success message for 3 seconds
    const secondTrigger = page.waitForResponse('**/api/scraper/trigger');
    // The stream of the first scrape is already open: this is the next one
    const reopenedStream = page.waitForResponse('**/api/scraper/progress', { timeout: 15_000 });

    await page.getByTestId('scrape-all-button').click();

    expect((await secondTrigger).ok()).toBeTruthy();
    await expect(page.getByText('Erreur lors du démarrage du scraping')).toHaveCount(0);
    // The second trigger ends the event stream: the browser opens it again after a few
    // seconds, and the next event clears the "Connection lost" error shown meanwhile
    expect((await reopenedStream).ok()).toBeTruthy();
    await expect(runningPanel(page).filter({ hasNotText: 'Erreur:' })).toBeVisible();
    // Only the end of a scrape closes the panel. "Scraping terminé" is too brief to
    // check here: the queued scrape starts at once.
    await expect(progressPanel(page)).toHaveCount(0, { timeout: 30_000 });
  });
});
