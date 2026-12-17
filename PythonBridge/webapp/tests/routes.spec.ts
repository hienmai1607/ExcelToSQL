import {test, expect, type Page} from '@playwright/test';
const rv = 'AAAAAAAAAAE=';
const header = {
  OpportunityID: 1,
  OpportunityNumber: 'OPP-2026-00042',
  CustomerID: 1,
  CustomerName: 'Northstar',
  CustomerCurrencyCode: 'USD',
  HeaderStage: 'Draft',
  HeaderRowVersion: rv,
  OpportunityDesc: 'Linked opportunity',
  BidOpen: '2026-09-01',
  BidClose: '2026-10-01',
  ExchangeRateVNDPerUSD: 25000,
  ExchangeRateCustomerCurrencyPerUSD: 1
};
const item = {
  ...header,
  ItemID: 7,
  ProductID: 2,
  ProductCode: 'PRD-7',
  ProductName: 'Almonds',
  ItemStage: 'Draft',
  ItemRowVersion: rv
};
const sheet = {
  ID: 27820,
  RowVersion: rv,
  SheetNumber: 'RCP-0000027820',
  RequestNumber: 'RRQ-1',
  Revision: 1,
  RequestItemID: 11,
  Status: 'Draft',
  ApprovalStatus: 'Draft',
  PICUserID: 2,
  PIC: 'Admin',
  IsOpen: true,
  IsLinked: true,
  WeightGrams: 200,
  AnnualUnit: 1000,
  EstPctAwarded: 50,
  ExchangeRateVNDPerUSD: '26500',
  GradeSnapshot: JSON.stringify({items: [{ParentID: '0', ID: 1, RawGradeID: 42, Grade: 'Cashews', RatioPct: 100}]}),
  ProductCode: 'PRD-1',
  ProductName: 'Cashews'
};
async function setup(page: Page, path = './', scopes = ['Admin']) {
  const gridQueries: URLSearchParams[] = [];
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (path.endsWith('/session'))
      return route.fulfill({json: {username: 'Admin', user_id: 2, scopes, is_admin: scopes.includes('Admin')}});
    if (path.endsWith('/preferences')) return route.fulfill({json: {settings: {}, version: 0}});
    if (path === '/api/opportunity/grid') {
      gridQueries.push(url.searchParams);
      const wanted = url.searchParams.get('opportunity_number');
      return route.fulfill({
        json: {rows: !wanted || wanted === header.OpportunityNumber ? [item] : [], total: 1, page: 1}
      });
    }
    if (path === '/api/npd/lookups')
      return route.fulfill({
        json: {units: [], vendors: [], currencies: [], ingredients: [], members: [], processTypes: []}
      });
    if (path === '/api/npd/sheets') return route.fulfill({json: {rows: [sheet], total: 1}});
    if (path === '/api/npd/sheets/27820')
      return route.fulfill({
        json: {
          row: sheet,
          lines: [{Kind: 'Raw', GradePath: '0/1', RatioPct: '100', LossPct: '0'}],
          calculation: {Lines: [], Issues: [], Warnings: [], RatioTotal: 100}
        }
      });
    return route.fulfill({json: {rows: [], total: 0}});
  });
  await page.goto(path);
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  return gridQueries;
}
const pathOf = (page: Page) => new URL(page.url()).pathname;

test('pages have their own address and Back/Forward move between them', async ({page}) => {
  await setup(page);
  await expect.poll(() => pathOf(page)).toBe('/workbench/opportunities');
  await page.getByRole('navigation').getByRole('button', {name: 'Recipe Sheets', exact: true}).click();
  await expect.poll(() => pathOf(page)).toBe('/workbench/recipe-sheets');
  await expect(page.getByRole('heading', {name: 'Recipe Sheets'})).toBeVisible();
  await page.goBack();
  await expect.poll(() => pathOf(page)).toBe('/workbench/opportunities');
  await expect(page.getByRole('button', {name: 'View details'}).first()).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading', {name: 'Recipe Sheets'})).toBeVisible();
});

