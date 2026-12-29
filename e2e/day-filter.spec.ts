import { test, expect, type Locator, type Page } from '@playwright/test';

/**
 * E2E tests for the day filter of the home page: one button per day of the
 * program week, "Maintenant" for what is still to come today, and a reset.
 */

const SELECTED = /bg-primary/;

const dayButtons = (page: Page) => page.getByTestId(/^day-selector-\d{4}-\d{2}-\d{2}$/);
const nowButton = (page: Page) => page.getByTestId('filter-bar').getByRole('button', { name: 'Maintenant' });
const resetButton = (page: Page) => page.getByRole('button', { name: 'Réinitialiser les filtres' });
const pageTitle = (page: Page) => page.getByRole('heading', { level: 1 });

/** The YYYY-MM-DD date a day button stands for. */
async function dateOf(dayButton: Locator): Promise<string> {
  return (await dayButton.getAttribute('data-testid'))!.replace('day-selector-', '');
}

interface ListedMovie {
  theaters: { showtimes: { date: string }[] }[];
}

/** Every date the showtimes of these movies fall on. */
function datesOf(movies: ListedMovie[]): string[] {
  const showtimes = movies.flatMap((movie) => movie.theaters).flatMap((theater) => theater.showtimes);
  return [...new Set(showtimes.map((showtime) => showtime.date))].sort();
}

/** "17 février 2025" for "2025-02-17", as the page writes it. */
function inFrench(date: string): string {
  return new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${date}T00:00:00Z`));
}

test.describe('Day Filter', () => {
  // The app takes "today" in UTC but the time of day from the browser
  test.use({ timezoneId: 'UTC' });

  test('shows "Maintenant", the 7 days of the week and the reset button', async ({ page }) => {
    await page.goto('/');

    await expect(dayButtons(page)).toHaveCount(7);
    await expect(nowButton(page)).toBeEnabled();
    await expect(resetButton(page)).toBeVisible();
  });

  test('shows the whole week by default, with no day selected', async ({ page }) => {
    await page.goto('/');

    await expect(pageTitle(page)).toHaveText('Au programme cette semaine');
    await expect(dayButtons(page)).toHaveCount(7);
    for (const button of await dayButtons(page).all()) {
      await expect(button).not.toHaveClass(SELECTED);
    }
  });

  test('clicking a day asks for its movies and shows the date', async ({ page }) => {
    await page.goto('/');
    // The seed has showtimes from today on, and the week may have started before
    const date = new Date().toISOString().slice(0, 10);
    const day = page.getByTestId(`day-selector-${date}`);
    const moviesOfTheDay = page.waitForResponse((response) => response.url().endsWith(`/api/movies?date=${date}`));

    await day.click();

    const { data } = await (await moviesOfTheDay).json();
    expect(datesOf(data.movies)).toEqual([date]);
    await expect(pageTitle(page)).toHaveText('Films du jour');
    await expect(page.getByText('Date sélectionnée')).toBeVisible();
    await expect(page.getByText(inFrench(date), { exact: true })).toBeVisible();
    await expect(day).toHaveClass(SELECTED);
  });

  test('clicking a day only lists the movies of that day', async ({ page }) => {
    // The seed shows the same movies every day: keep a single one for a given day
    await page.route('**/api/movies?date=*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const movies = body.data.movies.filter((movie: { title: string }) => movie.title === 'Matrix');
      await route.fulfill({ response, json: { ...body, data: { ...body.data, movies } } });
    });
    await page.goto('/');
    const movieTitles = page.getByTestId('movie-card').getByRole('heading');
    await expect(movieTitles).toHaveCount(4);

    await page.getByTestId(`day-selector-${new Date().toISOString().slice(0, 10)}`).click();
    await expect(movieTitles).toHaveText(['Matrix']);

    await resetButton(page).click();
    await expect(movieTitles).toHaveCount(4);
  });

  test('clicking another day moves the selection', async ({ page }) => {
    await page.goto('/');
    const firstDay = dayButtons(page).nth(0);
    const secondDay = dayButtons(page).nth(1);
    await firstDay.click();
    await expect(firstDay).toHaveClass(SELECTED);

    await secondDay.click();

    await expect(secondDay).toHaveClass(SELECTED);
    await expect(firstDay).not.toHaveClass(SELECTED);
    await expect(pageTitle(page)).toHaveText('Films du jour');
    await expect(page.getByText(inFrench(await dateOf(secondDay)), { exact: true })).toBeVisible();
  });

  test('the reset button brings the whole week back', async ({ page }) => {
    await page.goto('/');
    const day = dayButtons(page).first();
    await day.click();
    await expect(pageTitle(page)).toHaveText('Films du jour');

    await resetButton(page).click();

    await expect(pageTitle(page)).toHaveText('Au programme cette semaine');
    await expect(day).not.toHaveClass(SELECTED);
  });

  test('"Maintenant" hides the showtimes of today that have started', async ({ page }) => {
    const today = new Date().toISOString().slice(0, 10);
    // Every seeded movie is shown at 14:00 and 20:30
    await page.clock.setFixedTime(new Date(`${today}T15:00:00Z`));
    await page.goto('/');

    await nowButton(page).click();

    await expect(page.getByText(inFrench(today), { exact: true })).toBeVisible();
    const matrix = page.getByTestId('movie-card').filter({ hasText: 'Matrix' });
    await matrix.getByRole('button', { name: 'Voir les horaires' }).click();
    await expect(matrix.getByRole('button', { name: '20:30' }).first()).toBeVisible();
    await expect(matrix.getByRole('button', { name: '14:00' })).toHaveCount(0);
  });

  test('empty state message depends on the filter', async ({ page }) => {
    // The seed has movies for the whole week: serve an empty program instead
    await page.route(/\/api\/movies(\?date=.*)?$/, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, data: { ...body.data, movies: [] } } });
    });
    await page.goto('/');
    await expect(page.getByText('Aucun film programmé pour le moment.')).toBeVisible();

    await dayButtons(page).first().click();

    await expect(page.getByText('Aucun film programmé pour cette date.')).toBeVisible();
  });
});
