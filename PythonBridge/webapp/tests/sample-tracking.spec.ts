import {expect, test, type Page} from '@playwright/test';

// Sample Tracking (docs/sample-tracking.md): parcels of approved recipe and Sample Ready packaging samples.
const rv = 'AAAAAAAAAAE=';
const saved = {
  ID: 7,
  SampleNumber: 'SMP-0000000007',
  RowVersion: rv,
  CustomerID: 1,
  CustomerName: 'Acme',
  MarketRegion: 'Vietnam',
  Destination: 'Acme QA, Hanoi',
  DispatchDate: null as string | null,
  Courier: null as string | null,
  AWBNo: null as string | null,
  CreatedByName: 'npd.member',
  CreatedAt: '2026-12-14T02:00:00',
  RecipeCount: 1,
  PackagingCount: 0
};
const savedItem = {
  ID: 70,
  SampleType: 'Recipe',
  OpportunityItemID: 11,
  OpportunityNumber: 'OPP-1',
  ProductCode: 'PRD-1',
  ProductName: 'Honey cashews',
  RequestedByName: 'hien.sales',
  PICUserID: 2,
  PIC: 'npd.member',
  RecipeSheetID: 21,
  RecipeCode: '10009.01',
  NPDDescription: 'Honey',
  Requirement: 'Two flavours',
  UnitQty: 3,
  WeightPerUnitG: '200.000'
};
const available = {
  recipes: [
    {
      RecipeSheetID: 21,
      RecipeCode: '10009.01',
      NPDDescription: 'Honey',
      OpportunityItemID: 11,
      OpportunityNumber: 'OPP-1',
      ProductCode: 'PRD-1',
      ProductName: 'Honey cashews',
      WeightGrams: '200.000',
      RequestedByName: 'hien.sales',
      PICUserID: 2,
      PIC: 'npd.member',
      SampleRequired: true,
      LastSample: 'SMP-0000000007'
    }
  ],
  configs: [
    {
      PackagingConfigID: 20,
      ConfigNumber: 'PKC-0000000020',
      OpportunityItemID: 12,
      OpportunityNumber: 'OPP-2',
      ProductCode: 'PRD-2',
      ProductName: 'Mix 500g',
      RequestedByName: 'hien.sales',
      PICUserID: null,
      PIC: null,
      SampleRequired: true,
      LastSample: null
    }
  ],
  waiting: [
    {
      OpportunityItemID: 13,
      OpportunityNumber: 'OPP-3',
      ProductCode: 'PRD-3',
      ProductName: 'Salted',
      SampleType: 'Packaging',
      Reason: 'Packaging has not confirmed Sample ready in the Packaging Request'
    }
  ]
};
async function setup(page: Page, permission: 'edit' | 'display' = 'edit', fail: number[] = []) {
  const writes: {path: string; body: any}[] = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'POST' && path.startsWith('/api/sample-tracking')) {
      const body = route.request().postDataJSON();
      writes.push({path, body});
      const status = fail.shift();
      if (status) return route.fulfill({status, json: {detail: 'Server error.'}});
      return route.fulfill({json: {row: {...saved, DispatchDate: body.DispatchDate}, items: [savedItem]}});
    }
    let result: unknown = {rows: [], total: 0, page: 1};
    if (path.endsWith('/session'))
      result = {
        username: 'npd.member',
        user_id: 2,
        is_admin: false,
        scopes: ['NPD'],
        permissions: {'sample-tracking': permission, 'recipe-sheets': 'edit', 'packaging-configs': 'none'}
      };
    else if (path.endsWith('/preferences')) result = {settings: {}, version: 0};
    else if (path === '/api/sample-tracking') result = {rows: [saved], total: 1};
    else if (path === '/api/sample-tracking/lookups')
      result = {
        customers: [
          {ID: 1, CustomerName: 'Acme', MarketName: 'Vietnam'},
          {ID: 2, CustomerName: 'Beta', MarketName: 'Japan'}
        ],
        members: [
          {ID: 2, UserName: 'npd.member'},
          {ID: 3, UserName: 'packaging.member'}
        ]
      };
    else if (path === '/api/sample-tracking/available') result = available;
    else if (path.startsWith('/api/sample-tracking/'))
      result = {
        row: saved,
        items: [savedItem],
        history: [{Action: 'Create', UserName: 'npd.member', CreatedAt: saved.CreatedAt}]
      };
    return route.fulfill({json: result});
  });
  await page.goto('./');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.getByRole('navigation').getByRole('button', {name: 'Sample Tracking', exact: true}).click();
  return writes;
}

