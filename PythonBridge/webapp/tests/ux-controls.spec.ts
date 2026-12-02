import {test, expect, type Page} from '@playwright/test';

// Searchable drop-downs, grouped numbers, explained disabled saves and labelled page toolbars.
const products = Array.from({length: 12}, (_, i) => ({
  ID: 100 + i,
  ProductCode: 'PRD-' + String(1000 + i),
  ProductName: ['Roasted almonds', 'Cashew mix', 'Salted pistachios', 'Macadamia halves'][i % 4] + ' ' + (i + 1),
  CustomerID: 1
}));
async function setup(page: Page, beforeSignIn?: () => Promise<void>) {
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (path.endsWith('/session'))
      return route.fulfill({json: {username: 'Sales', user_id: 10, scopes: ['Opportunity'], is_admin: false}});
    if (path === '/api/opportunity/grid') return route.fulfill({json: {rows: [], total: 0, page: 1}});
    if (path === '/api/opportunity/lookups')
      return route.fulfill({
        json: {
          packagingTypes: [],
          pallets: [],
          currencies: [{ID: 1, CurrencyCode: 'VND', CurrencyName: 'Vietnamese Dong'}],
          customers: [
            {ID: 1, CustomerName: 'Northstar', CustomerCurrencyCode: 'USD', CurrencyID: 2},
            {ID: 2, CustomerName: 'Empty shelf', CustomerCurrencyCode: 'USD', CurrencyID: 2}
          ],
          products: url.searchParams.get('customer_id') === '2' ? [] : products
        }
      });
    if (path.endsWith('/preferences'))
      return route.fulfill({json: {settings: {dark: false, nav_hidden: false}, version: 0}});
    return route.fulfill({json: {rows: [], total: 0, page: 1}});
  });
  await beforeSignIn?.();
  await page.goto('./');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
}
async function newOpportunity(page: Page, customer = '1') {
  await page.getByRole('button', {name: 'New Opportunity', exact: true}).click();
  const form = page.getByRole('dialog', {name: 'New Opportunity', exact: true});
  await form.getByLabel('Customer *', {exact: true}).selectOption(customer);
  return form;
}

test('a long drop-down opens a search panel: type to filter, name first, Enter chooses', async ({page}, info) => {
  await setup(page);
  const form = await newOpportunity(page);
  const product = form.getByRole('region', {name: 'Item 1', exact: true}).getByLabel('Product *');
  await product.click();
  const panel = page.locator('.select-search');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('combobox')).toBeFocused();
  await panel.getByRole('combobox').fill('pistach');
  const options = panel.getByRole('option');
  await expect(options).toHaveCount(3);
  // "CODE — Name" choices show the name first and the code in small text.
  await expect(options.first().locator('span')).toHaveText('Salted pistachios 3');
  await expect(options.first().locator('small')).toHaveText('PRD-1002');
  await page.screenshot({path: info.outputPath('search-panel.png')});
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(panel).toHaveCount(0);
  await expect(product).toHaveValue('106');
  await expect(product).toBeFocused();
});

