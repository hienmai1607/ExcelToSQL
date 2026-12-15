import {test, expect, type Page} from '@playwright/test';

// Packaging Configs (PKC-…): accepted packaging per Single/Mix product, listed and opened read-only.
const config = {
  ID: 20,
  ConfigNumber: 'PKC-0000000020',
  RequestItemID: 2022347,
  RequestID: 33760,
  OpportunityItemID: 4230648,
  ProductID: 645,
  ProductCode: 'PRD-0000000645',
  ProductName: 'QA MASTER MIX 20 units 2800g',
  ConfigType: 'Mix',
  ChildCount: 3,
  SnapshotOrigin: 'Acceptance',
  SnapshotCapturedAt: '2026-12-02T03:00:00',
  AcceptedAt: '2026-12-02T03:00:00',
  AcceptedByName: 'hien.sales',
  LayerCount: 1,
  LayerStart: 4,
  PalletSize: '800 × 1200 mm',
  ContainerType: null,
  NetWeightGrams: 2800,
  Status: 'Active',
  DuplicateOf: null,
  UsageCount: 2,
  LastUsedAt: '2026-12-02T03:00:00',
  ProductConfigCount: 2,
  RequestNumber: 'PCR-33760'
};
const single = {
  ...config,
  ID: 19,
  ConfigNumber: 'PKC-0000000019',
  ConfigType: 'Single',
  ChildCount: 0,
  ProductCode: 'PRD-0000000157',
  ProductName: 'Cashew 500g',
  LayerStart: 1,
  LayerCount: 3,
  Status: 'Duplicate',
  DuplicateOf: 'PKC-0000000012'
};
const item = (id: number, parent: number | null, code: string) => ({
  ItemID: id,
  RequestID: 33760,
  OpportunityItemID: parent ? id + 10 : 4230648,
  ParentItemID: parent,
  ProductCode: code,
  ProductName: code + ' name',
  ItemDescription: code + ' description',
  ItemStage: 'Approved',
  RequestedLayerCount: 1,
  ResponseLayerCount: 1,
  WeightGrams: 2800,
  IsMixParent: parent === null,
  MixChildNumber: parent ? id - 2022347 : null,
  ItemRowVersion: 'AAAAAAAAAAE=',
  PackagingConfigNumber: null
});

async function mock(page: Page) {
  const lists: URL[] = [];
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (path.endsWith('/session'))
      return route.fulfill({json: {username: 'Admin', user_id: 1, scopes: ['Admin'], is_admin: true}});
    if (path.endsWith('/preferences')) return route.fulfill({json: {settings: {}, version: 0}});
    if (path === '/api/packaging-configs') {
      lists.push(url);
      const type = url.searchParams.get('config_type'),
        product = url.searchParams.get('product_id');
      const rows = [config, single].filter(
        r => (!type || r.ConfigType === type) && (!product || String(r.ProductID) === product)
      );
      return route.fulfill({json: {rows, total: rows.length, page: 1, page_size: 25}});
    }
    if (path === '/api/packaging-configs/PKC-0000000020')
      return route.fulfill({
        json: {
          config,
          usages: [
            {
              ID: 2,
              AcceptedAt: '2026-12-02T03:00:00',
              AcceptedByName: 'hien.sales',
              IsOrigin: false,
              Layers: [{Layer: 'Primary', UnitPrice: 2.1, CurrencyCode: 'USD'}],
              Pallet: {UnitPrice: 16, CurrencyCode: 'USD'}
            },
            {
              ID: 1,
              AcceptedAt: '2026-11-20T03:00:00',
              AcceptedByName: 'hien.sales',
              IsOrigin: true,
              Layers: [{Layer: 'Primary', UnitPrice: 2, CurrencyCode: 'USD'}],
              Pallet: null
            }
          ],
          items: [
            item(2022347, null, 'PRD-0000000645'),
            item(2022348, 4230648, 'PRD-0000000642'),
            item(2022349, 4230648, 'PRD-0000000643'),
            item(2022350, 4230648, 'PRD-0000000644')
          ]
        }
      });
    return route.fulfill({json: {rows: [], total: 0, page: 1}});
  });
  return lists;
}
const pathOf = (page: Page) => new URL(page.url()).pathname;

