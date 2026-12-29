import { test, expect, type Locator, type Page } from '@playwright/test';
import { adminApi, uniqueName } from './helpers/admin-api';
import { expectLoginPage, login, loginAsAdmin } from './helpers/auth';

const USERS_TAB = '/admin?tab=users';
const PASSWORD = 'first cinema passphrase';

const usersHeading = (page: Page) => page.getByRole('heading', { name: 'User Management' });
const userRow = (page: Page, username: string) =>
  page.getByRole('row').filter({ has: page.getByRole('cell', { name: username, exact: true }) });

/** The dialogs have no dialog role: find them by their backdrop and their title. */
function dialog(page: Page, title: string): Locator {
  return page
    .getByTestId(/^(modal|dialog)-backdrop$/)
    .filter({ has: page.getByRole('heading', { name: title }) });
}

async function openUsersTab(page: Page): Promise<void> {
  await loginAsAdmin(page);
  await page.goto(USERS_TAB);
  await expect(userRow(page, 'admin')).toBeVisible();
}

async function openCreateUserModal(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Create User' }).click();
  const modal = dialog(page, 'Create New User');
  await expect(modal).toBeVisible();
  return modal;
}

async function submitNewUser(page: Page, username: string, password: string, role = 'operator'): Promise<Locator> {
  const modal = await openCreateUserModal(page);
  await modal.getByLabel('Username').fill(username);
  await modal.getByRole('textbox', { name: 'Password' }).fill(password);
  await modal.getByLabel('Role').selectOption(role);
  await modal.getByRole('button', { name: 'Create' }).click();
  return modal;
}

