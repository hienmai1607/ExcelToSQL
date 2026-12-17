import {test, expect, type Page, type Locator} from '@playwright/test';
import {
  incoterms,
  costSections,
  shipmentValues,
  shipmentError,
  shipmentPayload,
  fixedCost
} from '../src/shipment-model';
import {childOtherKeys} from '../src/shipment-ownership';
import {allowedContainerTypes} from '../src/container-loading';
import {costCalculators, costLines, costTotal, sentCostLines, withCostLines} from '../src/cost-lines';
import {warehouseTotal} from '../src/warehouse-cost-model';
const heading = 'Shipment, Logistics, Co-Man & Others info';
const rv = 'AAAAAAAAAAE=';
async function setDuty(page: Page, item: Locator, pct: string) {
  await item.getByRole('button', {name: 'Calculate duty', exact: true}).click();
  const popup = page.getByRole('dialog', {name: 'Duty calculator', exact: true});
  if (!(await popup.getByLabel('Tax type line 1').count()))
    await popup.getByRole('button', {name: 'Add tax line', exact: true}).click();
  await popup.getByLabel('Tax type line 1').fill('Import duty');
  await popup.getByLabel('Percentage line 1').fill(pct);
  await popup.getByRole('button', {name: 'Apply duty', exact: true}).click();
  await expect(popup).toHaveCount(0);
}
/** A cost with a calculator: its box opens the calculator, which starts with one line named after the cost. */
async function setCost(page: Page, item: Locator, label: string, amount: string) {
  await item.getByLabel(label, {exact: true}).click();
  const popup = page.locator('dialog.line-calculator-dialog');
  await popup.locator('input[inputmode=decimal]').first().fill(amount);
  await popup.getByRole('button', {name: 'Apply', exact: true}).click();
  await expect(popup).toHaveCount(0);
}
async function setWarehouse(page: Page, item: Locator, amount: string) {
  await item.getByRole('button', {name: 'Calculate warehouse cost', exact: true}).click();
  const popup = page.getByRole('dialog', {name: 'Warehouse cost calculator', exact: true});
  await popup.getByLabel('Unloading', {exact: true}).fill(amount);
  await popup.getByRole('button', {name: 'Apply warehouse cost', exact: true}).click();
}

test('warehouse preview rounds half up exactly and rejects invalid or overflowing amounts', () => {
  for (const [months, total] of [
    ['0.49', '0.00'],
    ['0.50', '0.01'],
    ['1.50', '0.02']
  ])
    expect(warehouseTotal({StorageCostPerMonth: '0.01', StorageMonths: months})).toBe(total);
  expect(warehouseTotal({})).toBe('0.00');
  expect(warehouseTotal({OthersCost: '-1'})).toBeNull();
  expect(warehouseTotal({OthersCost: '1.234'})).toBeNull();
  expect(warehouseTotal({StorageCostPerMonth: '99999999999999999.99', StorageMonths: '2'})).toBeNull();
});

test('USD warehouse total is calculator-only and has no duplicate USD conversion', async ({page}) => {
  const row = {
    OpportunityID: 1,
    OpportunityNumber: 'OPP-SHIP',
    OpportunityDesc: 'Warehouse',
    CustomerID: 2,
    CustomerName: 'Other',
    CustomerCurrencyCode: 'USD',
    HeaderStage: 'Draft',
    HeaderRowVersion: rv,
    BidOpen: '2026-10-01',
    BidClose: '2026-10-10',
    ExchangeRateVNDPerUSD: 25000,
    ExchangeRateCustomerCurrencyPerUSD: 1,
    ItemID: 10,
    ProductID: 2,
    ProductCode: 'PRD-2',
    ProductName: 'Almonds',
    AnnualUnit: 1000,
    ItemStage: 'Draft',
    ItemRowVersion: rv,
    ContainerRequest: '20DC',
    ShipmentCostInfo: {WHCostCustomerPerPallet: '1500.00'}
  };
  await setup(page, [row]);
  await page.getByRole('button', {name: 'Edit Opportunity OPP-SHIP', exact: true}).click();
  const item = page
    .getByRole('dialog', {name: 'Edit Opportunity', exact: true})
    .getByRole('region', {name: 'Item 1', exact: true});
  await item.getByText(heading, {exact: true}).click();
  await expect(item.getByLabel('WH Cost (USD/pallet)', {exact: true})).toHaveValue('1,500.00');
  await expect(item.getByLabel('WH Cost (USD/pallet)', {exact: true})).not.toBeEditable();
  await expect(item.getByLabel('WH Cost USD per pallet', {exact: true})).toHaveCount(0);
  await setWarehouse(page, item, '2000');
  await expect(item.getByLabel('WH Cost (USD/pallet)', {exact: true})).toHaveValue('2,000.00');
  await expect(item.getByLabel('WH Cost USD per pallet', {exact: true})).toHaveCount(0);
});

test('all Incoterms retain every cost field and Fobbing precedes Freight', async ({page}) => {
  await setup(page);
  const {item} = await create(page);
  for (const term of ['', ...incoterms]) {
    await item.getByLabel('Incoterm', {exact: true}).selectOption(term);
    for (const title of ['Logistics', 'Co-Man', 'Others'])
      await expect(item.getByRole('region', {name: title, exact: true})).toBeVisible();
  }
  const logistics = item.getByRole('region', {name: 'Logistics', exact: true});
  expect(await logistics.locator('.shipment-cost-field .field-label').allTextContents()).toEqual(
    expect.arrayContaining(['Fobbing', 'Freight'])
  );
  const fobbing = await item.getByLabel('Fobbing (USD/cont)', {exact: true}).boundingBox(),
    freight = await item.getByLabel('Freight (USD/cont)', {exact: true}).boundingBox();
  expect(fobbing!.x).toBeLessThan(freight!.x);
  // Duty % is display-only and maintained through its tax-line calculator.
  await expect(item.getByLabel('Duty %', {exact: true})).toHaveAttribute('readonly', '');
  await item.getByRole('button', {name: 'Calculate duty', exact: true}).click();
  const duty = page.getByRole('dialog', {name: 'Duty calculator', exact: true});
  await duty.getByLabel('Tax type line 1').fill('Import duty');
  await duty.getByLabel('Percentage line 1').fill('2.5');
  await duty.getByRole('button', {name: 'Add tax line', exact: true}).click();
  await duty.getByLabel('Tax type line 2').fill('GST');
  await duty.getByLabel('Percentage line 2').fill('0.5');
  await expect(duty.getByRole('status')).toHaveText('Duty: 3.00%');
  await duty.getByLabel('Percentage line 2').fill('99');
  await expect(duty.getByRole('button', {name: 'Apply duty', exact: true})).toBeDisabled();
  await duty.getByLabel('Percentage line 2').fill('0.5');
  await duty.getByRole('button', {name: 'Apply duty', exact: true}).click();
  await expect(duty).toHaveCount(0);
  await item.getByLabel('Incoterm', {exact: true}).selectOption('FCA');
  await expect(item.getByLabel('Duty %', {exact: true})).toHaveValue('3.00');
});

