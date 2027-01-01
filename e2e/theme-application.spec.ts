import { test, expect, type Page } from '@playwright/test';
import { adminApi } from './helpers/admin-api';
import { loginAsAdmin } from './helpers/auth';

const DEFAULT_SITE_NAME = 'Allo-Scrapper';
const DEFAULT_FOOTER_TEXT = 'Données fournies par le site source';

const siteLink = (page: Page) => page.getByRole('banner').getByRole('link').first();
const footer = (page: Page) => page.getByRole('contentinfo');
const pageTitle = (page: Page) => page.getByRole('heading', { level: 1 });
const FALLBACK_FONTS = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

/** The brand colors the page styles use, in lower case: the build may change their case. */
function brandColors(page: Page) {
  return page.evaluate(() => {
    const styles = getComputedStyle(document.documentElement);
    const color = (name: string) => styles.getPropertyValue(`--color-${name}`).trim().toLowerCase();
    return { primary: color('primary'), secondary: color('secondary') };
  });
}

test.describe('White-Label Theme Application', () => {
  test.describe('Default Theme', () => {
    test('should load with default theme when settings are not customized', async ({ page }) => {
      await page.goto('/');

      await expect(siteLink(page)).toContainText(DEFAULT_SITE_NAME);
      await expect(siteLink(page)).toContainText('🎬');
      await expect(page.locator('link#dynamic-theme')).toHaveAttribute('href', '/api/theme.css?v=2');
    });

    test('should display default footer text', async ({ page }) => {
      await page.goto('/');

      await expect(footer(page)).toContainText(DEFAULT_FOOTER_TEXT);
      await expect(footer(page)).toContainText(DEFAULT_SITE_NAME);
    });

    test('should show the text and the headings in Inter', async ({ page }) => {
      await page.goto('/');

      await expect(page.locator('body')).toHaveCSS('font-family', `Inter, ${FALLBACK_FONTS}`);
      await expect(pageTitle(page)).toHaveCSS('font-family', `Inter, ${FALLBACK_FONTS}`);
    });
  });

  test.describe('Custom Theme (Admin Settings)', () => {
    test.beforeEach(async ({ page }) => {
      await loginAsAdmin(page);
      await page.goto('/admin?tab=settings');
      await expect(page.getByRole('heading', { name: 'White-Label Settings' })).toBeVisible();
    });

    // The settings are shared by every spec: always leave the default ones
    test.afterEach(async ({ request }) => {
      await (await adminApi(request)).resetSettings();
    });

    async function saveSettings(page: Page): Promise<void> {
      await page.getByRole('button', { name: 'Save Changes' }).click();
      await expect(page.getByText('Settings saved successfully')).toBeVisible();
    }

    test('should apply custom site name from settings', async ({ page }) => {
      const customSiteName = 'My Custom Theater';
      // The labels of this form are not tied to their fields
      await page.getByPlaceholder('My Theater Site').fill(customSiteName);
      await saveSettings(page);

      await page.goto('/');

      await expect(siteLink(page)).toContainText(customSiteName);
      await expect(footer(page)).toContainText(customSiteName);
      await expect(page).toHaveTitle(customSiteName);
    });

    test('should apply custom logo from settings', async ({ page }) => {
      const logo = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64',
      );
      const fileChooser = page.waitForEvent('filechooser');
      // The logo comes before the favicon
      await page.getByRole('button', { name: 'Upload' }).first().click();
      await (await fileChooser).setFiles({ name: 'logo.png', mimeType: 'image/png', buffer: logo });
      await expect(page.getByRole('img', { name: 'Preview' })).toBeVisible();
      await saveSettings(page);

      await page.goto('/');

      await expect(siteLink(page).getByRole('img', { name: `${DEFAULT_SITE_NAME} logo` }))
        .toHaveAttribute('src', /^data:image\/png;base64,/);
      await expect(siteLink(page)).not.toContainText('🎬');
    });

    test('should apply the chosen fonts after a reload', async ({ page }) => {
      await page.getByRole('button', { name: 'Typography', exact: true }).click();
      // The labels of this form are not tied to their fields
      const heading = page.getByRole('combobox').nth(0);
      const body = page.getByRole('combobox').nth(1);
      await heading.selectOption('Lora');
      await body.selectOption('Karla');
      await saveSettings(page);

      // This browser already has theme.css: it must ask for it again
      await page.goto('/');

      await expect(pageTitle(page)).toHaveCSS('font-family', `Lora, ${FALLBACK_FONTS}`);
      await expect(page.locator('body')).toHaveCSS('font-family', `Karla, ${FALLBACK_FONTS}`);

      await page.goto('/admin?tab=settings');
      await page.getByRole('button', { name: 'Typography', exact: true }).click();
      await expect(heading).toHaveValue('Lora');
      await expect(body).toHaveValue('Karla');
    });

    test('should apply custom footer text from settings', async ({ page }) => {
      const customFooterText = 'Custom theater database - Updated daily';
      await page.getByRole('button', { name: 'Footer', exact: true }).click();
      await page.getByPlaceholder(/All rights reserved/).fill(customFooterText);
      await saveSettings(page);

      await page.goto('/');

      await expect(footer(page)).toContainText(customFooterText);
      await expect(footer(page)).not.toContainText(DEFAULT_FOOTER_TEXT);
    });
  });

  test.describe('Loading State', () => {
    test('should show loading screen while fetching settings', async ({ page }) => {
      // Hold the settings back until the loading screen has been seen
      let answer = () => {};
      const held = new Promise<void>((resolve) => { answer = resolve; });
      await page.route('**/api/settings', async (route) => {
        await held;
        await route.continue();
      });
      const loadingScreen = page.getByText('Loading...');

      await page.goto('/');
      await expect(loadingScreen).toBeVisible();

      answer();
      await expect(siteLink(page)).toBeVisible();
      await expect(loadingScreen).toHaveCount(0);
    });
  });

  test.describe('Favicon Update', () => {
    test('should have a favicon', async ({ page, request }) => {
      await page.goto('/');

      const href = await page.locator('link[rel="icon"]').getAttribute('href');
      const favicon = await request.get(href!);

      expect(favicon.ok()).toBeTruthy();
      expect(favicon.headers()['content-type']).toContain('image/');
    });
  });

  test.describe('Theme colors', () => {
    test.afterEach(async ({ request }) => {
      await (await adminApi(request)).resetSettings();
    });

    // As a visitor
    test('should apply custom colors from settings', async ({ page, request }) => {
      await (await adminApi(request)).updateSettings({ color_primary: '#123456', color_secondary: '#654321' });

      await page.goto('/');

      await expect(page.getByRole('banner')).toHaveCSS('background-color', 'rgb(101, 67, 33)');
      await expect(page.getByRole('link', { name: 'Connexion' })).toHaveCSS('background-color', 'rgb(18, 52, 86)');
    });

    test('should keep the default colors when the settings and the theme fail to load', async ({ page }) => {
      await page.route('**/api/settings', (route) => route.abort());
      await page.route('**/api/theme.css*', (route) => route.abort());

      await page.goto('/');

      // The page still renders, with the defaults of client/src/index.css
      await expect(siteLink(page)).toBeVisible();
      expect(await brandColors(page)).toEqual({ primary: '#fecc00', secondary: '#1f2937' });
    });
  });
});
