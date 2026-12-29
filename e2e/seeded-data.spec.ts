import { test, expect } from '@playwright/test';

/**
 * The state `npm run e2e:stack:up` promises to every other spec: the data of
 * server/scripts/e2e-seed.ts, and the admin / admin account.
 */
test.describe('Seeded data', () => {
  test('home page lists the fixture movies and theaters', async ({ page }) => {
    await page.goto('/');

    for (const title of ['Matrix', 'La Marche du test', 'Le Jardin déterministe', 'Matin rouge']) {
      await expect(page.getByTestId('movie-card').filter({ hasText: title })).toBeVisible();
    }
    for (const id of ['C9001', 'C9002', 'C9003']) {
      await expect(page.locator(`a[href^="/theater/${id}"]`).first()).toBeVisible();
    }
  });

  test('admin / admin logs in and sees scrape reports', async ({ page }) => {
    await page.goto('/login');
    await page.fill('#username', 'admin');
    await page.fill('#password', 'admin');
    await page.click('button[type="submit"]');
    await expect(page.getByTestId('user-menu-button')).toBeVisible();

    await page.goto('/admin?tab=rapports');

    await expect(page.locator('a[href*="tab=rapports&reportId="]').first()).toBeVisible();
  });
});
