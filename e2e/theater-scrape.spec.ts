import { test, expect, type Page } from '@playwright/test';
import { loginAsAdmin } from './helpers/auth';
import { waitForIdleScraper } from './helpers/scrape';

/**
 * E2E tests for the scrape of a single theater, from its row in the "Theaters"
 * admin tab. The scraper of the e2e stack cannot reach the source site: the
 * scrape runs, and fails for this theater.
 */

const THEATER = { id: 'C9002', name: 'Fixture Rialto' };

const scrapeButton = (page: Page) =>
  page.getByRole('row').filter({ hasText: THEATER.name }).getByRole('button', { name: 'Scraper' });

test.describe('Theater-Specific Scrape', () => {
  test.beforeEach(async ({ page }) => {
    // An earlier test may leave a scrape running: it comes on top of this one
    test.setTimeout(90_000);
    await loginAsAdmin(page);
    await waitForIdleScraper(page);
    await page.goto('/admin?tab=theaters');
  });

  test('each theater has its own scrape button', async ({ page }) => {
    const theaterRows = page.getByRole('row').filter({ hasText: /C900\d/ });

    await expect(theaterRows).toHaveCount(3);
    await expect(theaterRows.getByRole('button', { name: 'Scraper' })).toHaveCount(3);
    await expect(scrapeButton(page)).toBeEnabled();
  });

  test('clicking the button scrapes that theater only', async ({ page }) => {
    const trigger = page.waitForResponse('**/api/scraper/trigger');

    await scrapeButton(page).click();

    const response = await trigger;
    expect(response.request().postDataJSON()).toEqual({ theaterId: THEATER.id });
    expect(response.status()).toBe(200);
    await expect(page.getByTestId('scrape-progress')).toBeVisible();

    await waitForIdleScraper(page);
    const { reportId } = (await response.json()).data;
    const report = await (await page.request.get(`/api/reports/${reportId}`)).json();
    expect(report.data.total_theaters).toBe(1);
    expect(report.data.errors).toEqual([expect.objectContaining({ theater_id: THEATER.id })]);
  });

  test('a refused scrape shows an error', async ({ page }) => {
    await page.route('**/api/scraper/trigger', (route) =>
      route.fulfill({ status: 500, json: { success: false, error: 'Simulated server error' } }),
    );

    await scrapeButton(page).click();

    await expect(page.getByText(/Simulated server error|Erreur/)).toBeVisible();
    await expect(page.getByTestId('scrape-progress')).toHaveCount(0);
  });
});
