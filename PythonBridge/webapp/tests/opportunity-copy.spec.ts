import {test, expect, type Page} from '@playwright/test';
const customers = [
  {ID: 1, CustomerName: 'Northstar', CustomerCurrencyCode: 'AUD', MarketID: 5},
  {ID: 2, CustomerName: 'Northstar Foods', CustomerCurrencyCode: 'USD', MarketID: 6}
];
const products = [
  {ID: 2, ProductCode: 'PRD-2', ProductName: 'Almonds', CustomerID: 1, WeightGrams: 150},
  {ID: 3, ProductCode: 'PRD-3', ProductName: 'Cashews', CustomerID: 1, WeightGrams: 450},
  {ID: 20, ProductCode: 'PRD-MIX', ProductName: 'Mix nuts', CustomerID: 1, WeightGrams: 750, IsMix: true}
];
const mix_children = [
  {ParentProductID: 20, MixVersionID: 7, ProductID: 2, ProductCode: 'PRD-2', ProductName: 'Almonds', UnitQuantity: 2},
  {ParentProductID: 20, MixVersionID: 7, ProductID: 3, ProductCode: 'PRD-3', ProductName: 'Cashews', UnitQuantity: 1}
];
const head = {
  OpportunityID: 50,
  OpportunityNumber: 'OPP-SRC',
  OpportunityDesc: 'Last season',
  CustomerID: 1,
  CustomerName: 'Northstar',
  HeaderStage: 'Draft'
};
// Source Opportunity: Almonds (duplicate of the new form's Product), Cashews, and a Mix with children.
const source = [
  {
    ...head,
    ItemID: 501,
    ProductID: 2,
    ProductCode: 'PRD-2',
    ProductName: 'Almonds',
    ItemDescription: 'Almonds',
    AnnualUnit: '100',
    ItemStage: 'Draft'
  },
  {
    ...head,
    ItemID: 502,
    ProductID: 3,
    ProductCode: 'PRD-3',
    ProductName: 'Cashews',
    ItemDescription: 'Cashews 450g',
    AnnualUnit: '500.00',
    EstPctAwarded: '40',
    ShelfPrice: '9.5',
    ItemStage: 'Draft',
    ContainerRequest: '40HC',
    PalletSize: '1200 x 1000 mm',
    ShipmentCostInfo: JSON.stringify({FreightUSDPerContainer: '1800.00', DutyPct: '4.5', PaymentTerm: 'Net 30'})
  },
  {
    ...head,
    ItemID: 503,
    ProductID: 20,
    ProductCode: 'PRD-MIX',
    ProductName: 'Mix nuts',
    ItemDescription: 'Mix gift',
    AnnualUnit: '300',
    ItemStage: 'Draft',
    MixVersionID: 6,
    ContainerRequest: '20DC',
    ShipmentCostInfo: JSON.stringify({FreightUSDPerContainer: '900.00'})
  },
  {
    ...head,
    ItemID: 504,
    ParentItemID: 503,
    ProductID: 3,
    ProductCode: 'PRD-3',
    ProductName: 'Cashews',
    ItemStage: 'Draft',
    MixUnitQuantity: '1',
    OwnShipmentCostInfo: JSON.stringify({PackingUSDPerLb: '0.35'})
  },
  // Another Customer whose name shares the prefix must never be offered.
  {
    ...head,
    OpportunityID: 60,
    OpportunityNumber: 'OPP-OTHER',
    CustomerID: 2,
    CustomerName: 'Northstar Foods',
    ItemID: 601,
    ProductID: 3,
    ProductCode: 'PRD-3',
    AnnualUnit: '1',
    ItemStage: 'Draft'
  }
];
async function setup(page: Page) {
  const writes: any[] = [],
    grids: string[] = [];
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (path.endsWith('/session'))
      return route.fulfill({json: {username: 'Sales', user_id: 10, scopes: ['Opportunity'], is_admin: false}});
    if (path.endsWith('/preferences')) return route.fulfill({json: {settings: {}, version: 0}});
    if (path === '/api/opportunity/grid') {
      grids.push(url.search);
      return route.fulfill({json: {rows: url.searchParams.get('customer_name') ? source : [], total: 0, page: 1}});
    }
    if (path === '/api/opportunity/lookups')
      return route.fulfill({
        json: {
          customers,
          products,
          ports: [],
          pallets: [{ID: 1, PalletSize: '1200 x 1000 mm'}],
          packagingTypes: [],
          mix_children
        }
      });
    if (path === '/api/opportunity/batch') {
      const payload = route.request().postDataJSON();
      writes.push(payload);
      return route.fulfill({
        json: {
          header_results: [{RowNum: 1, Status: 'OK', OpportunityNumber: 'OPP-NEW'}],
          item_results: payload.item_rows.map((row: any) => ({RowNum: row.RowNum, Status: 'OK'}))
        }
      });
    }
    return route.fulfill({json: {rows: [], total: 0}});
  });
  await page.goto('./');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.getByRole('button', {name: 'New Opportunity', exact: true}).click();
  const form = page.getByRole('dialog', {name: 'New Opportunity', exact: true});
  await form.getByLabel('Customer *', {exact: true}).selectOption('1');
  await form.getByLabel('Description *', {exact: true}).fill('Copy test');
  await form.getByLabel('Exchange rate VND per USD *', {exact: true}).fill('25000');
  await form.getByLabel('Exchange rate Customer Currency per USD *', {exact: true}).fill('1.5');
  await form.getByLabel('Bid open', {exact: true}).fill('10/01/2026');
  await form.getByLabel('Bid close', {exact: true}).fill('10/10/2026');
  const item = form.getByRole('region', {name: 'Item 1', exact: true});
  await item.getByLabel('Product *').selectOption('2');
  await item.getByLabel('Annual units *').fill('1000');
  await item.getByText('Shipment, Logistics, Co-Man & Others info', {exact: true}).click();
  await item.getByLabel('Container Type', {exact: true}).selectOption('20DC');
  return {form, item, writes, grids};
}
test('header copy adds same-Customer Opportunity items, skips existing Products and keeps Mix children', async ({
  page
}, info) => {
  const {form, writes, grids} = await setup(page);
  await form.getByRole('button', {name: 'Copy items from another Opportunity', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Copy items from Opportunity', exact: true});
  const sources = dialog.getByRole('radiogroup', {name: 'Copy items from Opportunity'});
  await expect(sources.getByRole('radio')).toHaveCount(1);
  expect(new URLSearchParams(grids.at(-1)).get('customer_name')).toBe('Northstar');
  await sources.getByRole('radio', {name: 'OPP-SRC · Last season', exact: true}).click();
  // An item whose Product is already here is listed but cannot be ticked; the others start ticked.
  const items = dialog.getByRole('group', {name: 'Items to copy'});
  await expect(items.getByRole('checkbox', {name: 'Copy item 1 PRD-2', exact: true})).toBeDisabled();
  await expect(items).toContainText('Already in this Opportunity');
  await expect(items).toContainText('Mix product (children from its current mix)');
  await page.screenshot({path: info.outputPath('opportunity-items-copy-dialog.png')});
  await dialog.getByRole('button', {name: 'Add 2 items', exact: true}).click();
  await expect(form.getByRole('status').filter({hasText: 'Copied 2 items from OPP-SRC'})).toBeVisible();
  const cashews = form.getByRole('region', {name: 'Item 2', exact: true});
  await expect(cashews.getByLabel('Product *')).toHaveValue('3');
  await expect(cashews.getByLabel('Annual units *')).toHaveValue('500');
  await expect(cashews.getByLabel('Estimated award %')).toHaveValue('40');
  await expect(form.getByRole('region', {name: 'Item 3', exact: true}).getByLabel('Product *')).toHaveValue('20');
  await expect(form.getByRole('region', {name: 'Item 3.1', exact: true})).toBeAttached();
  await expect(form.getByRole('region', {name: 'Item 3.2', exact: true})).toBeAttached();
  await page.screenshot({path: info.outputPath('opportunity-header-copy.png')});
  await form.getByRole('button', {name: 'Review & save'}).click();
  await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
  await expect.poll(() => writes.length).toBe(1);
  const rows = writes[0].item_rows;
  const copied = rows.find(
    (r: any) => String(r.ProductID) === '3' && !r.ParentRowNum && r.ShipmentCostInfo?.FreightUSDPerContainer
  );
  expect(copied).toMatchObject({
    ContainerRequest: '40HC',
    PalletSize: '1200 x 1000 mm',
    ShipmentCostInfo: {FreightUSDPerContainer: '1800.00', DutyPct: '4.5', PaymentTerm: 'Net 30'}
  });
  // New Mix parents carry their children nested; each child keeps its own Others info from the matching source child.
  const mix = rows.find((r: any) => String(r.ProductID) === '20');
  expect(mix.MixChildren.map((c: any) => [c.ProductID, c.ShipmentCostInfo?.PackingUSDPerLb ?? null])).toEqual([
    [2, null],
    [3, '0.35']
  ]);
});
test('line copy fills another item but keeps its own Product', async ({page}) => {
  const {form, item} = await setup(page);
  await item.getByLabel('Estimated award %').fill('35');
  await form.getByRole('button', {name: 'Add item', exact: true}).click();
  const second = form.getByRole('region', {name: 'Item 2', exact: true});
  await second.getByLabel('Product *').selectOption('3');
  await second.getByRole('button', {name: 'Copy information into item 2', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Copy item information', exact: true});
  await dialog.getByLabel('Copy information from item', {exact: true}).selectOption({index: 1});
  // Every part is ticked by default; the item keeps its own Product.
  await dialog.getByRole('button', {name: 'Copy 3 parts', exact: true}).click();
  await expect(second.getByLabel('Product *')).toHaveValue('3');
  await expect(second.getByRole('status')).toContainText('copied from Item 1');
  // Copied units show with a thousand separator when the box is not being edited.
  await expect(second.getByLabel('Annual units *')).toHaveValue('1,000');
  await expect(second.getByLabel('Estimated award %')).toHaveValue('35');
});

test('copy chooses the parts to copy and can be undone', async ({page}, info) => {
  const {form, item} = await setup(page);
  await item.getByLabel('Estimated award %').fill('35');
  await form.getByRole('button', {name: 'Add item', exact: true}).click();
  const second = form.getByRole('region', {name: 'Item 2', exact: true});
  await second.getByLabel('Product *').selectOption('3');
  await second.getByLabel('Estimated award %').fill('10');
  await second.getByRole('button', {name: 'Copy information into item 2', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Copy item information', exact: true});
  await dialog.getByLabel('Copy information from item', {exact: true}).selectOption({index: 1});
  // The chosen item is summarised, and each part says what it contains.
  await expect(dialog.locator('.item-copy-source')).toContainText('% award');
  await expect(dialog.getByRole('group', {name: 'What to copy'})).toContainText('Annual units, estimated award %');
  await dialog.getByRole('checkbox', {name: 'Copy Packaging requirements', exact: true}).uncheck();
  await dialog.getByRole('checkbox', {name: 'Copy Shipment, Logistics & Others', exact: true}).uncheck();
  await page.screenshot({path: info.outputPath('copy-into-item.png')});
  await dialog.getByRole('button', {name: 'Copy Product info', exact: true}).click();
  await expect(second.getByLabel('Estimated award %')).toHaveValue('35');
  await expect(second.getByRole('status')).toContainText('Product info copied from Item 1.');
  await second.getByRole('button', {name: 'Undo copy', exact: true}).click();
  await expect(second.getByLabel('Estimated award %')).toHaveValue('10');
  await expect(second.getByRole('button', {name: 'Undo copy', exact: true})).toHaveCount(0);
});

test('items copied from another Opportunity can be undone', async ({page}) => {
  const {form} = await setup(page);
  await form.getByRole('button', {name: 'Copy items from another Opportunity', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Copy items from Opportunity', exact: true});
  await dialog.getByRole('radio', {name: 'OPP-SRC · Last season', exact: true}).click();
  // Untick the Mix product: only Cashews is added.
  await dialog.getByRole('checkbox', {name: 'Copy item 3 PRD-MIX', exact: true}).uncheck();
  await dialog.getByRole('button', {name: 'Add 1 item', exact: true}).click();
  await expect(form.getByRole('region', {name: 'Item 2', exact: true})).toBeAttached();
  await expect(form.getByRole('region', {name: 'Item 3', exact: true})).toHaveCount(0);
  await form.getByRole('button', {name: 'Undo copy', exact: true}).click();
  await expect(form.getByRole('region', {name: 'Item 2', exact: true})).toHaveCount(0);
  await expect(form.getByRole('region', {name: 'Item 1', exact: true})).toBeAttached();
});

test('Undo copy asks before discarding edits made after the copy', async ({page}) => {
  const {form, item} = await setup(page);
  await item.getByLabel('Estimated award %').fill('35');
  await form.getByRole('button', {name: 'Add item', exact: true}).click();
  const second = form.getByRole('region', {name: 'Item 2', exact: true});
  await second.getByLabel('Product *').selectOption('3');
  await second.getByLabel('Estimated award %').fill('10');
  await second.getByRole('button', {name: 'Copy information into item 2', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Copy item information', exact: true});
  await dialog.getByLabel('Copy information from item', {exact: true}).selectOption({index: 1});
  await dialog.getByRole('button', {name: 'Copy 3 parts', exact: true}).click();
  await expect(second.getByLabel('Estimated award %')).toHaveValue('35');
  await second.getByLabel('Shelf price', {exact: true}).fill('7');
  const prompts: string[] = [];
  page.once('dialog', d => {
    prompts.push(d.message());
    void d.dismiss();
  });
  await second.getByRole('button', {name: 'Undo copy', exact: true}).click();
  expect(prompts[0]).toContain('also discards the changes you made after copying');
  // Declined: the copy and the later edit stay.
  await expect(second.getByLabel('Estimated award %')).toHaveValue('35');
  await expect(second.getByLabel('Shelf price', {exact: true})).toHaveValue('7');
  page.once('dialog', d => void d.accept());
  await second.getByRole('button', {name: 'Undo copy', exact: true}).click();
  await expect(second.getByLabel('Estimated award %')).toHaveValue('10');
});
