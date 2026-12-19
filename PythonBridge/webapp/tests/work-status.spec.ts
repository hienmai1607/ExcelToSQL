import {expect, test, type Page} from '@playwright/test';

// Work status (docs/work-status.md): the Opportunity list and its item grid show the status worked out by the API
// instead of the stored stage, with the same words and colours as the Overview.
const header = {
  OpportunityID: 5,
  OpportunityNumber: 'OPP-5',
  CustomerID: 1,
  CustomerName: 'Northstar',
  HeaderStage: 'Draft',
  HeaderStatus: 'In work',
  HeaderStatusNote: '1 of 2 ready',
  HeaderLate: true,
  HeaderProgress: 54,
  HeaderRowVersion: 'AAAAAAAAAAU=',
  ItemCount: 2
};
const item = (id: number, more: object = {}) => ({
  ...header,
  ItemID: id,
  ItemNumber: String(id),
  ProductID: id,
  ProductCode: 'PRD-' + id,
  ProductName: 'Nuts',
  ItemStage: 'Draft',
  ItemStatus: 'In work',
  ItemLate: true,
  ItemWaitingOn: 'Packaging team',
  ItemRowVersion: 'version-' + id,
  ...more
});
const rows = [item(1), item(2, {ItemStatus: 'Ready to propose', ItemWaitingOn: 'Sales'})];

async function setup(page: Page) {
  const grid: URL[] = [];
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (path.endsWith('/session'))
      return route.fulfill({
        json: {
          username: 'Sales',
          scopes: ['Opportunity'],
          is_admin: false,
          user_id: 10,
          permissions: {opportunities: 'edit'}
        }
      });
    if (path === '/api/workbench/preferences') return route.fulfill({json: {settings: {}, version: 0}});
    if (path === '/api/opportunity/grid') {
      grid.push(url);
      return route.fulfill({json: {rows, total: 1, page: 1}});
    }
    if (path === '/api/opportunity/response-reviews') return route.fulfill({json: {packaging: [], recipe: []}});
    return route.fulfill({json: {rows: [], total: 0}});
  });
  await page.goto('./');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  return grid;
}

test('the Opportunity list shows the work status with Late and a short note, not the stored stage', async ({
  page
}, info) => {
  await setup(page);
  const list = page.getByRole('table', {name: 'Opportunity overview', exact: true});
  await expect(list.getByRole('button', {name: 'Sort by Status', exact: true})).toBeVisible();
  const status = page.getByRole('button', {name: 'Status In work, late, open Stage Summary', exact: true});
  await expect(status.locator('.work-status')).toHaveText('In work');
  await expect(status.locator('.work-status.status-in-work')).toHaveCount(1);
  await expect(status.locator('.work-status-late')).toHaveText('Late');
  await expect(status).toContainText('1 of 2 ready');
  await expect(status.locator('[title]').first()).toHaveAttribute('title', /54% of the steps done/);
  await expect(list).not.toContainText('Draft');
  await page.screenshot({path: info.outputPath('work-status-list.png')});
  // It still opens the Stage Summary.
  await status.click();
  await expect(page.getByRole('region', {name: 'Stage Summary'})).toBeVisible();
});

test('the item grid shows each item status, and hovering says who must act', async ({page}, info) => {
  await setup(page);
  await page.getByRole('button', {name: 'View details', exact: true}).click();
  const grid = page.getByRole('table').filter({has: page.getByRole('columnheader', {name: 'Product name'})});
  await expect(grid.getByRole('columnheader', {name: /Status/})).toBeVisible();
  const ready = grid.locator('.work-status.status-ready-to-propose');
  await expect(ready).toHaveText('Ready to propose');
  await expect(grid.locator('.work-status-line').filter({hasText: 'Ready to propose'})).toHaveAttribute(
    'title',
    /Waiting on Sales/
  );
  await expect(grid.locator('.work-status.status-in-work')).toHaveCount(1);
  await page.screenshot({path: info.outputPath('work-status-items.png'), fullPage: true});
});

test('the Status filter offers the statuses and Late and sends the chosen one', async ({page}) => {
  const grid = await setup(page);
  const filter = page.getByRole('combobox', {name: 'Status', exact: true});
  const options = await filter.locator('option').allTextContents();
  expect(options).toEqual([
    'All statuses',
    'Not started',
    'In work',
    'Ready to propose',
    'Proposed',
    'On hold',
    'Awarded',
    'Lost',
    'Abandoned',
    'Canceled',
    'No items',
    'Late'
  ]);
  await filter.selectOption('Late');
  await page.getByRole('button', {name: 'Search', exact: true}).click();
  await expect.poll(() => grid.at(-1)?.searchParams.get('stage')).toBe('Late');
});

test('a change that moves the open Opportunity out of the status filter keeps it open with fresh values', async ({
  page
}) => {
  // Under the "Ready to propose" filter, Propose takes the Opportunity out of the list; its details stay open.
  const ready = [item(1, {HeaderStatus: 'Ready to propose', HeaderStatusNote: '', ItemStatus: 'Ready to propose'})];
  const proposed = [
    item(1, {ItemStage: 'Proposed', HeaderStatus: 'Proposed', ItemStatus: 'Proposed', ItemLate: false})
  ];
  let done = false;
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (path.endsWith('/session'))
      return route.fulfill({
        json: {
          username: 'Sales',
          scopes: ['Opportunity'],
          is_admin: false,
          user_id: 10,
          permissions: {opportunities: 'edit'}
        }
      });
    if (path === '/api/workbench/preferences') return route.fulfill({json: {settings: {}, version: 0}});
    if (path === '/api/opportunity/grid') {
      if (!done) return route.fulfill({json: {rows: ready, total: 1, page: 1}});
      // The filtered list no longer holds it; reading it by number does.
      return route.fulfill({
        json:
          url.searchParams.get('opportunity_number') === 'OPP-5'
            ? {rows: proposed, total: 1, page: 1}
            : {rows: [], total: 0, page: 1}
      });
    }
    if (path === '/api/opportunity/response-reviews') return route.fulfill({json: {packaging: [], recipe: []}});
    if (path.endsWith('/stage')) {
      done = true;
      return route.fulfill({json: {stage: 'Proposed'}});
    }
    return route.fulfill({json: {rows: [], total: 0}});
  });
  await page.goto('./');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.getByRole('button', {name: /open Stage Summary$/}).click();
  const card = page.getByRole('article', {name: 'Stage for Item 1', exact: true});
  await card.getByRole('button', {name: 'Mark as Proposed'}).click();
  await page.getByRole('dialog').getByRole('button', {name: 'Mark as Proposed'}).click();
  await expect(page.getByRole('region', {name: 'Stage Summary'})).toBeVisible();
  await expect(card.getByRole('button', {name: 'Awarded', exact: true})).toBeVisible();
});