test('warehouse calculator applies exact total, reopens inputs and saves customer-currency breakdown', async ({
  page
}, info) => {
  const writes = await setup(page),
    {form, item} = await create(page);
  await item.getByRole('button', {name: 'Calculate warehouse cost', exact: true}).click();
  const popup = page.getByRole('dialog', {name: 'Warehouse cost calculator', exact: true});
  for (const [label, value] of [
    ['Unloading', '1'],
    ['Palletize', '2'],
    ['Inbound', '3'],
    ['Outbound', '4'],
    ['Storage cost per month', '5'],
    ['Storage month', '1.5'],
    ['Order fee/Admin cost', '6'],
    ['Others cost', '7']
  ])
    await popup.getByLabel(label, {exact: true}).fill(value);
  await expect(popup.getByRole('status')).toContainText('30.50 AUD/pallet');
  const desktop = await popup.boundingBox();
  expect(desktop!.width).toBeLessThanOrEqual(960);
  expect(desktop!.height).toBeLessThan(500);
  const fields = await popup.locator('.warehouse-cost-grid>label').evaluateAll(nodes =>
    nodes.map(node => {
      const b = node.getBoundingClientRect();
      return {x: b.x, y: b.y, width: b.width};
    })
  );
  expect(fields).toHaveLength(8);
  for (const row of [fields.slice(0, 4), fields.slice(4)]) {
    expect(Math.max(...row.map(field => field.y)) - Math.min(...row.map(field => field.y))).toBeLessThan(2);
    expect(new Set(row.map(field => Math.round(field.x))).size).toBe(4);
  }
  await popup.screenshot({path: info.outputPath('warehouse-calculator-desktop.png')});
  for (const width of [1920, 390]) {
    await page.setViewportSize({width, height: 1080});
    const layout = await popup.evaluate(node => ({
      width: node.clientWidth,
      scroll: node.scrollWidth,
      children: [...node.children].map(child => ({
        class: child.className,
        width: child.getBoundingClientRect().width,
        scroll: child.scrollWidth
      }))
    }));
    await popup.screenshot({path: info.outputPath('warehouse-' + width + '.png')});
    expect(layout.scroll, JSON.stringify(layout)).toBeLessThanOrEqual(layout.width + 1);
    await popup.getByRole('button', {name: 'Apply warehouse cost', exact: true}).click({trial: true});
  }
  await popup.screenshot({path: info.outputPath('warehouse-calculator.png')});
  await popup.getByRole('button', {name: 'Apply warehouse cost', exact: true}).click();
  await expect(item.getByLabel('WH Cost (AUD/pallet)', {exact: true})).toHaveValue('30.50');
  await expect(item.getByLabel('WH Cost (AUD/pallet)', {exact: true})).not.toBeEditable();
  await expect(item.getByLabel('WH Cost USD per pallet', {exact: true})).toHaveText('20.33 USD/pallet');
  await item.getByRole('button', {name: 'Calculate warehouse cost', exact: true}).click();
  await expect(popup.getByLabel('Storage month', {exact: true})).toHaveValue('1.5');
  await popup.getByLabel('Others cost', {exact: true}).fill('-1');
  await expect(popup.getByRole('button', {name: 'Apply warehouse cost', exact: true})).toBeDisabled();
  await popup.getByRole('button', {name: 'Cancel', exact: true}).click();
  await page.setViewportSize({width: 1920, height: 1080});
  await form.getByRole('button', {name: 'Review & save', exact: true}).click();
  await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
  expect(writes[0].item_rows[0].ShipmentCostInfo).toMatchObject({
    WHCostCustomerPerPallet: '30.50',
    WHCostUSDPerPallet: null,
    WHCostBreakdown: {
      Unloading: '1',
      Palletize: '2',
      Inbound: '3',
      Outbound: '4',
      StorageCostPerMonth: '5',
      StorageMonths: '1.5',
      OrderFeeAdminCost: '6',
      OthersCost: '7'
    }
  });
  const restored = shipmentValues(writes[0].item_rows[0].ShipmentCostInfo);
  expect(JSON.parse(restored.WHCostBreakdown).StorageMonths).toBe('1.5');
});