test('an Opportunity link opens its details, survives refresh, and closing updates the address', async ({page}) => {
  const queries = await setup(page, './opportunities/OPP-2026-00042');
  await expect(page.getByRole('table', {name: 'Opportunity items', exact: true})).toBeVisible();
  expect(queries.some(q => q.get('opportunity_number') === 'OPP-2026-00042')).toBe(true);
  await page.reload();
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await expect(page.getByRole('table', {name: 'Opportunity items', exact: true})).toBeVisible();
  await page.goBack();
  await expect.poll(() => pathOf(page)).not.toBe('/workbench/opportunities/OPP-2026-00042');
});

test('opening details from the list puts the Opportunity in the address; Back closes it', async ({page}) => {
  await setup(page);
  await page.getByRole('button', {name: 'View details'}).first().click();
  await expect.poll(() => pathOf(page)).toBe('/workbench/opportunities/OPP-2026-00042');
  await page.goBack();
  await expect.poll(() => pathOf(page)).toBe('/workbench/opportunities');
  await expect(page.getByRole('table', {name: 'Opportunity items', exact: true})).toHaveCount(0);
});

test('an unknown Opportunity number explains and returns to the list', async ({page}) => {
  await setup(page, './opportunities/OPP-NOT-THERE');
  await expect(page.getByText('Opportunity OPP-NOT-THERE was not found', {exact: false})).toBeVisible();
  await expect.poll(() => pathOf(page)).toBe('/workbench/opportunities');
});

test('a Recipe Code link opens the sheet and closing it updates the address', async ({page}) => {
  await setup(page, './recipe-sheets/RCP-0000027820');
  const dialog = page.getByRole('dialog', {name: 'RCP-0000027820', exact: true});
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name: 'Close Recipe Sheet', exact: true}).click();
  await expect.poll(() => pathOf(page)).toBe('/workbench/recipe-sheets');
});

test('a sheet opened on Recipe Requests has its own address there too', async ({page}) => {
  await setup(page, './recipe-requests/RCP-0000027820');
  const dialog = page.getByRole('dialog', {name: 'RCP-0000027820', exact: true});
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name: 'Close Recipe Sheet', exact: true}).click();
  await expect.poll(() => pathOf(page)).toBe('/workbench/recipe-requests');
});

test('a page the user cannot open falls back to their own page', async ({page}) => {
  await setup(page, './administrator-only-page', ['Opportunity']);
  await expect.poll(() => pathOf(page)).toBe('/workbench/opportunities');
});

test('a Packaging Request link from an email opens that request', async ({page}) => {
  const request = {RequestID: 34020, RequestNumber: 'PCR-34020', OpportunityNumber: 'OPP-1', CustomerName: 'Northstar'},
    opened: string[] = [];
  await setup(page, './requests/PCR-34020');
  await page.route('**/api/workbench/requests**', route => {
    const search = new URL(route.request().url()).searchParams.get('search');
    return route.fulfill({json: {rows: search === 'PCR-34020' ? [request] : [], total: 1}});
  });
  await page.route('**/api/packaging/requests**', route => {
    opened.push(new URL(route.request().url()).searchParams.get('request_id') ?? '');
    return route.fulfill({json: {rows: [], total: 0}});
  });
  await page.reload();
  const signIn = page.getByRole('button', {name: 'Sign in', exact: true});
  await expect(signIn.or(page.getByRole('heading', {name: 'Packaging Requests'})).first()).toBeVisible();
  if (await signIn.isVisible()) await signIn.click();
  await expect.poll(() => opened).toContain('34020');
});

test('a Recipe Request link from an email opens that request', async ({page}) => {
  const request = {ID: 1712, RequestNumber: 'RRQ-0000001712', OpportunityNumber: 'OPP-1', CustomerName: 'Northstar'},
    opened: string[] = [];
  await setup(page, './recipe-requests/RRQ-0000001712');
  await page.route('**/api/npd/requests**', route => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/api/npd/requests') {
      opened.push(url.pathname);
      return route.fulfill({json: {rows: [], total: 0}});
    }
    return route.fulfill({json: {rows: url.searchParams.get('search') ? [request] : [], total: 1}});
  });
  await page.reload();
  const signIn = page.getByRole('button', {name: 'Sign in', exact: true});
  await expect(signIn.or(page.getByRole('heading', {name: 'Recipe Requests'})).first()).toBeVisible();
  if (await signIn.isVisible()) await signIn.click();
  await expect.poll(() => opened.some(path => path.includes('/1712'))).toBe(true);
});
