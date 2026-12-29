import { test, expect, type Page } from '@playwright/test';
import { expectLoginPage, loginAsAdmin } from './helpers/auth';

const REPORTS_TAB = '/admin?tab=rapports';

const adminLink = (page: Page) => page.getByRole('navigation').getByRole('link', { name: 'Admin', exact: true });
const addTheaterButton = (page: Page) => page.getByRole('button', { name: 'Ajouter un cinéma' });
const adminHeading = (page: Page) => page.getByRole('heading', { name: 'Administration', exact: true });

/** The home page, loaded, without anything reserved to logged-in users. */
async function expectVisitorHomePage(page: Page): Promise<void> {
    await expect(page.getByTestId('movie-card').first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Connexion' })).toBeVisible();
    await expect(adminLink(page)).toHaveCount(0);
    await expect(addTheaterButton(page)).toHaveCount(0);
}

test.describe('Authentication Flow', () => {

    test('reports page redirects unauthenticated users to login', async ({ page }) => {
        await page.goto(REPORTS_TAB);

        await expectLoginPage(page);
        await expect(page.getByLabel('Username')).toBeVisible();
        await expect(page.getByLabel('Password')).toBeVisible();
    });

    test('home page hides admin actions for unauthenticated users', async ({ page }) => {
        await page.goto('/');

        await expectVisitorHomePage(page);
    });

    test('login flow works and unhides protected content', async ({ page }) => {
        await loginAsAdmin(page);

        await expect(page).toHaveURL('/');
        await expect(addTheaterButton(page)).toBeVisible();

        // The manual scrape and the reports are in the admin area
        await adminLink(page).click();
        await expect(page.getByTestId('scrape-all-button')).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Rapports' })).toBeVisible();
    });

    test('reloading /admin keeps an admin on /admin', async ({ page }) => {
        await loginAsAdmin(page);
        await page.goto('/admin');
        await expect(adminHeading(page)).toBeVisible();

        // F5: the session check runs again before any guard decides.
        await page.reload();
        await page.waitForLoadState('networkidle');

        await expect(page).toHaveURL(/\/admin(\?|$)/);
        await expect(adminHeading(page)).toBeVisible();
    });

    test('reloading /admin with an expired access token refreshes the session', async ({ page, context }) => {
        await loginAsAdmin(page);
        await page.goto('/admin');
        await expect(adminHeading(page)).toBeVisible();
        await page.waitForLoadState('networkidle');

        // The browser drops this cookie when the access token expires; the
        // refresh token outlives it.
        await context.clearCookies({ name: 'access_token' });

        const refresh = page.waitForResponse((response) => response.url().endsWith('/api/auth/refresh'));
        await page.reload();
        expect((await refresh).status()).toBe(200);
        await page.waitForLoadState('networkidle');

        await expect(page).toHaveURL(/\/admin(\?|$)/);
        await expect(adminHeading(page)).toBeVisible();
    });

    test('logout removes access to protected content', async ({ page }) => {
        await loginAsAdmin(page);

        await page.getByTestId('user-menu-button').click();
        await page.getByRole('button', { name: 'Déconnexion' }).click();

        await expectVisitorHomePage(page);

        await page.goto(REPORTS_TAB);
        await expectLoginPage(page);
    });
});