test('processing Mix child reopens its own Others Info and saves without protected fields', async ({page}) => {
  const root = {
    OpportunityID: 1,
    OpportunityNumber: 'OPP-SHIP',
    OpportunityDesc: 'Child costs',
    CustomerID: 1,
    CustomerName: 'Northstar',
    CustomerCurrencyCode: 'AUD',
    HeaderStage: 'Draft',
    HeaderRowVersion: rv,
    BidOpen: '2026-10-01',
    BidClose: '2026-10-10',
    ExchangeRateVNDPerUSD: 25000,
    ExchangeRateCustomerCurrencyPerUSD: 1.5,
    ItemID: 10,
    ProductID: 20,
    ProductCode: 'PRD-MIX',
    ProductName: 'Mix',
    AnnualUnit: 1000,
    ItemStage: 'Draft',
    ItemRowVersion: rv,
    HasOpenPackagingRequest: true,
    ContainerRequest: '20DC',
    MixVersionID: 7,
    ShipmentCostInfo: {FreightUSDPerContainer: '12', PackingUSDPerLb: '999'}
  };
  const child = {
    ...root,
    ItemID: 11,
    ParentItemID: 10,
    ProductID: 2,
    ProductCode: 'PRD-2',
    ProductName: 'Almonds',
    AnnualUnit: 2000,
    MixUnitQuantity: 2,
    OwnShipmentCostInfo: {PackingUSDPerLb: '2', InitialDesignCustomer: '300', InterestDays: 30}
  };
  const writes = await setup(page, [root, child]);
  await page.getByRole('button', {name: 'Edit Opportunity OPP-SHIP', exact: true}).click();
  const form = page.getByRole('dialog', {name: 'Edit Opportunity', exact: true});
  await form.getByRole('button', {name: 'Show mix children for Item 1', exact: true}).click();
  const entry = form.getByRole('region', {name: 'Item 1.1', exact: true});
  await entry.getByText('Others Info', {exact: true}).click();
  // Packing is entered in TCB, not Opportunity (docs/tcb-packing-final-box-totals.md); the legacy value is kept.
  await expect(entry.getByLabel('Packing cost (USD/lbs)', {exact: true})).toHaveCount(0);
  await expect(entry.getByLabel('Product', {exact: true})).toBeDisabled();
  await expect(entry.getByLabel('Initial Design currency', {exact: true})).toHaveValue('Customer');
  const design = entry.getByLabel('Initial Design', {exact: true});
  await expect(design).toHaveValue('300.00');
  await setCost(page, entry, 'Initial Design', '400');
  await form.getByRole('button', {name: 'Review & save', exact: true}).click();
  await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
  expect(writes[0].item_rows).toHaveLength(1);
  const saved = writes[0].item_rows[0];
  expect(saved).toMatchObject({
    Command: 'U',
    ID: 11,
    ShipmentCostInfo: {PackingUSDPerLb: '2', InitialDesignCustomer: '400.00', InterestDays: 30}
  });
  for (const key of ['ProductID', 'AnnualUnit', 'ContainerRequest', 'ConfigurationRequest', 'WebPackagingRequirements'])
    expect(saved).not.toHaveProperty(key);
  expect(saved.ShipmentCostInfo).not.toHaveProperty('FreightUSDPerContainer');
});
test('Container Type is required and Pallet size remains optional for floor load', async ({page}) => {
  const writes = await setup(page),
    {form, item} = await create(page);
  await item.getByLabel('Container Type', {exact: true}).selectOption('');
  await item.getByLabel('Pallet size', {exact: true}).selectOption('');
  await item.getByLabel('Loading request', {exact: true}).selectOption('Floor load');
  await expect(item.getByLabel('Pallet size', {exact: true})).toBeVisible();
  await expect(item.getByLabel('Pallet size', {exact: true})).not.toHaveAttribute('required', '');
  await form.getByRole('button', {name: 'Review & save'}).click();
  await expect(page.getByRole('alert')).not.toContainText('Pallet size is required.');
  await expect(page.getByRole('alert')).toContainText('Container Type is required.');
  expect(writes).toHaveLength(0);
  await item.getByLabel('Container Type', {exact: true}).selectOption('20RC');
  await item.getByLabel('Pallet size', {exact: true}).selectOption('1200 x 1000 mm');
  await form.getByRole('button', {name: 'Review & save'}).click();
  await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
  expect(writes[0].item_rows[0]).toMatchObject({
    ContainerRequest: '20RC',
    ConfigurationRequest: 'Floor load',
    PalletSize: '1200 x 1000 mm',
    ShipmentCostInfo: {ContainerSizeFT: '20FT'}
  });
});
const customers = [
  {ID: 1, CustomerName: 'Northstar', CustomerCurrencyCode: 'AUD', MarketID: 5},
  {ID: 2, CustomerName: 'Other', CustomerCurrencyCode: 'USD', MarketID: 6}
];
const ports = [
  {ID: 11, CustomerID: 1, MarketID: 5, PortCode: 'SEA', PortName: 'Seattle'},
  {ID: 12, CustomerID: 1, MarketID: 6, PortCode: 'WRONG', PortName: 'Wrong market'},
  {ID: 13, CustomerID: 2, MarketID: 5, PortCode: 'OTHER', PortName: 'Other customer'}
];
const products = [
  {ID: 2, ProductCode: 'PRD-2', ProductName: 'Almonds', CustomerID: 1, WeightGrams: 150, ShelfLifeDays: 365},
  {ID: 3, ProductCode: 'PRD-3', ProductName: 'Cashews', CustomerID: 1, WeightGrams: 450},
  {ID: 20, ProductCode: 'PRD-MIX', ProductName: 'Mix nuts', CustomerID: 1, WeightGrams: 750, IsMix: true}
];
async function setup(page: Page, items: any[] = [], admin = false) {
  const writes: any[] = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session'))
      return route.fulfill({
        json: {username: 'Sales', user_id: 10, scopes: [admin ? 'Admin' : 'Opportunity'], is_admin: admin}
      });
    if (path.endsWith('/preferences')) return route.fulfill({json: {settings: {}, version: 0}});
    if (path === '/api/opportunity/grid')
      return route.fulfill({json: {rows: items, total: items.length ? 1 : 0, page: 1}});
    if (path === '/api/opportunity/lookups')
      return route.fulfill({
        json: {
          customers,
          products,
          ports,
          pallets: [{ID: 1, PalletSize: '1200 x 1000 mm'}],
          packagingTypes: [],
          mix_children: [
            {
              ParentProductID: 20,
              MixVersionID: 7,
              ProductID: 2,
              ProductCode: 'PRD-2',
              ProductName: 'Almonds',
              UnitQuantity: 2
            },
            {
              ParentProductID: 20,
              MixVersionID: 7,
              ProductID: 3,
              ProductCode: 'PRD-3',
              ProductName: 'Cashews',
              UnitQuantity: 1
            }
          ]
        }
      });
    if (path === '/api/opportunity/batch') {
      const payload = route.request().postDataJSON();
      writes.push(payload);
      return route.fulfill({
        json: {
          header_results: [{RowNum: 1, Status: 'OK', OpportunityNumber: 'OPP-SHIP'}],
          item_results: payload.item_rows.map((row: any) => ({RowNum: row.RowNum, Status: 'OK'}))
        }
      });
    }
    return route.fulfill({json: {rows: [], total: 0}});
  });
  await page.goto('./');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  return writes;
}
async function create(page: Page, product = '2') {
  await page.getByRole('button', {name: 'New Opportunity', exact: true}).click();
  const form = page.getByRole('dialog', {name: 'New Opportunity', exact: true});
  await form.getByLabel('Customer *', {exact: true}).selectOption('1');
  await form.getByLabel('Description *', {exact: true}).fill('Shipment test');
  await form.getByLabel('Exchange rate VND per USD *', {exact: true}).fill('25000');
  await form.getByLabel('Exchange rate Customer Currency per USD *', {exact: true}).fill('1.5');
  await form.getByLabel('Bid open', {exact: true}).fill('10/01/2026');
  await form.getByLabel('Bid close', {exact: true}).fill('10/10/2026');
  const item = form.getByRole('region', {name: 'Item 1', exact: true});
  await item.getByLabel('Product *').selectOption(product);
  await item.getByLabel('Annual units *').fill('1000');
  await item.getByText(heading, {exact: true}).click();
  await item.getByLabel('Container Type', {exact: true}).selectOption('20DC');
  await item.getByText('Packaging requirements', {exact: true}).click();
  await item.getByLabel('Pallet size', {exact: true}).selectOption('1200 x 1000 mm');
  return {form, item};
}
test('shipment costs use explicit currency bases, grouped under one collapse, filtered and saved with two decimals', async ({
  page
}, info) => {
  const writes = await setup(page),
    {form, item} = await create(page);
  await item.getByLabel('Incoterm', {exact: true}).selectOption('DDP');
  for (const title of ['Shipment', 'Logistics', 'Co-Man', 'Others'])
    await expect(item.getByRole('region', {name: title, exact: true})).toBeVisible();
  await expect(item.getByLabel('Container request', {exact: true})).toHaveCount(0);
  await expect(item.getByLabel('Configuration request', {exact: true})).toHaveCount(0);
  await expect(item.getByLabel('Container', {exact: true})).toHaveCount(0);
  await expect(item.getByLabel('Container Type', {exact: true}).locator('option')).toHaveText([
    'Choose container type',
    '20DC',
    '40DC',
    '40HC',
    '20RC',
    '40RHC'
  ]);
  await expect(item.getByLabel('Loading request', {exact: true}).locator('option')).toHaveText([
    'Choose loading request',
    'Pallet load',
    'Floor load',
    'Both'
  ]);
  await expect(item.getByLabel('Incoterm', {exact: true}).locator('option')).toHaveText([
    'Choose incoterm',
    ...incoterms
  ]);
  await expect(item.getByLabel('Port of Entry', {exact: true}).locator('option')).toHaveText([
    'Choose port of entry',
    'Seattle'
  ]);
  await item.getByLabel('Container Type', {exact: true}).selectOption('40RHC');
  await item.getByLabel('Loading request', {exact: true}).selectOption('Floor load');
  await item.getByLabel('Incoterm', {exact: true}).selectOption('DDP');
  await item.getByLabel('Port of Entry', {exact: true}).selectOption('11');
  await expect(item.getByLabel('Container', {exact: true})).toHaveCount(0);
  for (const field of costSections
    .flatMap(s => s.fields)
    .filter(f => f.key !== 'MarginUSDPerLb' && f.key !== 'PackingUSDPerLb')) {
    const input = item.getByLabel(
      field.key === 'ImportClearanceCustomerPerContainer'
        ? 'Import clearance (AUD/cont)'
        : field.key === 'PortToWHCustomerPerContainer'
          ? 'Port - WH (AUD/cont)'
          : field.key === 'WHCostCustomerPerPallet'
            ? 'WH Cost (AUD/pallet)'
            : field.key === 'InitialDesignUSD'
              ? 'Initial Design'
              : field.label,
      {exact: true}
    );
    if (field.key === 'WHCostCustomerPerPallet') await setWarehouse(page, item, '12.5');
    else if (field.key === 'DutyPct') await setDuty(page, item, '12.5');
    else if (costCalculators[field.key]) await setCost(page, item, (await input.getAttribute('aria-label'))!, '12.5');
    else await input.fill(field.kind === 'days' ? '3' : field.kind === 'text' ? 'Net 30' : '12.5');
    await input.blur();
    await expect(input).toHaveValue(field.kind === 'days' ? '3' : field.kind === 'text' ? 'Net 30' : '12.50');
    await expect(input.locator('..').locator('.info-tip')).toHaveCount(0);
  }
  await page.screenshot({path: info.outputPath('shipment-costs.png')});
  await form.getByRole('button', {name: 'Review & save'}).click();
  await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
  const row = writes[0].item_rows[0];
  expect(row).toMatchObject({
    ContainerRequest: '40RHC',
    ConfigurationRequest: 'Floor load',
    ShipmentCostInfo: {Incoterm: 'DDP', PortOfEntryID: 11, ContainerSizeFT: '40FT', InterestDays: 3}
  });
  for (const field of costSections
    .flatMap(s => s.fields)
    .filter(f => f.key !== 'MarginUSDPerLb' && f.key !== 'PackingUSDPerLb'))
    expect(row.ShipmentCostInfo[field.key]).toBe(
      field.kind === 'days' ? 3 : field.kind === 'text' ? 'Net 30' : '12.50'
    );
});
test('Mix parent owns shared costs and each child saves independent Others Info', async ({page}, info) => {
  const writes = await setup(page),
    {form, item} = await create(page, '20');
  await item.getByLabel('Container Type', {exact: true}).selectOption('20DC');
  await item.getByLabel('Loading request', {exact: true}).selectOption('Both');
  await expect(item.getByLabel('Container Type', {exact: true})).toHaveValue('20DC');
  await setCost(page, item, 'Freight (USD/cont)', '800');
  for (const number of ['1.1', '1.2']) {
    const child = form.getByRole('region', {name: 'Item ' + number, exact: true});
    await expect(child.getByText(heading, {exact: true})).toHaveCount(0);
    await child.getByText('Others Info', {exact: true}).click();
    await expect(child.getByLabel('Container Type', {exact: true})).toHaveCount(0);
    await expect(child.getByLabel('Fobbing (USD/cont)', {exact: true})).toHaveCount(0);
    await expect(child.getByLabel('Payment term', {exact: true})).toHaveCount(0);
    // Packing is entered in TCB, not Opportunity (docs/tcb-packing-final-box-totals.md); the legacy value is kept.
    await expect(child.getByLabel('Packing cost (USD/lbs)', {exact: true})).toHaveCount(0);
    const basis = child.getByLabel('Margin basis', {exact: true});
    await basis.selectOption('USDPerLb');
    const amount = child.getByLabel('Margin (USD/lbs)', {exact: true});
    await amount.fill('0.5');
    await amount.blur();
    const [a, b] = await Promise.all([basis.boundingBox(), amount.boundingBox()]);
    expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
    expect(a!.width).toBeGreaterThan(110);
    expect(b!.x).toBeGreaterThanOrEqual(a!.x + a!.width);
  }
  for (const label of [
    'Packing cost (USD/lbs)',
    'Initial Design',
    'Other fixed costs (USD)',
    'Interest %',
    'Interest days',
    'Margin basis'
  ])
    await expect(item.getByLabel(label, {exact: true})).toHaveCount(0);
  await expect(item.getByRole('button', {name: 'Calculate Fobbing', exact: true})).toBeEnabled();
  await expect(item.getByLabel('Payment term', {exact: true})).toBeEditable();
  await form.screenshot({path: info.outputPath('mix-child-others.png')});
  await form.getByRole('button', {name: 'Review & save'}).click();
  await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
  expect(writes[0].item_rows).toHaveLength(1);
  expect(writes[0].item_rows[0].ShipmentCostInfo.FreightUSDPerContainer).toBe('800.00');
  for (const [i, child] of writes[0].item_rows[0].MixChildren.entries()) {
    expect(child.ShipmentCostInfo).toMatchObject({MarginMode: 'USDPerLb', MarginUSDPerLb: '0.50'});
    expect(child.ShipmentCostInfo.PackingUSDPerLb ?? null).toBeNull();
    for (const key of ['ContainerRequest', 'ConfigurationRequest']) expect(child).not.toHaveProperty(key);
    expect(child.ShipmentCostInfo).not.toHaveProperty('FreightUSDPerContainer');
  }
});

