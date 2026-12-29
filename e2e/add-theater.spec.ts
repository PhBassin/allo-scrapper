import { test, expect, type Dialog, type Page } from '@playwright/test';
import { loginAsAdmin } from './helpers/auth';

/**
 * E2E tests for the "+ Ajouter un cinéma" flow of the home page.
 *
 * Adding a theater scrapes it, which the e2e stack cannot do: the theaters and
 * movies API is intercepted. The mocked /api/theaters handler is stateful: a
 * POST switches the GET response, so the new theater appears once the page
 * refetches the list.
 */

const THEATER_ONE = { id: 'C0001', name: 'Theater One', url: 'http://allocine.fr/C0001' };
const THEATER_TWO = { id: 'C0002', name: 'Theater Two', url: 'http://allocine.fr/C0002' };
const NEW_THEATER_URL = 'https://www.allocine.fr/seance/salle_gen_csalle=C0002.html';

const addButton = (page: Page) => page.getByRole('button', { name: 'Ajouter un cinéma' });

/** Clicks the button and answers its prompt, which blocks the page until then. */
async function clickAndAnswerPrompt(page: Page, answer: (dialog: Dialog) => Promise<void>): Promise<Dialog> {
  const dialogOpened = page.waitForEvent('dialog');
  const click = addButton(page).click();
  const dialog = await dialogOpened;
  await answer(dialog);
  await click;
  return dialog;
}

test.describe('Add Theater flow', () => {
  /** Bodies of the POST /api/theaters requests of the current test. */
  let addRequests: unknown[];

  test.beforeEach(async ({ page }) => {
    addRequests = [];
    let theaters = [THEATER_ONE];

    await page.route('**/api/movies', (route) =>
      route.fulfill({ json: { success: true, data: { movies: [], weekStart: '2023-10-25' } } }),
    );
    await page.route('**/api/theaters', (route) => {
      if (route.request().method() === 'POST') {
        addRequests.push(route.request().postDataJSON());
        theaters = [THEATER_ONE, THEATER_TWO];
        return route.fulfill({ status: 201, json: { success: true, data: THEATER_TWO } });
      }
      return route.fulfill({ json: { success: true, data: theaters } });
    });
  });

  test('visitors do not see the "Ajouter un cinéma" button', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByRole('link', { name: THEATER_ONE.name })).toBeVisible();
    await expect(addButton(page)).toHaveCount(0);
  });

  test('admins see the "Ajouter un cinéma" button', async ({ page }) => {
    await loginAsAdmin(page);

    await expect(addButton(page)).toBeVisible();
  });

  test('clicking the button asks for the theater URL', async ({ page }) => {
    await loginAsAdmin(page);

    const dialog = await clickAndAnswerPrompt(page, (prompt) => prompt.dismiss());

    expect(dialog.type()).toBe('prompt');
    expect(dialog.message()).toContain("Entrez l'URL Allociné du cinéma à ajouter");
  });

  test('accepting the prompt with a valid URL adds the theater to the list', async ({ page }) => {
    await loginAsAdmin(page);

    await clickAndAnswerPrompt(page, (prompt) => prompt.accept(NEW_THEATER_URL));

    await expect(page.getByRole('link', { name: THEATER_TWO.name })).toBeVisible();
    expect(addRequests).toEqual([{ url: NEW_THEATER_URL }]);
  });

  test('dismissing the prompt does not add a theater', async ({ page }) => {
    await loginAsAdmin(page);

    await clickAndAnswerPrompt(page, (prompt) => prompt.dismiss());

    await expect(page.getByRole('link', { name: THEATER_ONE.name })).toBeVisible();
    await expect(page.getByRole('link', { name: THEATER_TWO.name })).toHaveCount(0);
    expect(addRequests).toEqual([]);
  });
});