test('typing on a focused long drop-down starts the search; Escape closes and keeps the value', async ({page}) => {
  await setup(page);
  const form = await newOpportunity(page);
  const product = form.getByRole('region', {name: 'Item 1', exact: true}).getByLabel('Product *');
  await product.selectOption('101');
  await product.focus();
  await page.keyboard.type('mac');
  const panel = page.locator('.select-search');
  await expect(panel.getByRole('combobox')).toHaveValue('mac');
  await expect(panel.getByRole('option')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(product).toHaveValue('101');
});

test('short drop-downs keep the browser list', async ({page}) => {
  await setup(page);
  await page.getByRole('button', {name: 'New Opportunity', exact: true}).click();
  const form = page.getByRole('dialog', {name: 'New Opportunity', exact: true});
  await form.getByLabel('Customer *', {exact: true}).click();
  await expect(page.locator('.select-search')).toHaveCount(0);
});

test('number boxes show thousand separators except while typing, and save plain digits', async ({page}) => {
  await setup(page);
  const form = await newOpportunity(page);
  const units = form.getByRole('region', {name: 'Item 1', exact: true}).getByLabel('Annual units *');
  await units.fill('12000');
  await expect(units).toHaveValue('12000');
  await units.blur();
  await expect(units).toHaveValue('12,000');
  await units.focus();
  await expect(units).toHaveValue('12000');
  // Replacing a shown "12,000" (as Tab or select-all does) replaces it rather than appending.
  await units.blur();
  await units.fill('300');
  await expect(units).toHaveValue('300');
  const rate = form.getByLabel('Exchange rate VND per USD *', {exact: true});
  await rate.fill('26,500');
  await rate.blur();
  await expect(rate).toHaveValue('26,500');
  await rate.focus();
  await expect(rate).toHaveValue('26500');
});

test('a disabled save says why', async ({page}) => {
  await setup(page);
  const form = await newOpportunity(page, '2');
  const save = form.getByRole('button', {name: 'Review & save', exact: true});
  await expect(save).toBeDisabled();
  await expect(form.getByText('No Products are available for this Customer.', {exact: true})).toBeVisible();
  await expect(save).toHaveAttribute('title', 'No Products are available for this Customer.');
});

test('page toolbars label their buttons in one order', async ({page}) => {
  await setup(page);
  const toolbar = page.locator('main .view-toolbar').first();
  const buttons = toolbar.locator('.icon-button[data-icon]');
  await expect(toolbar.locator('.icon-button[data-icon="refresh"]')).toBeVisible();
  const labels = await buttons.evaluateAll(list =>
    list
      .filter(b => (b as HTMLElement).offsetParent)
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
      .map(b => getComputedStyle(b, '::after').content.replaceAll('"', ''))
  );
  // Whichever of the standard buttons a page has appear in the standard order, each with its word.
  const order = ['Refresh', 'Layout', 'Sort', 'Excel'];
  const standard = labels.filter(l => order.includes(l));
  expect(standard).toEqual(order.filter(l => standard.includes(l)));
  expect(standard).toEqual(expect.arrayContaining(['Refresh', 'Layout', 'Sort']));
  await page.setViewportSize({width: 390, height: 844});
  expect(await buttons.first().evaluate(b => getComputedStyle(b, '::after').content)).toBe('none');
});

test('an editor with changes says so beside its title, and Ctrl+S presses its save button', async ({page}) => {
  await setup(page);
  await page.getByRole('button', {name: 'New Opportunity', exact: true}).click();
  const form = page.getByRole('dialog', {name: 'New Opportunity', exact: true});
  const cue = () =>
    form
      .locator('h2')
      .first()
      .evaluate(h => getComputedStyle(h, '::after').content);
  await form.getByLabel('Customer *', {exact: true}).selectOption('1');
  await form.getByLabel('Description *', {exact: true}).fill('Retail launch');
  await expect(form).toHaveAttribute('data-dirty', 'true');
  expect(await cue()).toContain('Unsaved changes');
  await form
    .getByRole('button', {name: 'Review & save', exact: true})
    .evaluate(b => b.addEventListener('click', () => ((window as any).savePressed = true)));
  await form.getByLabel('Description *', {exact: true}).press('Control+s');
  expect(await page.evaluate(() => (window as any).savePressed)).toBe(true);
});

test('an empty filtered list offers Clear filters, which clears them', async ({page}) => {
  await setup(page);
  const number = page.getByLabel('Opportunity number', {exact: true});
  // Wait until the list (and its saved layout) has loaded before typing a filter.
  await expect(page.locator('.empty-state')).toBeVisible();
  await number.fill('OPP-NONE');
  await expect(number).toHaveValue('OPP-NONE');
  await page.getByRole('button', {name: 'Search', exact: true}).click();
  const empty = page.locator('.empty-state');
  await expect(empty.getByText('No opportunities match these filters.', {exact: true})).toBeVisible();
  await empty.getByRole('button', {name: 'Clear filters', exact: true}).click();
  await expect(number).toHaveValue('');
  await expect(empty.getByRole('button', {name: 'Clear filters', exact: true})).toHaveCount(0);
});

test('the open-views trail uses readable page names', async ({page}) => {
  await setup(page);
  await page.getByRole('button', {name: 'New Opportunity', exact: true}).click();
  const trail = page
    .getByRole('dialog', {name: 'New Opportunity', exact: true})
    .getByRole('navigation', {name: 'Open views', exact: true});
  await expect(trail.getByRole('listitem')).toHaveText(['Opportunities List', 'Add new Opportunity']);
  expect(await trail.evaluate(t => getComputedStyle(t).boxShadow)).toBe('none');
});

test('a filter typed before the saved layout arrives is kept', async ({page}) => {
  // The saved profile answers late; the list is already usable and the user starts typing.
  let release: () => void = () => {};
  const late = new Promise<void>(resolve => (release = resolve));
  // Registered after the catch-all so it answers the profile request first.
  await setup(page, () =>
    page.route('**/api/workbench/preferences', async route => {
      if (route.request().method() === 'GET') await late;
      return route.fulfill({json: {settings: {dark: false, nav_hidden: false}, version: 0}});
    })
  );
  const number = page.getByLabel('Opportunity number', {exact: true});
  await number.fill('OPP-2026');
  release();
  await expect(page.getByLabel('Colour theme', {exact: true})).toBeEnabled();
  await expect(number).toHaveValue('OPP-2026');
});