test('destination costs use customer currency and Initial Design defaults to USD with a currency selector', async ({
  page
}, info) => {
  const writes = await setup(page),
    {form, item} = await create(page);
  await setCost(page, item, 'Port - WH (AUD/cont)', '150');
  await expect(item.getByLabel('Port - WH USD per cont', {exact: true})).toHaveText('100 USD/cont');
  await setWarehouse(page, item, '30');
  await expect(item.getByLabel('WH Cost USD per pallet', {exact: true})).toHaveText('20 USD/pallet');
  await expect(item.getByLabel('Initial Design currency', {exact: true})).toHaveValue('USD');
  await item.getByLabel('Initial Design currency', {exact: true}).selectOption('Customer');
  await setCost(page, item, 'Initial Design', '300');
  await expect(item.getByLabel('Initial Design USD', {exact: true})).toHaveText('200 USD');
  const design = item.getByLabel('Initial Design', {exact: true}),
    selector = item.getByLabel('Initial Design currency', {exact: true});
  const [amountBox, currencyBox] = await Promise.all([design.boundingBox(), selector.boundingBox()]);
  expect(currencyBox!.x).toBeGreaterThanOrEqual(amountBox!.x + amountBox!.width);
  expect(Math.abs(currencyBox!.y - amountBox!.y)).toBeLessThan(2);
  for (const width of [1920, 390]) {
    await page.setViewportSize({width, height: 1080});
    await item.locator('.shipment-sections').screenshot({path: info.outputPath('w' + width + '.png')});
    expect(await item.locator('.shipment-sections').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  }
  await page.setViewportSize({width: 1920, height: 1080});
  await item.locator('.shipment-sections').screenshot({path: info.outputPath('customer-currency-shipment.png')});
  await form.getByRole('button', {name: 'Review & save'}).click();
  await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
  expect(writes[0].item_rows[0].ShipmentCostInfo).toMatchObject({
    PortToWHCustomerPerContainer: '150.00',
    WHCostCustomerPerPallet: '30.00',
    InitialDesignCustomer: '300.00',
    InitialDesignUSD: null,
    PortToWHUSDPerContainer: null,
    WHCostUSDPerPallet: null
  });
});

test('customer design basis reopens and switching back saves only USD; legacy destination amounts stay USD', async ({
  page
}) => {
  const row = {
    OpportunityID: 1,
    OpportunityNumber: 'OPP-SHIP',
    OpportunityDesc: 'Currency test',
    CustomerID: 1,
    CustomerName: 'Northstar',
    CustomerCurrencyCode: 'AUD',
    HeaderStage: 'Draft',
    HeaderRowVersion: rv,
    BidOpen: '2026-10-01',
    BidClose: '2026-10-10',
    ExchangeRateVNDPerUSD: 25000,
    ExchangeRateCustomerCurrencyPerUSD: 1.5,
    ItemID: 10,
    ProductID: 2,
    ProductCode: 'PRD-2',
    ProductName: 'Almonds',
    AnnualUnit: 1000,
    ItemStage: 'Draft',
    ItemRowVersion: rv,
    ContainerRequest: '20DC',
    ConfigurationRequest: 'Pallet load',
    ShipmentCostInfo: {InitialDesignCustomer: '300.00', PortToWHUSDPerContainer: '150.00', WHCostUSDPerPallet: '30.00'}
  };
  const writes = await setup(page, [row]);
  await page.getByRole('button', {name: 'Edit Opportunity OPP-SHIP', exact: true}).click();
  const form = page.getByRole('dialog', {name: 'Edit Opportunity', exact: true}),
    item = form.getByRole('region', {name: 'Item 1', exact: true});
  await item.getByText(heading, {exact: true}).click();
  await expect(item.getByLabel('Initial Design currency', {exact: true})).toHaveValue('Customer');
  await expect(item.getByLabel('Initial Design', {exact: true})).toHaveValue('300.00');
  await expect(item.getByLabel('Port - WH (AUD/cont)', {exact: true})).toHaveValue('');
  await expect(item.getByLabel('Port - WH USD per cont', {exact: true})).toHaveText('Saved: 150.00 USD/cont');
  await item.getByLabel('Initial Design currency', {exact: true}).selectOption('USD');
  await setCost(page, item, 'Initial Design', '200');
  await form.getByRole('button', {name: 'Review & save'}).click();
  await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
  expect(writes[0].item_rows[0].ShipmentCostInfo).toMatchObject({
    InitialDesignUSD: '200.00',
    InitialDesignCustomer: null,
    PortToWHUSDPerContainer: '150.00',
    WHCostUSDPerPallet: '30.00',
    PortToWHCustomerPerContainer: null,
    WHCostCustomerPerPallet: null
  });
});
test('container families and sizes include existing 40RHC only; cost validation preserves exact values', () => {
  expect(allowedContainerTypes('Dry', '20FT')).toEqual(['20DC']);
  expect(allowedContainerTypes('Dry', '40FT')).toEqual(['40DC', '40HC']);
  expect(allowedContainerTypes('Reefer', '20FT')).toEqual(['20RC']);
  expect(allowedContainerTypes('Reefer', '40FT')).toEqual(['40RHC']);
  expect(allowedContainerTypes('Both')).toHaveLength(5);
  const values = shipmentValues({FreightUSDPerContainer: '12345678901234567.89', InterestMonths: 2});
  expect(shipmentPayload(values)?.FreightUSDPerContainer).toBe('12345678901234567.89');
  expect(shipmentError(values, undefined, customers[0], ports)).toBe('');
  for (const [key, value] of [
    ['DutyPct', '100.01'],
    ['DutyPct', '1.23456'],
    ['InterestDays', '1.5'],
    ['FreightUSDPerContainer', '1.234'],
    ['PortOfEntryID', '12']
  ])
    expect(shipmentError({...values, [key]: value}, undefined, customers[0], ports)).not.toBe('');
  expect(fixedCost('0012.5')).toBe('12.50');
});

test('Margin is one inline control group and shipment heading matches packaging weight', async ({page}) => {
  await setup(page);
  const {item} = await create(page);
  const packagingWeight = await item
    .getByText('Packaging requirements', {exact: true})
    .evaluate(el => getComputedStyle(el).fontWeight);
  const shipmentWeight = await item.getByText(heading, {exact: true}).evaluate(el => getComputedStyle(el).fontWeight);
  expect(shipmentWeight).toBe(packagingWeight);
  const group = item.getByRole('group', {name: 'Margin', exact: true});
  await expect(group.getByLabel('Margin basis', {exact: true})).toBeVisible();
  for (const [mode, label] of [
    ['Percent', 'Margin %'],
    ['USDPerLb', 'Margin (USD/lbs)']
  ] as const) {
    await group.getByLabel('Margin basis', {exact: true}).selectOption(mode);
    await expect(group.getByLabel(label, {exact: true})).toBeEditable();
    await group.getByLabel(label, {exact: true}).fill('7.5');
    await group.getByLabel(label, {exact: true}).blur();
    await expect(group.getByLabel(label, {exact: true})).toHaveValue('7.50');
  }
  await page.setViewportSize({width: 390, height: 844});
  expect(await group.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
});

test('Margin value is immediately right of basis, followed by Payment term', async ({page}) => {
  await setup(page);
  const {item} = await create(page);
  const basis = item.getByLabel('Margin basis', {exact: true}),
    days = item.getByLabel('Payment term', {exact: true});
  for (const [mode, label] of [
    ['Percent', 'Margin %'],
    ['USDPerLb', 'Margin (USD/lbs)']
  ] as const) {
    await basis.selectOption(mode);
    const amount = item.getByLabel(label, {exact: true});
    const boxes = await Promise.all([basis, amount, days].map(field => field.boundingBox()));
    // Basis and value share a row; Payment term follows in reading order (same row to the right,
    // or the next grid row now that Packing is entered in TCB rather than here).
    expect(Math.abs(boxes[0]!.y - boxes[1]!.y)).toBeLessThan(2);
    expect(boxes[1]!.x).toBeGreaterThanOrEqual(boxes[0]!.x + boxes[0]!.width);
    const sameRow = Math.abs(boxes[2]!.y - boxes[1]!.y) < 2;
    if (sameRow) expect(boxes[2]!.x).toBeGreaterThanOrEqual(boxes[1]!.x + boxes[1]!.width);
    else expect(boxes[2]!.y).toBeGreaterThan(boxes[1]!.y + boxes[1]!.height - 1);
    await amount.fill('5');
    await expect(item.getByRole('button', {name: 'Clear ' + label, exact: true})).toHaveCount(0);
    await amount.fill('');
    await expect(amount).toHaveValue('');
  }
  await page.setViewportSize({width: 390, height: 844});
  expect(await item.locator('.shipment-sections').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
});

test('revised cost controls, conditional sections, conversions and five-column alignment', async ({page}, info) => {
  const writes = await setup(page),
    {form, item} = await create(page);
  await expect(item.getByRole('region', {name: 'Co-Man', exact: true})).toBeVisible();
  await expect(item.getByLabel('Floor load cost (USD/MT)', {exact: true})).toHaveCount(0);
  await item.getByLabel('Loading request', {exact: true}).selectOption('Both');
  await item.getByLabel('Floor load cost (USD/MT)', {exact: true}).fill('100');
  const layer = item.getByRole('row', {name: 'Primary packaging requirements', exact: true});
  // A layer's choices share its table row.
  const layerBoxes = await layer
    .locator('td select')
    .evaluateAll(nodes => nodes.slice(0, 3).map(n => n.getBoundingClientRect()));
  expect(Math.max(...layerBoxes.map(n => n.y)) - Math.min(...layerBoxes.map(n => n.y))).toBeLessThan(2);
  await expect(layer.locator('.packaging-layer-symbol')).toHaveText('I');
  const shipment = item.getByRole('region', {name: 'Shipment', exact: true});
  const boxes = await shipment
    .locator('.shipment-entry-grid>label,.shipment-entry-grid>.shipment-cost-field')
    .evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect()));
  expect(boxes).toHaveLength(5);
  expect(Math.max(...boxes.map(n => n.y)) - Math.min(...boxes.map(n => n.y))).toBeLessThan(2);
  const title = await shipment.getByRole('heading', {name: 'Shipment', exact: true}).boundingBox(),
    first = boxes[0];
  expect(title!.x + title!.width).toBeLessThanOrEqual(first.x);
  await setCost(page, item, 'Import clearance (AUD/cont)', '150');
  await expect(item.getByLabel('Import clearance USD per cont', {exact: true})).toHaveText('100 USD/cont');
  await item.getByLabel('Interest days', {exact: true}).fill('30');
  await item.getByLabel('Margin basis', {exact: true}).selectOption('USDPerLb');
  await expect(item.getByLabel('Margin %', {exact: true})).toHaveCount(0);
  await item.getByLabel('Margin (USD/lbs)', {exact: true}).fill('0.5');
  await item.getByLabel('Payment term', {exact: true}).fill('Net 60 after B/L');
  await item.getByLabel('No of Primary Unit', {exact: true}).fill('12');
  await expect(item.getByRole('button', {name: 'Clear No of Primary Unit', exact: true})).toHaveCount(0);
  await item.getByLabel('No of Primary Unit', {exact: true}).fill('');
  await expect(item.getByLabel('No of Primary Unit', {exact: true})).toHaveValue('');
  await item.getByLabel('Incoterm', {exact: true}).selectOption('DDP');
  await expect(item.getByRole('region', {name: 'Co-Man', exact: true})).toBeVisible();
  await setCost(page, item, 'Payment Term %', '2');
  await expect(item.locator('.shipment-sections').getByRole('button', {name: /^Clear /})).toHaveCount(0);
  await page.screenshot({path: info.outputPath('revised-cost-layout.png')});
  await page.setViewportSize({width: 600, height: 900});
  expect(await item.locator('.shipment-sections').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await page.setViewportSize({width: 1920, height: 1080});
  await form.getByRole('button', {name: 'Review & save'}).click();
  await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
  expect(writes[0].item_rows[0].ShipmentCostInfo).toMatchObject({
    FloorLoadUSDPerMT: '100.00',
    InterestDays: 30,
    InterestMonths: null,
    MarginMode: 'USDPerLb',
    MarginUSDPerLb: '0.50',
    MarginPct: null,
    PaymentTerm: 'Net 60 after B/L',
    PaymentTermDays: null,
    PaymentTermPct: '2.00',
    ImportClearanceCustomerPerContainer: '150.00',
    ImportClearanceCustomerPerPallet: null,
    ImportClearanceUSDPerContainer: null
  });
});

for (const admin of [true, false])
  test('Port master ' + (admin ? 'admin maintenance' : 'read-only close and escape'), async ({page}) => {
    await setup(page, [], admin);
    const saved: any[] = [];
    const row = {
      ID: 11,
      RowVersion: rv,
      CustomerID: 1,
      MarketID: 5,
      PortCode: 'SEA',
      PortName: 'Seattle',
      Status: 'Active',
      CustomerName: 'Northstar',
      MarketCode: 'US',
      MarketName: 'United States'
    };
    await page.route('**/api/ports**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/lookups'))
        return route.fulfill({
          json: {
            customers: customers.map(c => ({...c, Status: 'Active'})),
            markets: [
              {ID: 5, MarketCode: 'US', MarketName: 'United States'},
              {ID: 6, MarketCode: 'AU', MarketName: 'Australia'}
            ]
          }
        });
      if (route.request().method() === 'POST') {
        saved.push(route.request().postDataJSON());
        return route.fulfill({json: {rows: [{ID: 11, RowVersion: rv}]}});
      }
      return route.fulfill({json: {rows: [row], total: 1}});
    });
    await page.getByRole('button', {name: 'Ports of Entry', exact: true}).click();
    await expect(page.getByRole('heading', {name: 'Ports of Entry', exact: true})).toBeVisible();
    if (admin) {
      await page.getByRole('button', {name: 'New port', exact: true}).click();
      const editor = page.getByRole('dialog', {name: 'New Port of Entry', exact: true});
      await editor.getByLabel('Customer', {exact: true}).selectOption('1');
      await expect(editor.getByLabel('Market', {exact: true})).toHaveValue('5');
      await expect(editor.getByLabel('Port code', {exact: true})).toHaveCount(0);
      await editor.getByLabel('Port name', {exact: true}).fill('Los Angeles');
      await editor.getByRole('button', {name: 'Review & save', exact: true}).click();
      await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
      expect(saved[0]).not.toHaveProperty('PortCode');
      expect(saved[0]).toMatchObject({CustomerID: 1, MarketID: 5, PortName: 'Los Angeles', Status: 'Active'});
    } else await expect(page.getByRole('button', {name: 'New port', exact: true})).toHaveCount(0);
    await page.getByRole('button', {name: 'View Port 11', exact: true}).click();
    const editor = page.getByRole('dialog', {name: admin ? 'Edit Port of Entry' : 'View Port of Entry', exact: true});
    if (!admin) {
      await expect(editor.getByLabel('Port name', {exact: true})).toBeDisabled();
      await expect(editor.getByRole('button', {name: 'Review & save', exact: true})).toHaveCount(0);
    }
    await editor.getByRole('button', {name: 'Close Port of Entry', exact: true}).click();
    await expect(editor).toHaveCount(0);
    await page.getByRole('button', {name: 'View Port 11', exact: true}).click();
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
  });