test('Sample Tracking is in NPD / R&D right after Recipe Code, and Sales has no Samples page', async ({page}, info) => {
  await setup(page);
  const nav = page.getByRole('navigation', {name: 'Workspace navigation'});
  const names = await nav
    .getByRole('region', {name: 'NPD / R&D'})
    .locator('.nav-item > button:first-child')
    .allInnerTexts();
  const trimmed = names.map(n => n.trim());
  expect(trimmed.indexOf('Sample Tracking')).toBe(trimmed.indexOf('Recipe Code') + 1);
  await expect(nav.getByRole('button', {name: 'Samples', exact: true})).toHaveCount(0);
  const row = page.getByRole('row', {name: /SMP-0000000007/});
  await expect(row).toContainText('Preparing');
  await expect(row).toContainText('1 recipe');
  await page.screenshot({path: info.outputPath('list.png')});
});

test('a new parcel takes the customer market and adds approved recipes and Sample Ready packaging', async ({
  page
}, info) => {
  const writes = await setup(page);
  await page.getByRole('button', {name: 'New Sample Tracking'}).click();
  const dialog = page.getByRole('dialog', {name: 'New Sample Tracking', exact: true});
  await expect(dialog.getByText('Choose the customer to see what can be sent.')).toHaveCount(2);
  await dialog.getByLabel('Customer', {exact: true}).selectOption({label: 'Acme'});
  await expect(dialog.getByLabel('Market & Region')).toHaveValue('Vietnam');
  await dialog.getByLabel('Destination').fill('Acme QA, Hanoi');
  await expect(dialog.getByText('1 required sample is not ready for this customer')).toBeVisible();

  // Everything that can be sent is listed; only a ticked row is filled in.
  await expect(dialog.getByRole('row', {name: /PRD-1/})).toContainText('SMP-0000000007');
  await expect(dialog.getByRole('row', {name: /PRD-2/})).toBeVisible();
  await expect(dialog.getByLabel('Unit Qty PRD-1')).toHaveCount(0);
  await page.screenshot({path: info.outputPath('available.png')});
  await dialog.getByLabel('Include 10009.01 for PRD-1').check();
  await expect(dialog.getByLabel('Weight/Unit (g) PRD-1')).toHaveValue('200');
  await expect(dialog.getByRole('button', {name: 'Save', exact: true})).toBeDisabled();
  // The empty required number is outlined, and the hint names only that one.
  await expect(dialog.getByLabel('Unit Qty PRD-1')).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByLabel('Weight/Unit (g) PRD-1')).not.toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByText('Enter Unit Qty (whole number) for PRD-1.')).toBeVisible();
  await page.screenshot({path: info.outputPath('required.png')});
  await dialog.getByLabel('Unit Qty PRD-1').fill('3');
  await expect(dialog.getByLabel('Unit Qty PRD-1')).not.toHaveAttribute('aria-invalid', 'true');
  await dialog.getByLabel('Requirement PRD-1').fill('Two flavours');

  // Unticking by mistake does not lose what was typed.
  await dialog.getByLabel('Include 10009.01 for PRD-1').uncheck();
  await dialog.getByLabel('Include PKC-0000000020 for PRD-2').check();
  await dialog.getByLabel('Include 10009.01 for PRD-1').check();
  await expect(dialog.getByLabel('Requirement PRD-1')).toHaveValue('Two flavours');
  await dialog.getByLabel('Mock-up Qty PRD-2').fill('2');
  await dialog.getByLabel('PIC PRD-2').selectOption({label: 'packaging.member'});
  await dialog.getByLabel('Remarks PRD-2').fill('Printed');
  await page.screenshot({path: info.outputPath('record.png')});

  // A Dispatch Date needs the courier.
  await dialog.getByLabel('Dispatch Date', {exact: true}).fill('12/20/2026');
  await expect(dialog.getByText('Enter the Courier Service before the Dispatch Date.')).toBeVisible();
  await expect(dialog.getByLabel('Courier Service')).toHaveAttribute('aria-invalid', 'true');
  await dialog.getByLabel('Courier Service').fill('DHL');
  await dialog.getByRole('button', {name: 'Save', exact: true}).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].path).toBe('/api/sample-tracking');
  expect(writes[0].body).toMatchObject({
    CustomerID: 1,
    MarketRegion: 'Vietnam',
    Courier: 'DHL',
    Items: [
      {
        ID: null,
        SampleType: 'Recipe',
        OpportunityItemID: 11,
        RecipeSheetID: 21,
        PICUserID: 2,
        UnitQty: 3,
        WeightPerUnitG: '200',
        Requirement: 'Two flavours'
      },
      {ID: null, SampleType: 'Packaging', OpportunityItemID: 12, PackagingConfigID: 20, PICUserID: 3, MockupQty: 2}
    ]
  });
  await expect(page).toHaveURL(/sample-tracking\/SMP-0000000007$/);
});

