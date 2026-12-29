import { test, expect, type Page } from '@playwright/test';
import { loginAsAdmin } from './helpers/auth';

/**
 * E2E tests for the navigation between the list and the detail of the scrape
 * reports, in the "Rapports" admin tab. The seed has more than one page of them.
 */

const REPORTS_TAB = '/admin?tab=rapports';
const REPORT_URL = /\/admin\?tab=rapports&reportId=\d+$/;

const listHeading = (page: Page) => page.getByRole('heading', { name: 'Historique des scrapings' });
const detailHeading = (page: Page) => page.getByRole('heading', { level: 1, name: /^Rapport #\d+$/ });
const reportLinks = (page: Page) => page.getByRole('link', { name: /Rapport #\d+/ });
const reportsTab = (page: Page) => page.getByRole('tab', { name: 'Rapports' });

async function openFirstReport(page: Page): Promise<void> {
  await reportLinks(page).first().click();
  await expect(page).toHaveURL(REPORT_URL);
  await expect(detailHeading(page)).toBeVisible();
}

async function expectReportsList(page: Page): Promise<void> {
  await expect(listHeading(page)).toBeVisible();
  await expect(detailHeading(page)).toHaveCount(0);
  await expect(reportLinks(page).first()).toBeVisible();
}

test.describe('Reports Navigation', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
  });

  test('navigating from report detail to list via the admin tab works', async ({ page }) => {
    await page.goto(REPORTS_TAB);
    await expectReportsList(page);
    await openFirstReport(page);

    await reportsTab(page).click();

    await expect(page).toHaveURL(REPORTS_TAB);
    await expectReportsList(page);
  });

  test('navigating from report detail to list via breadcrumb works', async ({ page }) => {
    await page.goto(REPORTS_TAB);
    await openFirstReport(page);

    await page.getByRole('link', { name: '← Rapports' }).click();

    await expect(page).toHaveURL(REPORTS_TAB);
    await expectReportsList(page);
  });

  test('the next page button opens page 2 of the reports', async ({ page }) => {
    await page.goto(REPORTS_TAB);
    await expect(page.getByText(/^Page 1 sur \d+$/)).toBeVisible();

    await page.getByRole('button', { name: 'Suivant' }).click();

    await expect(page.getByText(/^Page 2 sur \d+$/)).toBeVisible();
    await expect(page).toHaveURL(/[?&]page=2(&|$)/);
    await expect(reportsTab(page)).toHaveAttribute('aria-selected', 'true');
  });

  test('page number is dropped when going back to the list via the admin tab', async ({ page }) => {
    await page.goto(`${REPORTS_TAB}&page=2`);
    await expect(page.getByText(/^Page 2 sur \d+$/)).toBeVisible();
    await openFirstReport(page);

    await reportsTab(page).click();

    await expect(page).toHaveURL(REPORTS_TAB);
    await expect(page.getByText(/^Page 1 sur \d+$/)).toBeVisible();
  });

  test('page number is persisted when using browser back button', async ({ page }) => {
    await page.goto(`${REPORTS_TAB}&page=2`);
    await expect(page.getByText(/^Page 2 sur \d+$/)).toBeVisible();
    await openFirstReport(page);

    await page.goBack();

    await expect(page).toHaveURL(`${REPORTS_TAB}&page=2`);
    await expect(page.getByText(/^Page 2 sur \d+$/)).toBeVisible();
  });

  test('direct navigation to report detail and back to list works', async ({ page }) => {
    await page.goto(REPORTS_TAB);
    const reportUrl = (await reportLinks(page).first().getAttribute('href'))!;
    const reportId = new URLSearchParams(reportUrl.split('?')[1]).get('reportId');

    await page.goto(reportUrl);

    await expect(page.getByRole('heading', { level: 1, name: `Rapport #${reportId}`, exact: true })).toBeVisible();

    await reportsTab(page).click();
    await expect(page).toHaveURL(REPORTS_TAB);
    await expectReportsList(page);
  });
});
