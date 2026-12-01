import {test, expect, type Page} from '@playwright/test';

// Navigation: Ctrl K page and record search, favourites saved in the profile, collapsible sidebar groups.
async function mock(page: Page, settings: Record<string, unknown> = {}) {
  let profile = {settings: {dark: false, nav_hidden: false, ...settings}, version: 0};
  const saved: any[] = [];
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (path.endsWith('/session'))
      return route.fulfill({json: {username: 'Admin', user_id: 2, scopes: ['Admin'], is_admin: true}});
    if (path.endsWith('/preferences')) {
      if (route.request().method() === 'POST') {
        saved.push(route.request().postDataJSON().settings);
        profile = {settings: saved.at(-1), version: profile.version + 1};
      }
      return route.fulfill({json: profile});
    }
    return route.fulfill({json: {rows: [], total: 0, page: 1}});
  });
  await page.goto('./');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await expect(page.getByLabel('Colour theme', {exact: true})).toBeEnabled();
  return saved;
}
const pathOf = (page: Page) => new URL(page.url()).pathname;
const nav = (page: Page) => page.getByRole('navigation', {name: 'Workspace navigation'});

test('Ctrl K finds a page by name and opens it', async ({page}, info) => {
  await mock(page);
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', {name: 'Go to page or record'});
  await expect(palette).toBeVisible();
  await palette.getByRole('combobox').fill('ingp');
  await expect(palette.getByRole('option').first()).toContainText('Ingredient Pricing');
  await page.screenshot({path: info.outputPath('palette.png')});
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
  await expect.poll(() => pathOf(page)).toBe('/workbench/ingredient-prices');
});

test('a record number opens that Opportunity or Recipe Sheet', async ({page}) => {
  await mock(page);
  await page.getByRole('button', {name: 'Go to page or record', exact: true}).click();
  const palette = page.getByRole('dialog', {name: 'Go to page or record'});
  await palette.getByRole('combobox').fill('opp-2026-10373');
  await expect(palette.getByRole('option').first()).toHaveText(/Open OPP-2026-10373/);
  await page.keyboard.press('Enter');
  await expect.poll(() => pathOf(page)).toBe('/workbench/opportunities/OPP-2026-10373');
  await page.keyboard.press('Control+k');
  await palette.getByRole('combobox').fill('RCP 28373');
  await expect(palette.getByRole('option').first()).toHaveText(/Open RCP-0000028373/);
  await page.keyboard.press('Enter');
  await expect.poll(() => pathOf(page)).toBe('/workbench/recipe-sheets/RCP-0000028373');
});

test('Escape closes the search and arrow keys move the selection', async ({page}) => {
  await mock(page);
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', {name: 'Go to page or record'});
  await palette.getByRole('combobox').fill('master');
  const options = palette.getByRole('option');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
});

test('favourites are saved in the profile and listed first in the sidebar and the search', async ({page}, info) => {
  const saved = await mock(page);
  await nav(page).getByRole('button', {name: 'Add Recipe Sheets to favourites', exact: true}).click();
  await expect.poll(() => saved.at(-1)?.favourites).toEqual(['recipe-sheets']);
  const favourites = nav(page).getByRole('region', {name: 'Favourites'});
  await expect(favourites.getByRole('button', {name: 'Recipe Sheets', exact: true})).toBeVisible();
  await page.screenshot({path: info.outputPath('favourites.png')});
  await page.keyboard.press('Control+k');
  const first = page.getByRole('dialog', {name: 'Go to page or record'}).getByRole('option').first();
  await expect(first).toContainText('Recipe Sheets');
  await expect(first).toContainText('Favourite');
  await page.keyboard.press('Escape');
  await nav(page).getByRole('button', {name: 'Remove Recipe Sheets from favourites', exact: true}).click();
  await expect.poll(() => saved.at(-1)?.favourites).toEqual([]);
  await expect(nav(page).getByRole('region', {name: 'Favourites'})).toHaveCount(0);
});

test('a collapsed group hides its pages, stays collapsed after reload, and opens for the current page', async ({
  page
}) => {
  await mock(page);
  const toggle = nav(page).getByRole('button', {name: 'Packaging pages', exact: true});
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(nav(page).getByRole('button', {name: 'Packaging Material', exact: true})).toBeHidden();
  await page.reload();
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await expect(nav(page).getByRole('button', {name: 'Packaging pages', exact: true})).toHaveAttribute(
    'aria-expanded',
    'false'
  );
  // Opening a page of a collapsed group (here through the search) shows the group again.
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog', {name: 'Go to page or record'}).getByRole('combobox').fill('packaging material');
  await page.keyboard.press('Enter');
  await expect(nav(page).getByRole('button', {name: 'Packaging Material', exact: true})).toBeVisible();
});