test('the list shows each accepted Single or Mix product and filters by type', async ({page}, info) => {
  const lists = await mock(page);
  await page.goto('./packaging-configs');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  const table = page.getByRole('table', {name: 'Packaging Configs'});
  await expect(table.getByRole('row')).toHaveCount(3);
  const mix = table.getByRole('row').filter({hasText: 'PKC-0000000020'});
  await expect(mix).toContainText('Mix · 3 children');
  await expect(mix).toContainText('IV Quaternary');
  await expect(mix).toContainText('2,800');
  await expect(table.getByRole('columnheader', {name: 'Opportunity'})).toHaveCount(0);
  await expect(mix.getByText('Active', {exact: true})).toBeVisible();
  await expect(mix).toContainText('2×');
  const other = table.getByRole('row').filter({hasText: 'PKC-0000000019'});
  await expect(other).toContainText('I–III Primary → Tertiary');
  await expect(other.getByText('Duplicate', {exact: true})).toBeVisible();
  await expect(other).toContainText('of PKC-0000000012');
  await page.screenshot({path: info.outputPath('packaging-configs.png')});
  await page.getByLabel('Config type', {exact: true}).selectOption('Single');
  await expect(table.getByRole('row')).toHaveCount(2);
  expect(lists.at(-1)?.searchParams.get('config_type')).toBe('Single');
  await page.getByLabel('Search Packaging Configs', {exact: true}).fill('PRD-0000000157');
  await page.getByRole('button', {name: 'Search', exact: true}).click();
  await expect.poll(() => lists.at(-1)?.searchParams.get('search')).toBe('PRD-0000000157');
});

test('a config opens read-only at its own address with the accepted family', async ({page}, info) => {
  await mock(page);
  await page.goto('./packaging-configs');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.getByRole('button', {name: 'Open Packaging Config PKC-0000000020', exact: true}).click();
  await expect.poll(() => pathOf(page)).toBe('/workbench/packaging-configs/PKC-0000000020');
  const dialog = page.getByRole('dialog', {name: 'Packaging Config view'});
  await expect(dialog.getByRole('heading', {name: 'PKC-0000000020', level: 2})).toBeVisible();
  const summary = dialog.getByRole('region', {name: 'Packaging Config summary'});
  await expect(summary).toContainText('Mix · 3 children');
  await expect(summary).toContainText('Quaternary (1)');
  await expect(summary).toContainText('2×');
  // Each acceptance that used this config keeps its own prices.
  await summary.getByText('Use history (2)').click();
  const history = summary.getByRole('table', {name: 'Packaging Config use history'});
  await expect(history.getByRole('row')).toHaveCount(3);
  await expect(history).toContainText('Primary 2.1 USD');
  await expect(history).toContainText('16 USD');
  // Only the configuration: no request header, requirements, workflow stage or request links.
  await expect(dialog.getByText('Response due:')).toHaveCount(0);
  await expect(dialog.getByText('Packaging requirements', {exact: true})).toHaveCount(0);
  await expect(dialog.getByText('Packaging configuration', {exact: true})).toHaveCount(4);
  await expect(dialog.getByText('Approved', {exact: true})).toHaveCount(0);
  await expect(dialog.getByText(/OPP-/)).toHaveCount(0);
  // Only the source request number remains, as a link that opens the request read-only.
  await expect(summary.getByRole('button', {name: 'Open source request PCR-33760', exact: true})).toHaveText(
    'Source request PCR-33760'
  );
  await expect(dialog.getByText(/Requested layers|Annual units/)).toHaveCount(0);
  await expect(dialog.getByRole('region', {name: 'Request item 2022347'})).toBeVisible();
  await expect(dialog.getByRole('region', {name: 'Request item 2022350'})).toBeVisible();
  // The config does not link to itself, and nothing in it can be saved.
  await expect(dialog.getByRole('button', {name: /Open Packaging Config/})).toHaveCount(0);
  await expect(dialog.getByRole('button', {name: 'Review & save'})).toHaveCount(0);
  await page.screenshot({path: info.outputPath('packaging-config-view.png')});
  await dialog.getByRole('button', {name: 'Close request editor', exact: true}).click();
  await expect.poll(() => pathOf(page)).toBe('/workbench/packaging-configs');
});

test('other configs for the same product filter the list', async ({page}) => {
  const lists = await mock(page);
  await page.goto('./packaging-configs/PKC-0000000020');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Packaging Config view'});
  await dialog.getByRole('button', {name: '1 other config for this product', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => lists.at(-1)?.searchParams.get('product_id')).toBe('645');
  await expect(page.getByText('Showing configs for product')).toContainText('PRD-0000000645');
  await page.getByRole('button', {name: 'Show all products', exact: true}).click();
  await expect.poll(() => lists.at(-1)?.searchParams.get('product_id')).toBeNull();
});

test('Ctrl K opens a config by its PKC number', async ({page}) => {
  await mock(page);
  await page.goto('./packaging-configs');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await expect(page.getByRole('table', {name: 'Packaging Configs'}).getByRole('row')).toHaveCount(3);
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', {name: 'Go to page or record'});
  await palette.getByRole('combobox').fill('pkc 20');
  await expect(palette.getByRole('option').first()).toHaveText(/Open PKC-0000000020/);
  await page.keyboard.press('Enter');
  await expect.poll(() => pathOf(page)).toBe('/workbench/packaging-configs/PKC-0000000020');
  await expect(page.getByRole('dialog', {name: 'Packaging Config view'})).toBeVisible();
});