test('saved costs reopen and unavailable historical port is preserved', async ({page}) => {
  const row = {
    OpportunityID: 1,
    OpportunityNumber: 'OPP-SHIP',
    OpportunityDesc: 'Saved shipment',
    CustomerID: 1,
    CustomerName: 'Northstar',
    CustomerCurrencyCode: 'AUD',
    HeaderStage: 'Draft',
    HeaderRowVersion: rv,
    BidOpen: '2026-10-01',
    BidClose: '2026-10-10',
    ExchangeRateVNDPerUSD: 25000,
    ExchangeRateCustomerCurrencyPerUSD: 1.5,
    ItemID: 10,
    ProductID: 2,
    ProductCode: 'PRD-2',
    ProductName: 'Almonds',
    AnnualUnit: 1000,
    ItemStage: 'Draft',
    ItemRowVersion: rv,
    PalletSize: '1200 x 1000 mm',
    ContainerRequest: '40HC',
    ConfigurationRequest: 'Floor load',
    ShipmentCostInfo: JSON.stringify({
      PortOfEntryID: 99,
      ContainerSizeFT: '40FT',
      Incoterm: 'DDP',
      FreightUSDPerContainer: '1234.50',
      DutyPct: '5.00',
      ImportClearanceCustomerPerPallet: '200.00'
    })
  };
  const writes = await setup(page, [row]);
  await page.getByRole('button', {name: 'Edit Opportunity OPP-SHIP', exact: true}).click();
  const form = page.getByRole('dialog', {name: 'Edit Opportunity', exact: true}),
    item = form.getByRole('region', {name: 'Item 1', exact: true});
  await item.getByText(heading, {exact: true}).click();
  await expect(item.getByLabel('Freight (USD/cont)', {exact: true})).toHaveValue('1,234.50');
  await expect(item.getByLabel('Port of Entry', {exact: true})).toHaveValue('99');
  await expect(item.getByText(/^Legacy:/)).toHaveCount(0);
  // The saved Duty % opens as line 1; replace it with one tax line.
  await setDuty(page, item, '6');
  await form.getByRole('button', {name: 'Review & save'}).click();
  await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
  expect(writes[0].item_rows[0].ShipmentCostInfo).toMatchObject({
    PortOfEntryID: 99,
    FreightUSDPerContainer: '1234.50',
    DutyPct: '6.00',
    DutyBreakdown: [{TaxType: 'Import duty', Pct: '6'}],
    ImportClearanceCustomerPerPallet: '200.00'
  });
});

