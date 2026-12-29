import { test, expect } from '@playwright/test';
import { adminApi, uniqueName } from './helpers/admin-api';
import { expectLoginPage, login, loginAsAdmin, submitLoginForm } from './helpers/auth';

test.describe('Change Password Flow', () => {
    test('unauthenticated users cannot access change password page', async ({ page }) => {
        await page.goto('/change-password');

        await expectLoginPage(page);
    });

    test('authenticated users can access change password via dropdown menu', async ({ page }) => {
        // Login first
        await loginAsAdmin(page);

        // Click on user menu button to open dropdown
        await page.click('[data-testid="user-menu-button"]');

        // Dropdown should be visible
        await expect(page.locator('[data-testid="user-dropdown-menu"]')).toBeVisible();

        // Click on "Change Password" link
        await page.click('[data-testid="change-password-link"]');

        // Should navigate to change password page
        await expect(page.locator('h2').filter({ hasText: /Change Password/i })).toBeVisible({ timeout: 10000 });
    });

    test('change password form displays all required fields', async ({ page }) => {
        await loginAsAdmin(page);
        await page.goto('/change-password');
        await page.waitForLoadState('networkidle');

        // Check all form fields are present
        await expect(page.locator('#currentPassword')).toBeVisible();
        await expect(page.locator('#newPassword')).toBeVisible();
        await expect(page.locator('#confirmPassword')).toBeVisible();
        await expect(page.locator('button').filter({ hasText: /Change Password/i })).toBeVisible();
        await expect(page.locator('button').filter({ hasText: /Cancel/i })).toBeVisible();

        // Check password requirements are shown
        await expect(page.locator('text=At least 12 characters')).toBeVisible();
        await expect(page.locator('text=At most 128 characters')).toBeVisible();
        await expect(page.locator('text=One uppercase letter')).toHaveCount(0);
    });

    test('shows error when passwords do not match', async ({ page }) => {
        await loginAsAdmin(page);
        await page.goto('/change-password');
        await page.waitForLoadState('networkidle');

        await page.fill('#currentPassword', 'admin');
        await page.fill('#newPassword', 'new cinema passphrase');
        await page.fill('#confirmPassword', 'other cinema passphrase');
        await page.click('button[type="submit"]');

        // Should show error message
        await expect(page.locator('text=Passwords do not match')).toBeVisible({ timeout: 5000 });
    });

    test('shows error when password is too weak', async ({ page }) => {
        await loginAsAdmin(page);
        await page.goto('/change-password');
        await page.waitForLoadState('networkidle');

        await page.fill('#currentPassword', 'admin');
        await page.fill('#newPassword', 'weak');
        await page.fill('#confirmPassword', 'weak');
        await page.click('button[type="submit"]');

        // Should show password strength error
        await expect(page.locator('text=/Password must be at least 12 characters/i')).toBeVisible({ timeout: 5000 });
    });

    test('shows error when current password is incorrect', async ({ page }) => {
        await loginAsAdmin(page);
        await page.goto('/change-password');
        await page.waitForLoadState('networkidle');

        await page.fill('#currentPassword', 'WrongPassword123!');
        await page.fill('#newPassword', 'new cinema passphrase');
        await page.fill('#confirmPassword', 'new cinema passphrase');
        await page.click('button[type="submit"]');

        // Should show error from API
        await expect(page.locator('text=/Current password is incorrect/i')).toBeVisible({ timeout: 10000 });
    });

    // The password policy refuses 'admin' as a new password, so this test must
    // not change the admin's password: it could never put it back, and every
    // later test logging in as admin/admin would fail. It works on a throwaway
    // user, created and deleted through the API, instead.
    test('successfully changes password and allows login with new password', async ({ page, request }) => {
        const admin = await adminApi(request);
        const username = uniqueName('pwchange');
        const initialPassword = 'first cinema passphrase';
        const newPassword = 'second cinema passphrase';
        const userId = await admin.createUser(username, initialPassword, await admin.roleId('operator'));

        try {
            // Step 1: Login as the throwaway user
            await login(page, username, initialPassword);

            // Step 2: Navigate to change password page
            await page.goto('/change-password');
            await page.waitForLoadState('networkidle');

            // Step 3: Fill form with valid data
            await page.fill('#currentPassword', initialPassword);
            await page.fill('#newPassword', newPassword);
            await page.fill('#confirmPassword', newPassword);
            await page.click('button[type="submit"]');

            // Step 4: Wait for success message
            await expect(page.locator('text=/Password changed successfully/i')).toBeVisible({ timeout: 10000 });

            // Step 5: Verify form is cleared
            await expect(page.locator('#currentPassword')).toHaveValue('');
            await expect(page.locator('#newPassword')).toHaveValue('');
            await expect(page.locator('#confirmPassword')).toHaveValue('');

            // Step 6: Every session ended with the old password, this one included
            await page.goto('/');
            await expect(page.getByRole('link', { name: 'Connexion' })).toBeVisible();

            // Step 7: Try to login with old password (should fail)
            await page.goto('/login');
            await submitLoginForm(page, username, initialPassword);
            await expect(page.locator('text=/Invalid credentials/i')).toBeVisible({ timeout: 5000 });

            // Step 8: Login with new password (should succeed)
            await submitLoginForm(page, username, newPassword);
            await expect(page.locator('[data-testid="user-menu-button"]')).toBeVisible({ timeout: 10000 });
        } finally {
            await admin.deleteUser(userId);
        }
    });

    test('cancel button navigates back to home page', async ({ page }) => {
        await loginAsAdmin(page);
        await page.goto('/change-password');
        await page.waitForLoadState('networkidle');

        // Click cancel button
        await page.click('button:has-text("Cancel")');

        // Should navigate to home page
        await page.waitForURL('/', { timeout: 5000 });
    });
});
