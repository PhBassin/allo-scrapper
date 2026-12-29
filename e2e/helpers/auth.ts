import { expect, type Page } from '@playwright/test';

/** The administrator that `npm run e2e:stack:up` seeds. */
export const ADMIN = { username: 'admin', password: 'admin' };

/** Submits the login form of the current page, whatever the outcome. */
export async function submitLoginForm(page: Page, username: string, password: string): Promise<void> {
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign In' }).click();
}

export async function login(page: Page, username: string, password: string): Promise<void> {
  await page.goto('/login');
  await submitLoginForm(page, username, password);
  await expect(page.getByTestId('user-menu-button')).toContainText(username);
}

export async function loginAsAdmin(page: Page): Promise<void> {
  await login(page, ADMIN.username, ADMIN.password);
}

/** An unauthenticated visitor of a protected page ends up here. */
export async function expectLoginPage(page: Page): Promise<void> {
  await expect(page).toHaveURL('/login');
  await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible();
}