for (const mix of [false, true])
  test(
    'processing ' +
      (mix ? 'Mix parent' : 'regular item') +
      ' keeps only shipment requirements locked and saves all other shipment fields',
    async ({page}) => {
      const root = {
        OpportunityID: 1,
        OpportunityNumber: 'OPP-SHIP',
        OpportunityDesc: 'Processing shipment',
        CustomerID: 1,
        CustomerName: 'Northstar',
        CustomerCurrencyCode: 'AUD',
        HeaderStage: 'Draft',
        HeaderRowVersion: rv,
        BidOpen: '2026-10-01',
        BidClose: '2026-10-10',
        ExchangeRateVNDPerUSD: 25000,
        ExchangeRateCustomerCurrencyPerUSD: 1.5,
        ItemID: 10,
        ProductID: mix ? 20 : 2,
        ProductCode: mix ? 'PRD-MIX' : 'PRD-2',
        ProductName: mix ? 'Mix nuts' : 'Almonds',
        AnnualUnit: 1000,
        ItemStage: 'Draft',
        ItemRowVersion: rv,
        HasOpenPackagingRequest: true,
        ContainerRequest: 'Dry',
        ConfigurationRequest: 'Both',
        ShipmentCostInfo: JSON.stringify({ContainerSizeFT: '20FT', FreightUSDPerContainer: '800.00'}),
        ...(mix ? {MixVersionID: 7} : {})
      };
      const child = {
        ...root,
        ItemID: 11,
        ParentItemID: 10,
        ProductID: 2,
        ProductCode: 'PRD-2',
        ProductName: 'Almonds',
        AnnualUnit: 2000,
        MixUnitQuantity: 2
      };
      const writes = await setup(page, mix ? [root, child] : [root]);
      await page.getByRole('button', {name: 'Edit Opportunity OPP-SHIP', exact: true}).click();
      const form = page.getByRole('dialog', {name: 'Edit Opportunity', exact: true}),
        item = form.getByRole('region', {name: 'Item 1', exact: true});
      await item.getByText(heading, {exact: true}).click();
      await expect(item.getByLabel('Product *', {exact: true})).toBeDisabled();
      await expect(item.getByLabel('Annual units *', {exact: true})).toBeDisabled();
      for (const name of ['Container Type', 'Loading request'])
        await expect(item.getByLabel(name, {exact: true})).toBeDisabled();
      await expect(item.getByLabel('Container Type', {exact: true})).toHaveValue('20DC');
      await expect(item.getByLabel('Loading request', {exact: true})).toHaveValue('Both');
      await item.getByLabel('Incoterm', {exact: true}).selectOption('DDP');
      await item.getByLabel('Port of Entry', {exact: true}).selectOption('11');
      await expect(item.getByLabel('Container', {exact: true})).toHaveCount(0);
      for (const field of costSections
        .flatMap(section => section.fields)
        .filter(
          f => f.key !== 'MarginUSDPerLb' && f.key !== 'PackingUSDPerLb' && (!mix || !childOtherKeys.has(f.key))
        )) {
        if (field.key === 'WHCostCustomerPerPallet') {
          await expect(item.getByLabel('WH Cost (AUD/pallet)', {exact: true})).not.toBeEditable();
          await setWarehouse(page, item, '12.5');
          continue;
        }
        if (field.key === 'DutyPct') {
          await expect(item.getByLabel('Duty %', {exact: true})).not.toBeEditable();
          await setDuty(page, item, '12.5');
          continue;
        }
        if (costCalculators[field.key]) {
          const label =
            field.key === 'InitialDesignUSD' ? 'Initial Design' : field.label.replace('customer currency', 'AUD');
          await setCost(page, item, label, '12.5');
          continue;
        }
        await expect(
          item.getByLabel(
            field.key === 'ImportClearanceCustomerPerContainer'
              ? 'Import clearance (AUD/cont)'
              : field.key === 'PortToWHCustomerPerContainer'
                ? 'Port - WH (AUD/cont)'
                : field.key === 'WHCostCustomerPerPallet'
                  ? 'WH Cost (AUD/pallet)'
                  : field.key === 'InitialDesignUSD'
                    ? 'Initial Design'
                    : field.label,
            {exact: true}
          )
        ).toBeEditable();
        await item
          .getByLabel(
            field.key === 'ImportClearanceCustomerPerContainer'
              ? 'Import clearance (AUD/cont)'
              : field.key === 'PortToWHCustomerPerContainer'
                ? 'Port - WH (AUD/cont)'
                : field.key === 'WHCostCustomerPerPallet'
                  ? 'WH Cost (AUD/pallet)'
                  : field.key === 'InitialDesignUSD'
                    ? 'Initial Design'
                    : field.label,
            {exact: true}
          )
          .fill(field.kind === 'days' ? '3' : field.kind === 'text' ? 'Net 30' : '12.5');
        await item
          .getByLabel(
            field.key === 'ImportClearanceCustomerPerContainer'
              ? 'Import clearance (AUD/cont)'
              : field.key === 'PortToWHCustomerPerContainer'
                ? 'Port - WH (AUD/cont)'
                : field.key === 'WHCostCustomerPerPallet'
                  ? 'WH Cost (AUD/pallet)'
                  : field.key === 'InitialDesignUSD'
                    ? 'Initial Design'
                    : field.label,
            {exact: true}
          )
          .blur();
      }
      if (mix) {
        await form.getByRole('button', {name: 'Show mix children for Item 1', exact: true}).click();
        const entry = form.getByRole('region', {name: 'Item 1.1', exact: true});
        await expect(entry.getByText(heading, {exact: true})).toHaveCount(0);
        await entry.getByText('Others Info', {exact: true}).click();
        await expect(entry.getByLabel('Packing cost (USD/lbs)', {exact: true})).toHaveCount(0);
        await expect(entry.getByRole('button', {name: 'Calculate Initial Design', exact: true})).toBeEnabled();
      }
      await expect(form.getByRole('button', {name: 'Review & save'})).toBeEnabled();
      await form.getByRole('button', {name: 'Review & save'}).click();
      await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
      expect(writes[0].item_rows).toHaveLength(1);
      const saved = writes[0].item_rows[0];
      expect(Object.keys(saved).sort()).toEqual(
        ['RowNum', 'Command', 'ID', 'RowVersion', 'OpportunityNumber', 'ShipmentCostInfo'].sort()
      );
      expect(saved.ShipmentCostInfo).toMatchObject({
        Incoterm: 'DDP',
        PortOfEntryID: 11,
        ContainerSizeFT: '20FT',
        FreightUSDPerContainer: '12.50',
        ...(mix ? {} : {InterestDays: 3})
      });
    }
  );