test('a new parcel with an unknown result is retried with the same request', async ({page}) => {
  const writes = await setup(page, 'edit', [500]);
  await page.getByRole('button', {name: 'New Sample Tracking'}).click();
  const dialog = page.getByRole('dialog', {name: 'New Sample Tracking', exact: true});
  await dialog.getByLabel('Customer', {exact: true}).selectOption({label: 'Beta'});
  await dialog.getByRole('button', {name: 'Save', exact: true}).click();
  await expect(dialog.getByLabel('Destination')).toBeDisabled();
  await dialog.getByRole('button', {name: 'Save again'}).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1].body).toEqual(writes[0].body);
});

test('a saved parcel keeps its version and blocks saving after an unknown result', async ({page}) => {
  const writes = await setup(page, 'edit', [500]);
  await page.getByRole('button', {name: 'Open SMP-0000000007'}).click();
  const dialog = page.getByRole('dialog', {name: 'SMP-0000000007', exact: true});
  await expect(dialog.getByText('npd.member').first()).toBeVisible();
  await dialog.getByLabel('AWB No.').fill('123-456');
  await dialog.getByRole('button', {name: 'Save', exact: true}).click();
  await expect(dialog.getByText('The last save result is unknown. Refresh before saving again.')).toBeVisible();
  await expect(dialog.getByRole('button', {name: 'Save', exact: true})).toBeDisabled();
  expect(writes[0].path).toBe('/api/sample-tracking/7');
  expect(writes[0].body).toMatchObject({RowVersion: rv, AWBNo: '123-456', Items: [{ID: 70, UnitQty: 3}]});
  await dialog.getByRole('button', {name: 'Refresh sample'}).click();
  await expect(dialog.getByLabel('AWB No.')).toHaveValue('');
});

test('a saved parcel lists its own samples ticked and the rest to add', async ({page}) => {
  const writes = await setup(page);
  await page.getByRole('button', {name: 'Open SMP-0000000007'}).click();
  const dialog = page.getByRole('dialog', {name: 'SMP-0000000007', exact: true});
  const own = dialog.getByLabel('Include 10009.01 for PRD-1'),
    other = dialog.getByLabel('Include PKC-0000000020 for PRD-2');
  await expect(own).toHaveCount(1);
  await expect(own).toBeChecked();
  await expect(other).not.toBeChecked();
  await own.uncheck();
  await own.check();
  await expect(dialog.getByRole('button', {name: 'Save', exact: true})).toBeDisabled();
  await own.uncheck();
  await other.check();
  await dialog.getByLabel('Mock-up Qty PRD-2').fill('1');
  await dialog.getByRole('button', {name: 'Save', exact: true}).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].body.Items).toHaveLength(1);
  expect(writes[0].body.Items[0]).toMatchObject({ID: null, PackagingConfigID: 20, MockupQty: 1});
});

test('display access shows the parcel without editing', async ({page}) => {
  await setup(page, 'display');
  await expect(page.getByRole('button', {name: 'New Sample Tracking'})).toHaveCount(0);
  await page.getByRole('button', {name: 'Open SMP-0000000007'}).click();
  const dialog = page.getByRole('dialog', {name: 'SMP-0000000007', exact: true});
  await expect(dialog.getByRole('row', {name: /PRD-1/})).toContainText('Two flavours');
  await expect(dialog.getByRole('button', {name: 'Save', exact: true})).toHaveCount(0);
  await expect(dialog.locator('input, textarea, select')).toHaveCount(0);
});
