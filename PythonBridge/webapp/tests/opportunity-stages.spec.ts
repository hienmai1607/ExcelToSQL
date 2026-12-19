import {expect, test, type Page} from '@playwright/test';

const header = {
  OpportunityID: 5,
  OpportunityNumber: 'OPP-5',
  CustomerID: 1,
  CustomerName: 'Northstar',
  HeaderStage: 'Draft',
  HeaderRowVersion: 'AAAAAAAAAAU='
};
const item = (id: number, more: object = {}) => ({
  ...header,
  ItemID: id,
  ItemNumber: String(id),
  ProductID: id,
  ProductCode: 'PRD-' + id,
  ProductName: 'Nuts',
  ItemStage: 'Draft',
  ItemRowVersion: 'version-' + id,
  ...more
});

async function setup(page: Page, rows: object[], permission = 'edit') {
  const sent: {path: string; body: Record<string, unknown>}[] = [];
  const state = {rows, fail: false};
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session'))
      return route.fulfill({
        json: {
          username: 'Sales',
          scopes: ['Opportunity'],
          is_admin: false,
          user_id: 10,
          permissions: {opportunities: permission}
        }
      });
    if (path === '/api/workbench/preferences') return route.fulfill({json: {settings: {}, version: 0}});
    if (path === '/api/opportunity/grid') return route.fulfill({json: {rows: state.rows, total: 1, page: 1}});
    if (path === '/api/opportunity/response-reviews') return route.fulfill({json: {packaging: [], recipe: []}});
    if (path.endsWith('/stage') || path.endsWith('/close')) {
      sent.push({path, body: route.request().postDataJSON()});
      return state.fail ? route.abort() : route.fulfill({json: {stage: 'Done'}});
    }
    return route.fulfill({json: {rows: [], total: 0}});
  });
  await page.goto('./');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.getByRole('button', {name: /open Stage Summary$/}).click();
  return {sent, state};
}
const card = (page: Page, number: string) => page.getByRole('article', {name: 'Stage for Item ' + number, exact: true});

test('a Mix parent is proposed with its children, and warns about open work', async ({page}) => {
  const {sent, state} = await setup(page, [
    item(1, {HasOpenPackagingRequest: true, OpenPackagingRequestNumber: 'PCR-9'}),
    item(2, {ParentItemID: 1, ItemNumber: '1.1'})
  ]);
  await expect(card(page, '1.1').getByRole('button', {name: 'Mark as Proposed'})).toHaveCount(0);
  await expect(card(page, '1').getByRole('button', {name: 'Awarded', exact: true})).toHaveCount(0);
  await card(page, '1').getByRole('button', {name: 'Mark as Proposed'}).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('parent and all its child items');
  await expect(dialog).toContainText('PCR-9 is still open');
  await expect(dialog).toContainText('TCB Review of this item is not complete');
  state.rows = [item(1, {ItemStage: 'Proposed'}), item(2, {ParentItemID: 1, ItemNumber: '1.1', ItemStage: 'Proposed'})];
  await dialog.getByRole('button', {name: 'Mark as Proposed'}).click();
  await expect(dialog).toHaveCount(0);
  expect(sent[0].path).toBe('/api/opportunity/items/1/stage');
  expect(sent[0].body).toMatchObject({Action: 'Propose', Versions: {1: 'version-1', 2: 'version-2'}});
  await expect(card(page, '1').getByRole('button', {name: 'Awarded', exact: true})).toBeVisible();
  await expect(card(page, '1').getByRole('button', {name: 'Back to Draft'})).toBeVisible();
});

test('Lost needs a reason, and a retry after a lost answer keeps its request ID', async ({page}) => {
  const {sent, state} = await setup(page, [item(1, {ItemStage: 'Proposed'})]);
  await card(page, '1').getByRole('button', {name: 'Lost', exact: true}).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', {name: 'Lost', exact: true})).toBeDisabled();
  await dialog.getByLabel('Stage reason').fill('Price too high');
  state.fail = true;
  await dialog.getByRole('button', {name: 'Lost', exact: true}).click();
  await expect(dialog.getByRole('button', {name: 'Close and refresh'})).toBeVisible();
  state.fail = false;
  await dialog.getByRole('button', {name: 'Try again'}).click();
  await expect(dialog).toHaveCount(0);
  expect(sent[1].body).toEqual(sent[0].body);
});

