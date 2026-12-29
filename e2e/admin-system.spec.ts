import { test, expect, type Page } from '@playwright/test';
import { expectLoginPage, loginAsAdmin } from './helpers/auth';

const SYSTEM_TAB = '/admin?tab=system';

/** One card of the information grid, found by its title. */
function infoCard(page: Page, title: string) {
  const heading = page.getByRole('heading', { name: title, exact: true });
  return page.getByTestId('system-info-grid').locator('> div').filter({ has: heading });
}

/** The value next to a label of an information card. */
function infoValue(page: Page, cardTitle: string, label: string) {
  const row = infoCard(page, cardTitle)
    .locator('dl > div')
    .filter({ has: page.getByText(label, { exact: true }) });
  return row.getByRole('definition');
}

async function openSystemTab(page: Page): Promise<void> {
  await loginAsAdmin(page);
  await page.goto(SYSTEM_TAB);
  await expect(page.getByTestId('system-info-grid')).toBeVisible();
}

async function expectAllCards(page: Page): Promise<void> {
  await expect(page.getByTestId('health-status-card')).toBeVisible();
  for (const title of ['Application', 'Server', 'Database']) {
    await expect(infoCard(page, title)).toBeVisible();
  }
  await expect(page.getByTestId('migrations-table')).toBeVisible();
}

test.describe('Admin System Information', () => {
  test.describe('Access Control', () => {
    test('should redirect unauthenticated users to login', async ({ page }) => {
      await page.goto(SYSTEM_TAB);

      await expectLoginPage(page);
    });

    test('should open from the admin tabs', async ({ page }) => {
      await loginAsAdmin(page);
      await page.getByRole('link', { name: 'Admin', exact: true }).click();
      await page.getByRole('tab', { name: 'System' }).click();

      await expect(page).toHaveURL(SYSTEM_TAB);
      await expect(page.getByRole('heading', { name: 'System Information' })).toBeVisible();
    });
  });

  test.describe('System Information Display', () => {
    test.beforeEach(async ({ page }) => {
      await openSystemTab(page);
    });

    test('should display health status with correct information', async ({ page }) => {
      const healthCard = page.getByTestId('health-status-card');

      await expect(healthCard.getByText('HEALTHY', { exact: true })).toBeVisible();
      await expect(healthCard.getByText('Connected', { exact: true })).toBeVisible();
      await expect(healthCard.getByText('Up to date', { exact: true })).toBeVisible();
    });

    test('should display app information', async ({ page }) => {
      await expect(infoValue(page, 'Application', 'Version')).toHaveText(/^\d+\.\d+\.\d+/);
      await expect(infoValue(page, 'Application', 'Environment')).toHaveText('production');
      await expect(infoValue(page, 'Application', 'Node Version')).toHaveText(/^v\d+\./);
    });

    test('should display server metrics', async ({ page }) => {
      await expect(infoValue(page, 'Server', 'Uptime')).toHaveText(/\d/);
      await expect(infoValue(page, 'Server', 'Heap Used')).toHaveText(/\d.*MB/);
      await expect(infoValue(page, 'Server', 'Heap Total')).toHaveText(/\d.*MB/);
    });

    test('should display database statistics', async ({ page }) => {
      // The seed: 3 theaters, 4 movies, 2 screenings a day for 7 days
      await expect(infoValue(page, 'Database', 'Theaters')).toHaveText('3');
      await expect(infoValue(page, 'Database', 'Films')).toHaveText('4');
      await expect(infoValue(page, 'Database', 'Showtimes')).toHaveText('168');
    });

    test('should display migrations table', async ({ page }) => {
      const migrations = page.getByTestId('migrations-table');

      await expect(migrations.getByRole('heading', { name: /^Database Migrations \(\d+ total\)$/ })).toBeVisible();
      await expect(migrations.getByRole('columnheader')).toHaveText(['Version', 'Status', 'Applied At']);
      await expect(migrations.getByRole('row').filter({ hasText: '000_baseline.sql' })).toContainText('Applied');
    });
  });

  test('should reload the data every 30 seconds once auto-refresh is on', async ({ page }) => {
    await page.clock.install();
    await openSystemTab(page);
    const autoRefresh = page.getByRole('checkbox', { name: 'Auto-refresh (30s)' });
    await expect(autoRefresh).not.toBeChecked();

    await autoRefresh.check();
    const reload = page.waitForRequest('**/api/system/info');
    await page.clock.fastForward(30_000);

    await reload;
    await expect(autoRefresh).toBeChecked();
  });

  test.describe('Responsive Layout', () => {
    for (const [device, viewport] of Object.entries({
      desktop: { width: 1920, height: 1080 },
      mobile: { width: 375, height: 667 },
    })) {
      test(`should display all information cards on ${device}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await openSystemTab(page);

        await expectAllCards(page);
      });
    }
  });
});
