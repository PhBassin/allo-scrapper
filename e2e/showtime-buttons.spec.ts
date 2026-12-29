import { test, expect, type Page } from '@playwright/test';

/**
 * E2E tests for the showtime buttons: they open a menu to add the showtime to
 * a calendar, and never lead out of the page by themselves.
 */

const showtimeButtons = (page: Page) => page.getByRole('button', { name: /^\d{2}:\d{2}$/ });
const calendarMenu = (page: Page) => page.getByRole('menu', { name: 'Ajouter au calendrier' });

/** Opens the menu of the first showtime and checks that the page stays the same. */
async function expectShowtimeOpensCalendarMenu(page: Page): Promise<void> {
  const url = page.url();
  const showtime = showtimeButtons(page).first();
  await expect(showtime).toHaveAttribute('aria-expanded', 'false');

  await showtime.click();

  await expect(showtime).toHaveAttribute('aria-expanded', 'true');
  await expect(calendarMenu(page).getByRole('menuitem')).toHaveText([/Google Calendar/, /Apple \/ Outlook/]);
  expect(page.url()).toBe(url);
}

test.describe('Showtime Buttons Behavior', () => {
  test.describe('on the home page', () => {
    test.beforeEach(async ({ page }) => {
      await page.goto('/');
      await page.getByRole('button', { name: 'Voir les horaires' }).first().click();
    });

    test('showtime buttons open the calendar menu without leaving the page', async ({ page }) => {
      await expectShowtimeOpensCalendarMenu(page);
    });

    test('opening another showtime closes the previous menu', async ({ page }) => {
      const first = showtimeButtons(page).nth(0);
      const second = showtimeButtons(page).nth(1);
      await first.click();
      await expect(calendarMenu(page)).toBeVisible();

      // The open menu may cover the second button
      await second.dispatchEvent('click');

      await expect(second).toHaveAttribute('aria-expanded', 'true');
      await expect(first).toHaveAttribute('aria-expanded', 'false');
      await expect(calendarMenu(page)).toHaveCount(1);
    });

    test('Escape closes the calendar menu', async ({ page }) => {
      await showtimeButtons(page).first().click();
      await expect(calendarMenu(page)).toBeVisible();

      await page.keyboard.press('Escape');

      await expect(calendarMenu(page)).toHaveCount(0);
    });

    test('the calendar menu downloads the showtime as an .ics file', async ({ page }) => {
      await showtimeButtons(page).first().click();
      const download = page.waitForEvent('download');

      await page.getByRole('menuitem', { name: 'Apple / Outlook' }).click();

      expect((await download).suggestedFilename()).toMatch(/\.ics$/);
      await expect(calendarMenu(page)).toHaveCount(0);
    });
  });

  test('showtime buttons work on the theater page', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: 'Fixture Palace' }).first().click();
    await expect(page.getByRole('heading', { level: 1, name: 'Fixture Palace' })).toBeVisible();

    await expectShowtimeOpensCalendarMenu(page);
  });

  test('showtime buttons work on the movie page', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: 'Fiche complète' }).first().click();
    await expect(page).toHaveURL(/\/movie\/\d+$/);

    await expectShowtimeOpensCalendarMenu(page);
  });
});