test('legacy Duty % opens as one editable Duty line and sums exactly', async () => {
  const {dutyLines, dutyTotal} = await import('../src/duty-model');
  expect(dutyLines('', '4.5')).toEqual([{TaxType: 'Duty', Pct: '4.5'}]);
  expect(dutyLines('', '')).toEqual([]);
  expect(
    dutyTotal([
      {TaxType: 'A', Pct: '0.1'},
      {TaxType: 'B', Pct: '0.2'}
    ])
  ).toBe('0.30');
  expect(
    dutyTotal([
      {TaxType: 'A', Pct: '1.2345'},
      {TaxType: 'B', Pct: '0.0001'}
    ])
  ).toBe('1.2346');
  expect(dutyTotal([{TaxType: 'A', Pct: '1.23456'}])).toBeNull();
  expect(
    dutyTotal([
      {TaxType: 'A', Pct: '60'},
      {TaxType: 'B', Pct: '40.01'}
    ])
  ).toBeNull();
  expect(dutyTotal([{TaxType: ' ', Pct: '1'}])).toBeNull();
});

test('cost lines add up exactly and keep only the costs that are sent', () => {
  expect(costLines('', 'FreightUSDPerContainer', '1550')).toEqual([{Name: 'Freight', Amount: '1550'}]);
  const lines = [
    {Name: 'Ocean', Amount: '1500.10'},
    {Name: 'BAF', Amount: '0.2'}
  ];
  expect(costTotal(lines, false)).toBe('1500.30');
  expect(costTotal([...lines, {Name: ' ', Amount: '1'}], false)).toBeNull();
  expect(costTotal([{Name: 'Ocean', Amount: '1.234'}], false)).toBeNull();
  expect(costTotal([{Name: 'Fee', Amount: '100.01'}], true)).toBeNull();
  const raw = withCostLines('', 'FreightUSDPerContainer', lines);
  expect(costLines(raw, 'FreightUSDPerContainer', '')).toEqual(lines);
  expect(withCostLines(raw, 'FreightUSDPerContainer', [])).toBe('');
  expect(sentCostLines(raw, () => false)).toBeNull();
  expect(
    shipmentError({...shipmentValues(), CostBreakdown: raw, FreightUSDPerContainer: '9'}, undefined, undefined, [])
  ).toBe('Freight must match its calculator lines.');
});

