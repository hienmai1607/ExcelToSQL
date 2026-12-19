import {expect, test, type Page} from '@playwright/test';

// Overview report (docs/overview-report.md): step rings split per item, filters, links and the workflow below a row.
const steps = [
  ['review', 'Product', 'Product Review', 'Sales'],
  ['pkg-requested', 'Packaging', 'Requested', 'Sales'],
  ['pkg-pic', 'Packaging', 'PIC assigned', 'Packaging Manager'],
  ['pkg-submitted', 'Packaging', 'Submitted', 'Packaging team'],
  ['pkg-approved', 'Packaging', 'Approved', 'Packaging Manager'],
  ['rcp-requested', 'Recipe', 'Requested', 'Sales'],
  ['rcp-pic', 'Recipe', 'PIC assigned', 'NPD Manager'],
  ['rcp-submitted', 'Recipe', 'Submitted', 'NPD team'],
  ['rcp-approved', 'Recipe', 'Approved', 'NPD Manager'],
  ['tcb-entries', 'TCB', 'Entries', 'Sales'],
  ['tcb-review', 'TCB', 'Review', 'Sales'],
  ['proposed', 'Customer', 'Proposed', 'Sales'],
  ['result', 'Customer', 'Result', 'Customer']
].map(([Key, Lane, Label, Owner]) => ({Key, Lane, Label, Owner}));
/** Steps done up to `done` (count), recipe steps not related unless `recipe`. */
const stepsOf = (done: number, recipe = false, more: Record<string, object> = {}) =>
  Object.fromEntries(
    steps.map((s, i) => [
      s.Key,
      {
        state: s.Lane === 'Recipe' && !recipe ? 'na' : i < done ? 'done' : 'open',
        detail: s.Lane === 'Recipe' && !recipe ? 'Recipe not required' : i < done ? 'Done' : 'Waiting',
        ...more[s.Key]
      }
    ])
  );
const item = (id: number, number: string, done: number, more: object = {}, recipe = false) => ({
  ItemID: id,
  ItemNumber: number,
  ProductCode: 'PRD-' + id,
  ProductName: 'Cashews ' + id,
  ItemStage: 'Draft',
  Status: 'In work',
  Late: false,
  Mix: false,
  Children: 0,
  WaitingOn: ['Packaging team'],
  Steps: stepsOf(done, recipe),
  ...more
});
const opportunity = (id: number, more: object) => ({
  OpportunityID: id,
  OpportunityNumber: 'OPP-' + id,
  OpportunityDesc: 'Snack Nut RFI ' + id,
  CustomerName: 'Customer ' + id,
  HeaderStage: 'Draft',
  BidOpen: '2026-12-01',
  BidClose: '2027-01-15',
  EstimateDeliveryDate: '',
  SalesPerson: 'sales.one',
  MarketCode: 'US',
  MarketName: 'United States',
  UpdatedAt: '2026-12-10T10:00:00',
  Progress: 40,
  Status: 'In work',
  StatusNote: '',
  Late: false,
  WaitingOn: {'Packaging team': 1},
  ...more
});
const reply = {
  opportunities: [
    opportunity(3, {
      Items: [
        item(31, '1', 3, {Late: true}),
        item(32, '2', 1, {WaitingOn: ['Sales']}),
        item(33, '3', 0, {
          ItemStage: 'Canceled',
          Status: 'Canceled',
          WaitingOn: [],
          Steps: Object.fromEntries(steps.map(st => [st.Key, {state: 'na', detail: 'Item canceled'}]))
        })
      ],
      WaitingOn: {'Packaging team': 1, Sales: 1},
      Progress: 25,
      BidClose: '2026-12-01',
      Late: true
    }),
    opportunity(2, {
      CustomerName: 'Alpha Foods',
      MarketCode: 'JP',
      Status: 'On hold',
      HeaderStage: 'On hold',
      Items: [
        item(
          21,
          '1',
          7,
          {ItemStage: 'On hold', Status: 'On hold', WaitingOn: ['On hold'], Mix: true, Children: 2},
          true
        )
      ],
      WaitingOn: {'On hold': 1},
      Progress: 60
    }),
    opportunity(1, {
      Status: 'Awarded',
      HeaderStage: 'Closed',
      Items: [item(11, '1', 13, {ItemStage: 'Awarded', Status: 'Awarded', WaitingOn: []})],
      WaitingOn: {},
      Progress: 100
    })
  ],
  total: 3,
  limit: 300,
  truncated: false,
  markets: [
    {Code: 'JP', Name: 'Japan'},
    {Code: 'US', Name: 'United States'}
  ],
  salesPeople: ['sales.one'],
  steps
};

async function setup(page: Page) {
  const reads: URL[] = [],
    grid: URL[] = [];
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (path.endsWith('/session'))
      return route.fulfill({
        json: {
          username: 'sales.one',
          scopes: ['Opportunity'],
          is_admin: false,
          user_id: 10,
          permissions: {opportunities: 'edit', overview: 'display'}
        }
      });
    if (path === '/api/workbench/preferences') return route.fulfill({json: {settings: {}, version: 0}});
    if (path === '/api/overview') {
      reads.push(url);
      return route.fulfill({json: reply});
    }
    if (path === '/api/overview/OPP-3/items')
      return route.fulfill({
        json: {
          rows: [31, 32].map((id, i) => ({
            OpportunityID: 3,
            OpportunityNumber: 'OPP-3',
            HeaderStage: 'Draft',
            ItemID: id,
            ItemNumber: String(i + 1),
            ProductCode: 'PRD-' + id,
            ProductName: 'Cashews ' + id,
            ItemStage: 'Draft'
          }))
        }
      });
    if (path === '/api/opportunity/grid') {
      grid.push(url);
      return route.fulfill({json: {rows: [], total: 0, page: 1}});
    }
    return route.fulfill({json: {rows: [], total: 0}});
  });
  await page.goto('./overview');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Overview', exact: true})).toBeVisible();
  return Object.assign(reads, {grid});
}
const row = (page: Page, number: string) =>
  page.getByRole('table', {name: 'Overview', exact: true}).locator('tbody tr').filter({hasText: number}).first();