test('the Opportunity closes only when every item is finished', async ({page}, info) => {
  const {sent, state} = await setup(page, [item(1, {ItemStage: 'Awarded'}), item(2, {ItemStage: 'Proposed'})]);
  const close = page.getByRole('button', {name: 'Close Opportunity', exact: true});
  await expect(close).toBeDisabled();
  await expect(page.getByText('1 of 2 items finished')).toBeVisible();
  await page.screenshot({path: info.outputPath('stages.png')});
  state.rows = [item(1, {ItemStage: 'Awarded'}), item(2, {ItemStage: 'Lost'})];
  await page
    .getByRole('button', {name: /^Refresh/})
    .first()
    .click();
  await page.getByRole('button', {name: /open Stage Summary$/}).click();
  await close.click();
  await page.getByRole('dialog').getByRole('button', {name: 'Close Opportunity'}).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({path: '/api/opportunity/5/close', body: {RowVersion: 'AAAAAAAAAAU='}});
});

test('display access has no stage buttons', async ({page}) => {
  await setup(page, [item(1)], 'display');
  await expect(card(page, '1')).toBeVisible();
  await expect(page.getByRole('button', {name: 'Mark as Proposed'})).toHaveCount(0);
  await expect(page.getByRole('button', {name: 'Close Opportunity', exact: true})).toHaveCount(0);
});

test('an item is put on hold with a reason, then resumed or abandoned', async ({page}) => {
  const {sent, state} = await setup(page, [item(1, {ItemStage: 'Proposed'})]);
  await card(page, '1').getByRole('button', {name: 'Put on hold'}).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', {name: 'Put on hold'})).toBeDisabled();
  await dialog.getByLabel('Stage reason').fill('Customer budget review');
  state.rows = [
    item(1, {ItemStage: 'On hold', StageSummaryJSON: JSON.stringify({ItemReason: 'Customer budget review'})})
  ];
  await dialog.getByRole('button', {name: 'Put on hold'}).click();
  await expect(dialog).toHaveCount(0);
  expect(sent[0]).toMatchObject({path: '/api/opportunity/items/1/stage', body: {Action: 'Hold'}});
  await expect(card(page, '1')).toContainText('On hold - Customer budget review');
  await expect(card(page, '1').getByRole('button', {name: 'Awarded', exact: true})).toHaveCount(0);
  await card(page, '1').getByRole('button', {name: 'Resume'}).click();
  await expect(dialog.getByRole('button', {name: 'Resume'})).toBeEnabled();
  await dialog.getByRole('button', {name: 'Go back'}).click();
  await card(page, '1').getByRole('button', {name: 'Abandon'}).click();
  await expect(dialog.getByRole('button', {name: 'Abandon'})).toBeDisabled();
  await dialog.getByLabel('Stage reason').fill('No reply for 6 months');
  await dialog.getByRole('button', {name: 'Abandon'}).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1].body).toMatchObject({Action: 'Abandon', Reason: 'No reply for 6 months'});
});

test('the whole Opportunity is put on hold and resumed', async ({page}, info) => {
  const {sent, state} = await setup(page, [item(1, {ItemStage: 'Proposed'}), item(2)]);
  await page.getByRole('button', {name: 'Put Opportunity on hold'}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Stage reason').fill('Tender moved to Q3');
  const held = {HeaderStage: 'On hold', ItemStage: 'On hold'};
  state.rows = [item(1, held), item(2, held)];
  await dialog.getByRole('button', {name: 'Put Opportunity on hold'}).click();
  await expect(dialog).toHaveCount(0);
  expect(sent[0]).toMatchObject({
    path: '/api/opportunity/5/stage',
    body: {Action: 'Hold', Reason: 'Tender moved to Q3', RowVersion: 'AAAAAAAAAAU='}
  });
  await expect(page.getByText('Opportunity on hold')).toBeVisible();
  await expect(page.getByRole('button', {name: 'Close Opportunity', exact: true})).toHaveCount(0);
  await expect(card(page, '1').getByRole('button', {name: 'Resume'})).toHaveCount(0);
  await expect(card(page, '1').getByRole('button', {name: 'Abandon'})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Abandon Opportunity'})).toBeVisible();
  await page.screenshot({path: info.outputPath('on-hold.png')});
  await page.getByRole('button', {name: 'Resume Opportunity'}).click();
  await dialog.getByRole('button', {name: 'Resume Opportunity'}).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1].body).toMatchObject({Action: 'Resume', Reason: null});
});
