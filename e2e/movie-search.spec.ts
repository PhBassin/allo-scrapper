import { test, expect, type Page } from '@playwright/test';

/** The search waits for this long without typing (MovieSearchBar). */
const DEBOUNCE_MS = 300;

const searchInput = (page: Page) => page.getByTestId('search-input');
const resultsDropdown = (page: Page) => page.getByTestId('search-results');
const results = (page: Page) => resultsDropdown(page).getByRole('link');
const highlights = (page: Page) => resultsDropdown(page).locator('mark');

/** Queries sent to the search API from now on. */
function recordSearches(page: Page): string[] {
  const queries: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/movies/search') queries.push(url.searchParams.get('q') ?? '');
  });
  return queries;
}

async function search(page: Page, query: string): Promise<void> {
  await searchInput(page).fill(query);
  await expect(results(page).first()).toBeVisible();
}

test.describe('Movie Search', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('movie-search-bar')).toBeVisible();
  });

  test('should display the search bar on HomePage', async ({ page }) => {
    await expect(searchInput(page)).toBeVisible();
    await expect(searchInput(page)).toHaveAttribute('placeholder', 'Rechercher un film...');
  });

  test('should show search results when typing', async ({ page }) => {
    await search(page, 'Matrix');

    await expect(results(page).filter({ hasText: 'Matrix' })).toBeVisible();
  });

  test('should navigate to movie detail page when clicking a result', async ({ page }) => {
    await search(page, 'Matrix');

    await results(page).filter({ hasText: 'Matrix' }).click();

    await expect(page).toHaveURL(/\/movie\/\d+$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Matrix' })).toBeVisible();
  });

  test('should show "no results" message for invalid query', async ({ page }) => {
    await searchInput(page).fill('xyz123notfound9999');

    await expect(page.getByTestId('no-results')).toHaveText('Aucun résultat trouvé');
  });

  test('should debounce search requests', async ({ page }) => {
    const queries = recordSearches(page);

    await searchInput(page).pressSequentially('Matrix', { delay: 50 });

    await expect(results(page).first()).toBeVisible();
    expect(queries).toEqual(['Matrix']);
  });

  test('should close dropdown when clicking outside', async ({ page }) => {
    await search(page, 'Matrix');

    await page.getByRole('heading', { level: 1 }).click();

    await expect(resultsDropdown(page)).toBeHidden();
  });

  test('should support keyboard navigation', async ({ page }) => {
    await search(page, 'Matrix');

    await searchInput(page).press('ArrowDown');
    await expect(results(page).first()).toHaveClass(/bg-blue-50/);
    await searchInput(page).press('Enter');

    await expect(page).toHaveURL(/\/movie\/\d+$/);
  });

  test('should close dropdown on Escape key', async ({ page }) => {
    await search(page, 'Matrix');

    await searchInput(page).press('Escape');

    await expect(resultsDropdown(page)).toBeHidden();
  });

  test('should not search for queries shorter than 2 characters', async ({ page }) => {
    const queries = recordSearches(page);

    await searchInput(page).fill('M');
    // Nothing to wait for when no search starts: outlast the debounce
    await page.waitForTimeout(DEBOUNCE_MS + 200);

    expect(queries).toEqual([]);
    await expect(resultsDropdown(page)).toBeHidden();
  });

  test('should show a placeholder for a movie without a poster', async ({ page }) => {
    await search(page, 'Matrix');

    await expect(results(page).first().locator('svg')).toBeVisible();
    await expect(results(page).first().locator('img')).toHaveCount(0);
  });

  test('should show movie posters in search results', async ({ page }) => {
    // The seeded movies have no poster
    const poster_url = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
    await page.route('**/api/movies/search?*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.data.movies = body.data.movies.map((movie: object) => ({ ...movie, poster_url }));
      await route.fulfill({ response, json: body });
    });

    await search(page, 'Matrix');

    await expect(results(page).first().getByRole('img', { name: 'Matrix' })).toHaveAttribute('src', poster_url);
  });

  test('should highlight matching text in search results', async ({ page }) => {
    await search(page, 'mar');

    await expect(results(page).filter({ hasText: 'La Marche du test' }).locator('mark')).toHaveText('Mar');
  });

  test('should highlight the original title too', async ({ page }) => {
    await search(page, 'the');

    const originalTitle = results(page).getByText('VO: The Matrix');
    await expect(originalTitle.locator('mark')).toHaveText('The');
  });

  test('should update highlighting when query changes', async ({ page }) => {
    await search(page, 'mar');
    await expect(highlights(page).first()).toHaveText(/^mar$/i);

    await searchInput(page).fill('mat');

    await expect(results(page).filter({ hasText: 'Matin rouge' }).locator('mark')).toHaveText('Mat');
  });

  test('should have proper styling for highlighted text', async ({ page }) => {
    await search(page, 'mar');

    // The yellow of the `mark` rule in client/src/index.css
    await expect(highlights(page).first()).toHaveCSS('background-color', 'rgb(254, 240, 138)');
  });
});