test('a cost calculator adds lines, reopens them and saves them with the total', async ({page}, info) => {
  const writes = await setup(page),
    {form, item} = await create(page);
  await item.getByLabel('Container Type', {exact: true}).selectOption('40DC');
  await item.getByLabel('Loading request', {exact: true}).selectOption('Pallet load');
  await item.getByRole('button', {name: 'Calculate Freight', exact: true}).click();
  const popup = page.getByRole('dialog', {name: 'Freight calculator', exact: true});
  await expect(popup.getByLabel('Description line 1')).toHaveValue('Freight');
  await expect(popup.getByLabel('Amount line 1')).toBeFocused();
  await popup.getByLabel('Description line 1').fill('Ocean freight');
  await popup.getByLabel('Amount line 1').fill('1,500');
  await popup.getByLabel('Amount line 1').press('Enter');
  await expect(popup.getByLabel('Description line 2')).toBeFocused();
  await popup.getByLabel('Amount line 2').fill('50.5');
  await expect(popup.getByRole('button', {name: 'Apply', exact: true})).toBeDisabled();
  await popup.getByLabel('Description line 2').fill('BAF');
  await expect(popup.getByRole('status')).toHaveText('Freight: 1,550.50 USD/cont');
  await popup.screenshot({path: info.outputPath('calculator.png')});
  await popup.getByRole('button', {name: 'Apply', exact: true}).click();
  await expect(item.getByLabel('Freight (USD/cont)', {exact: true})).toHaveValue('1,550.50');
  await item.getByRole('button', {name: 'Calculate Freight', exact: true}).click();
  await expect(popup.getByLabel('Description line 2')).toHaveValue('BAF');
  await popup.getByRole('button', {name: 'Cancel', exact: true}).click();
  // USD lines are kept on the form but not sent once Initial Design is in customer currency.
  await setCost(page, item, 'Initial Design', '1270');
  await item.getByLabel('Initial Design currency', {exact: true}).selectOption('Customer');
  await setCost(page, item, 'Initial Design', '300');
  await setCost(page, item, 'Port - WH (AUD/cont)', '2660.06');
  await setCost(page, item, 'Broker Fee %', '1.5');
  // Applying an empty calculator clears the cost.
  await setCost(page, item, 'Broker Fee %', '');
  await expect(item.getByLabel('Broker Fee %', {exact: true})).toHaveValue('');
  await setCost(page, item, 'Co-Man fee %', '2');
  // The columns of all four rows line up.
  const lefts = await item
    .locator('.shipment-sections')
    .evaluate(el => [...el.querySelectorAll('.shipment-entry-grid')].map(g => g.children[1].getBoundingClientRect().x));
  expect(Math.abs(lefts[1] - lefts[2])).toBeLessThan(1);
  await item.locator('.shipment-sections').screenshot({path: info.outputPath('shipment-grid.png')});
  for (const width of [1366, 1100]) {
    await page.setViewportSize({width, height: 900});
    await item.locator('.shipment-sections').screenshot({path: info.outputPath('shipment-grid-' + width + '.png')});
  }
  await form.getByRole('button', {name: 'Review & save'}).click();
  await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
  expect(writes[0].item_rows[0].ShipmentCostInfo).toMatchObject({
    FreightUSDPerContainer: '1550.50',
    InitialDesignCustomer: '300.00',
    InitialDesignUSD: null,
    OthersBreakdown: {InitialDesignCustomer: [{Name: 'Initial Design', Amount: '300'}]}
  });
  const saved = writes[0].item_rows[0].ShipmentCostInfo;
  expect(Object.keys(saved.OthersBreakdown)).toEqual(['InitialDesignCustomer']);
  expect(Object.keys(saved.CostBreakdown).sort()).toEqual([
    'CoManFeePct',
    'FreightUSDPerContainer',
    'PortToWHCustomerPerContainer'
  ]);
  expect(saved.CostBreakdown.FreightUSDPerContainer).toEqual([
    {Name: 'Ocean freight', Amount: '1500'},
    {Name: 'BAF', Amount: '50.5'}
  ]);
});