test.describe('User Management', () => {
  test.describe('Access Control', () => {
    test('unauthenticated users are sent to the login page', async ({ page }) => {
      await page.goto(USERS_TAB);

      await expectLoginPage(page);
    });

    test('users without any admin permission cannot open the admin area', async ({ page, request }) => {
      const admin = await adminApi(request);
      const name = uniqueName('noperm');
      const roleId = await admin.createRole(name);
      const userId = await admin.createUser(name, PASSWORD, roleId);

      try {
        await login(page, name, PASSWORD);
        await expect(page.getByRole('link', { name: 'Admin', exact: true })).toHaveCount(0);

        await page.goto(USERS_TAB);

        await expect(page).toHaveURL('/');
        await expect(usersHeading(page)).toHaveCount(0);
      } finally {
        await admin.deleteUser(userId);
        await admin.deleteRole(roleId);
      }
    });

    test('admin users can open the Users tab', async ({ page }) => {
      await loginAsAdmin(page);
      await page.getByRole('link', { name: 'Admin', exact: true }).click();

      await page.getByRole('tab', { name: 'Users' }).click();

      await expect(page).toHaveURL(USERS_TAB);
      await expect(usersHeading(page)).toBeVisible();
    });
  });

  test.describe('User List Display', () => {
    test('displays the users with their role and actions', async ({ page }) => {
      await openUsersTab(page);

      await expect(page.getByRole('columnheader')).toHaveText(['Username', 'Role', 'Created', 'Actions']);
      const admin = userRow(page, 'admin');
      await expect(admin.getByText('👑 admin')).toBeVisible();
      await expect(admin.getByRole('button')).toHaveText(['Change Role', 'Reset Password', 'Delete']);
    });

    test('displays an error when the user list fails to load', async ({ page }) => {
      await loginAsAdmin(page);
      await page.route(/\/api\/users(\?.*)?$/, (route) =>
        route.fulfill({ status: 500, json: { success: false, error: 'Simulated server error' } }),
      );

      await page.goto(USERS_TAB);

      await expect(usersHeading(page)).toBeVisible();
      await expect(page.getByText('Simulated server error')).toBeVisible();
    });
  });

  test.describe('Create User Flow', () => {
    test('creates new user successfully', async ({ page, request }) => {
      const username = uniqueName('create');
      await openUsersTab(page);

      try {
        const modal = await submitNewUser(page, username, PASSWORD);

        await expect(modal).toHaveCount(0);
        await expect(userRow(page, username)).toContainText('operator');
      } finally {
        await (await adminApi(request)).deleteUserNamed(username);
      }
    });

    test('validates username format', async ({ page }) => {
      await openUsersTab(page);

      const modal = await submitNewUser(page, 'ab', PASSWORD);

      await expect(modal.getByText('Username must be 3-15 characters')).toBeVisible();
    });

    test('validates password strength', async ({ page }) => {
      await openUsersTab(page);

      const modal = await submitNewUser(page, uniqueName('weak'), 'weak');

      await expect(modal.getByText('Password must be at least 12 characters')).toBeVisible();
    });

    test('handles duplicate username error', async ({ page }) => {
      await openUsersTab(page);

      const modal = await submitNewUser(page, 'admin', PASSWORD);

      await expect(modal.getByText('Username already exists')).toBeVisible();
    });

    test('closes modal when cancel clicked', async ({ page }) => {
      await openUsersTab(page);
      const modal = await openCreateUserModal(page);

      await modal.getByRole('button', { name: 'Cancel' }).click();

      await expect(modal).toHaveCount(0);
    });
  });

  test.describe('Actions on the admin account', () => {
    test('displays error when trying to change last admin role', async ({ page }) => {
      await openUsersTab(page);
      // With another admin left by an interrupted run, this would really demote the shared account
      await expect(page.getByRole('row').filter({ hasText: '👑 admin' })).toHaveCount(1);
      await userRow(page, 'admin').getByRole('button', { name: 'Change Role' }).click();

      await page.getByLabel('Select new role').selectOption('operator');
      await page.getByRole('button', { name: 'Confirm' }).click();

      await expect(page.getByText('Cannot demote the last admin user')).toBeVisible();
    });

    test('displays error when admins try to delete their own account', async ({ page }) => {
      await openUsersTab(page);
      await userRow(page, 'admin').getByRole('button', { name: 'Delete' }).click();

      const confirmation = dialog(page, 'Delete User');
      await confirmation.getByRole('button', { name: 'Delete' }).click();

      await expect(confirmation.getByText('Cannot delete your own account')).toBeVisible();
    });
  });

  test.describe('Actions on another user', () => {
    let username: string;

    test.beforeEach(async ({ page, request }) => {
      const admin = await adminApi(request);
      username = uniqueName('target');
      await admin.createUser(username, PASSWORD, await admin.roleId('operator'));
      await openUsersTab(page);
    });

    test.afterEach(async ({ request }) => {
      await (await adminApi(request)).deleteUserNamed(username);
    });

    test('changes user role from operator to admin', async ({ page }) => {
      await expect(userRow(page, username)).toContainText('operator');
      await userRow(page, username).getByRole('button', { name: 'Change Role' }).click();

      await page.getByLabel('Select new role').selectOption('admin');
      await page.getByRole('button', { name: 'Confirm' }).click();

      await expect(userRow(page, username).getByText('👑 admin')).toBeVisible();
    });

    test('resets the password to the one displayed, which can be copied', async ({ page, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await userRow(page, username).getByRole('button', { name: 'Reset Password' }).click();
      const resetDialog = dialog(page, 'Password Reset Successful');
      const newPassword = await resetDialog.getByRole('textbox').inputValue();

      await resetDialog.getByRole('button', { name: 'Copy Password' }).click();

      await expect(resetDialog.getByRole('button', { name: 'Copied!' })).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(newPassword);

      await resetDialog.getByRole('button', { name: 'Close' }).click();
      await expect(resetDialog).toHaveCount(0);

      await context.clearCookies();
      await login(page, username, newPassword);
    });

    test('deletes user after confirmation', async ({ page }) => {
      await userRow(page, username).getByRole('button', { name: 'Delete' }).click();
      const confirmation = dialog(page, 'Delete User');
      await expect(confirmation).toContainText(username);

      await confirmation.getByRole('button', { name: 'Delete' }).click();

      await expect(confirmation).toHaveCount(0);
      await expect(userRow(page, 'admin')).toBeVisible();
      await expect(userRow(page, username)).toHaveCount(0);
    });

    test('cancels delete when cancel clicked', async ({ page }) => {
      await userRow(page, username).getByRole('button', { name: 'Delete' }).click();
      const confirmation = dialog(page, 'Delete User');

      await confirmation.getByRole('button', { name: 'Cancel' }).click();

      await expect(confirmation).toHaveCount(0);
      await expect(userRow(page, username)).toBeVisible();
    });
  });
});