test('each step ring has one part per item: green done, red not done, gray not related', async ({page}, info) => {
  await setup(page);
  const three = row(page, 'OPP-3');
  // Product Review: item 1 and 2 done, item 3 canceled (not related).
  const review = three.getByRole('img', {name: /^Product Product Review: 2 of 2 items complete$/});
  await expect(review).toBeVisible();
  await expect(review.locator('path')).toHaveCount(3);
  await expect(review.locator('path.ring-done')).toHaveCount(2);
  await expect(review.locator('path.ring-na')).toHaveCount(1);
  // Packaging Requested: only item 1 done.
  const requested = three.getByRole('img', {name: 'Packaging Requested: 1 of 2 items complete', exact: true});
  await expect(requested.locator('path.ring-done')).toHaveCount(1);
  await expect(requested.locator('path.ring-open')).toHaveCount(1);
  await expect(requested.locator('path.ring-na')).toHaveCount(1);
  // A recipe that no item needs is gray all round.
  await expect(three.getByRole('img', {name: 'Recipe Requested: not related to any item', exact: true})).toBeVisible();
  // One item: a full ring.
  await expect(
    row(page, 'OPP-1')
      .getByRole('img', {name: /^Customer Result: 1 of 1/})
      .locator('circle.ring-done')
  ).toHaveCount(1);
  // Hover shows each item's state.
  await requested.hover();
  const pop = page.getByRole('tooltip').filter({hasText: 'Packaging · Requested'});
  await expect(pop).toBeVisible();
  await expect(pop).toContainText('Item 1 · PRD-31 · Cashews 31Complete');
  await expect(pop).toContainText('Item 2 · PRD-32 · Cashews 32Not complete');
  await expect(pop).toContainText('Item 3 · PRD-33 · Cashews 33Not related');
  await page.screenshot({path: info.outputPath('overview.png'), fullPage: true});
});

test('status, waiting and step filters narrow the list; header filters go to the API', async ({page}) => {
  const reads = await setup(page);
  const table = page.getByRole('table', {name: 'Overview', exact: true});
  await expect(table.locator('tbody tr')).toHaveCount(3);
  await page
    .getByRole('region', {name: 'Opportunities by status'})
    .getByRole('button', {name: /On hold/})
    .click();
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(row(page, 'OPP-2')).toContainText('On hold');
  await page
    .getByRole('region', {name: 'Opportunities by status'})
    .getByRole('button', {name: /On hold/})
    .click();
  // The same status words as the Opportunity list; Late is a separate mark and a filter of its own.
  await expect(row(page, 'OPP-3').locator('.work-status')).toHaveText('In work');
  await expect(row(page, 'OPP-3').locator('.work-status-late')).toHaveText('Late');
  await expect(row(page, 'OPP-1').locator('.work-status-late')).toHaveCount(0);
  await page.getByLabel('Opportunity status', {exact: true}).selectOption('Late');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(row(page, 'OPP-3')).toBeVisible();
  await page.getByLabel('Opportunity status', {exact: true}).selectOption('');
  // The stored stage filter is gone: the status covers it.
  await expect(page.getByLabel('Opportunity stage', {exact: true})).toHaveCount(0);
  await page.getByLabel('Waiting on', {exact: true}).selectOption('Sales');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(row(page, 'OPP-3')).toBeVisible();
  await page.getByLabel('Waiting on', {exact: true}).selectOption('');
  await page.getByLabel('Step', {exact: true}).selectOption('rcp-requested');
  await page.getByLabel('Step status', {exact: true}).selectOption('done');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(row(page, 'OPP-2')).toBeVisible();
  await page.getByLabel('Country', {exact: true}).selectOption('JP');
  await expect.poll(() => reads.at(-1)?.searchParams.get('market')).toBe('JP');
  await page.getByLabel('Sales person', {exact: true}).selectOption('sales.one');
  await expect.poll(() => reads.at(-1)?.searchParams.get('sales')).toBe('sales.one');
  await page.getByLabel('Customer', {exact: true}).fill('Alpha');
  await page.getByRole('button', {name: 'Search', exact: true}).click();
  await expect.poll(() => reads.at(-1)?.searchParams.get('customer')).toBe('Alpha');
});

test('a row opens the workflow of its items, and the number opens the Opportunity', async ({page}) => {
  const {grid} = await setup(page);
  await page.getByRole('button', {name: 'Show workflow of OPP-3', exact: true}).click();
  await expect(page.getByRole('region', {name: 'Stage Summary'})).toBeVisible();
  await expect(page.getByRole('article', {name: 'Stage for Item 2', exact: true})).toBeVisible();
  await page.getByRole('button', {name: 'Hide workflow of OPP-3', exact: true}).click();
  await expect(page.getByRole('region', {name: 'Stage Summary'})).toHaveCount(0);
  await page.getByRole('button', {name: 'Open OPP-1', exact: true}).click();
  // The Opportunities page looks the number up to open it.
  await expect.poll(() => grid.some(u => u.searchParams.get('opportunity_number') === 'OPP-1')).toBe(true);
});
