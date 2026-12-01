import {test, expect, type Page} from '@playwright/test';
import {costs, changeRecipe, defaultInputs, money, packagingUSD, compareGradePaths, rawPrice} from '../src/tcb-model';
import {withTCBGrades, activeCostInputs} from '../src/tcb-grade-pricing';
import {classifyProcessLeaves, savedProcessTree} from '../src/grade-process';
const version = '0x0000000000000001',
  rv = 'AAAAAAAAAAE=';
test('saved raw quote accepts hex casing and nullable expected price without accepting stale quotes', () => {
  const leaf = {Path: '0/1', RawGradeID: 1, RawMaterialID: 10, Proportion: '1'};
  const quote = {PriceID: 1, PriceVersion: '0x00000000000427AB', RawGradeID: 1, MaterialID: 10, USDPerLb: '3.60000000'};
  const selected = {Path: '0/1', PriceID: 1, PriceVersion: '0x00000000000427ab', ExpectedUSDPerLb: null};
  const inputs = {...defaultInputs(), Prices: [selected]};
  expect(money(rawPrice(inputs, leaf, [quote]))).toBe('3.60 USD');
  expect(money(rawPrice({...inputs, Prices: [{...selected, ExpectedUSDPerLb: '3.6'}]}, leaf, [quote]))).toBe(
    '3.60 USD'
  );
  expect(rawPrice(inputs, leaf, [{...quote, PriceVersion: '0x00000000000427AC'}])).toBeNull();
  expect(rawPrice({...inputs, Prices: [{...selected, ExpectedUSDPerLb: '3.5'}]}, leaf, [quote])).toBeNull();
  expect(rawPrice(inputs, leaf, [{...quote, MaterialID: 11}])).toBeNull();
});
const grades = [
  {Path: '0/1', RawGradeID: 1, RawMaterialID: 10, Grade: 'Almonds', Proportion: '.6'},
  {Path: '0/2', RawGradeID: 2, RawMaterialID: 11, Grade: 'Cashew', Proportion: '.4'}
];
const prices = [
  {
    PriceID: 1,
    PriceVersion: version,
    RawGradeID: 1,
    MaterialID: 10,
    MaterialCode: 'RM-A',
    VendorName: 'Vendor A',
    QuantityFrom: 0,
    QuantityTo: 100,
    PriceBasis: 'KG',
    USDPerLb: '2'
  },
  {
    PriceID: 2,
    PriceVersion: version,
    RawGradeID: 2,
    MaterialID: 11,
    MaterialCode: 'RM-B',
    VendorName: 'Vendor B',
    QuantityFrom: 100,
    QuantityTo: null,
    PriceBasis: 'LB',
    USDPerLb: '4'
  }
];
const row = {
  OpportunityID: 1,
  OpportunityNumber: 'OPP-TCB',
  CustomerName: 'Northstar',
  HeaderStage: 'Draft',
  HeaderRowVersion: rv,
  ItemID: 11,
  ProductID: 2,
  ProductCode: 'PRD-2',
  ProductName: 'Almonds',
  ItemStage: 'Draft',
  ItemRowVersion: rv,
  AnnualUnit: 1000,
  WeightGrams: 150,
  CustomerCurrencyCode: 'AUD',
  ExchangeRateCustomerCurrencyPerUSD: '1.5',
  ExchangeRateVNDPerUSD: '25000',
  PackagingRequestID: 9,
  ResponseLayerCount: 2,
  PrimaryPricePerUnit: '2500',
  PrimaryPriceCurrencyCode: 'VND',
  SecondaryPricePerUnit: '.3',
  SecondaryPriceCurrencyCode: 'AUD',
  HasOpenPackagingRequest: true
};
const lossMasters = [
  ['Sorting', '5', 1],
  ['Processing', '10', 2],
  ['PrimaryPackaging', '2', 3],
  ['PrimaryPackaging', '3', 4],
  ['SecondaryPackaging', '7', 5],
  ['PrimaryPackaging', '5', 6],
  ['MixPrimaryPackaging', '2', 1],
  ['MixSecondaryPackaging', '3', 2],
  ['Processing', '8', 1]
].map(([ProcessType, LossPct, Sequence], i) => ({
  MasterID: i + 1,
  MasterVersion: version,
  ProcessType,
  LossPct,
  Sequence
}));
async function setup(
  page: Page,
  mix = false,
  readonly = false,
  saved: Record<string, unknown> = {},
  layers = 2,
  palletUSD: string | null = '15.5',
  quoteRows: Record<string, unknown>[] = prices,
  leafRows: typeof grades = grades,
  itemOverrides: Record<string, unknown> = {}
) {
  const writes: any[] = [];
  const item = {
    ...row,
    ...itemOverrides,
    IsMixParent: mix,
    HeaderStage: readonly ? 'Closed' : 'Draft',
    ItemStage: readonly ? 'Approved' : 'Draft'
  };
  const tree = new Map<string, any>();
  for (const leaf of leafRows) {
    const parts = leaf.Path.split('/');
    for (let n = 2; n <= parts.length; n++) {
      const path = parts.slice(0, n).join('/');
      if (!tree.has(path))
        tree.set(path, {
          ParentID: parts.slice(0, n - 1).join('/'),
          ID: Number(parts[n - 1]),
          Grade: n === parts.length ? leaf.Grade : 'Parent ' + path,
          RawGradeID: leaf.RawGradeID,
          RawMaterialID: n === parts.length ? leaf.RawMaterialID : null,
          RatioPct: '100'
        });
    }
  }
  for (const [path, node] of tree) {
    const weight = (prefix: string) =>
      leafRows
        .filter(g => g.Path === prefix || g.Path.startsWith(prefix + '/'))
        .reduce((sum, g) => sum + Number(g.Proportion), 0);
    const denominator = weight(node.ParentID);
    node.RatioPct = String(Number(((weight(path) / denominator) * 100).toFixed(2)));
  }
  const data = {
    item: {
      ID: 11,
      DefaultPalletUSDPerEA: palletUSD,
      LossLayerCount: layers,
      IsMixParent: mix,
      ProductCode: item.ProductCode,
      ProductName: item.ProductName,
      RowVersion: rv,
      HeaderStage: item.HeaderStage,
      ItemStage: item.ItemStage,
      ProductGradeSnapshot: JSON.stringify({items: mix ? [] : [...tree.values()]})
    },
    saved,
    lossMasters,
    grades: mix ? [] : leafRows,
    prices: mix ? [] : quoteRows,
    gradeError: ''
  };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session'))
      return route.fulfill({json: {username: 'Sales', user_id: 1, is_admin: false, scopes: ['Opportunity']}});
    if (path.endsWith('/preferences')) return route.fulfill({json: {settings: {}, version: 0}});
    if (path === '/api/opportunity/grid') return route.fulfill({json: {rows: [item], total: 1, page: 1}});
    if (
      path === '/api/opportunity/items/11/loss-processes' ||
      path === '/api/opportunity/items/11/loss-formula' ||
      path === '/api/opportunity/items/11/tcb' ||
      path === '/api/opportunity/items/11/commercial' ||
      path === '/api/opportunity/items/11/commercial/preview'
    ) {
      if (route.request().method() === 'GET') return route.fulfill({json: data});
      const body = route.request().postDataJSON();
      if (path.endsWith('/preview') || path.endsWith('/loss-formula'))
        return route.fulfill({json: {LossProductPct: '0', saved: {RMCostUSDPerLb: '2.8'}}});
      writes.push(body);
      return route.fulfill({
        json: {
          saved: {Inputs: body.Inputs, RMCostUSDPerLb: '2.8', ProductUSDPerLb: '2.82', GradeSnapshot: {items: []}},
          RowVersion: 'AAAAAAAAAAI='
        }
      });
    }
    return route.fulfill({json: {rows: [], total: 0, page: 1}});
  });
  await page.goto('/workbench/');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.getByRole('button', {name: 'View details', exact: true}).click();
  await page.getByRole('button', {name: 'TCB Review', exact: true}).click();
  await page.getByRole('button', {name: 'TCB Review for PRD-2 item 11', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'TCB Review', exact: true});
  await expect(dialog.getByRole('heading', {name: 'Packaging', exact: true})).toBeVisible();
  return {dialog, writes};
}

test('grade paths sort numerically across mixed depths and multi-digit IDs', () => {
  const paths = ['0/4', '0/5', '0/1/10', '0/2/1', '0/1/2', '0/1/1'];
  expect(
    paths
      .map(Path => ({Path}))
      .sort(compareGradePaths)
      .map(g => g.Path)
  ).toEqual(['0/1/1', '0/1/2', '0/1/10', '0/2/1', '0/4', '0/5']);
});

test('grade reconciliation keeps unchanged quote, direct price and recipe, not new or replaced leaves', () => {
  const items = [
    {ParentID: '0', ID: 1, Grade: 'A', RawGradeID: 1, RawMaterialID: 10, RatioPct: '50'},
    {ParentID: '0', ID: 2, Grade: 'B', RawGradeID: 2, RawMaterialID: 11, RatioPct: '50'}
  ];
  const selections = [
    {Path: '0/1', PriceID: 1, PriceVersion: version, ExpectedUSDPerLb: '2'},
    {Path: '0/2', DirectUSDPerLb: '4'}
  ];
  const recipes = [
    {Path: '0/1', ProcessingUSDPerLb: '.1'},
    {Path: '0/2', ProcessingUSDPerLb: '.2'}
  ];
  const d = {grades: items, selections, costingInputs: {Prices: selections, MaterialCosts: recipes}};
  const next = withTCBGrades(d, [
    ...items.map(g => ({...g, RatioPct: '40'})),
    {ParentID: '0', ID: 3, Grade: 'New', RawGradeID: 3, RatioPct: '20'}
  ]);
  expect(next.selections).toEqual(selections);
  expect(next.costingInputs.MaterialCosts).toEqual(recipes);
  expect(next.grades).toHaveLength(3);
  expect(d.grades).toHaveLength(2);
  const replaced = withTCBGrades(
    next,
    next.grades.map(g => (g.ID === 2 ? {...g, RawGradeID: 4, Grade: 'Replacement'} : g))
  );
  expect(replaced.selections).toEqual([selections[0]]);
  expect(replaced.costingInputs.MaterialCosts).toEqual([recipes[0]]);
  const removed = withTCBGrades(
    next,
    next.grades.filter(g => g.ID !== 1)
  );
  expect(removed.selections).toEqual([selections[1]]);
  const parent = withTCBGrades(d, [...items, {ParentID: '0/1', ID: 1, Grade: 'Child', RawGradeID: 5, RatioPct: '100'}]);
  expect(parent.selections).toEqual([selections[1]]);
});

test('process parent blends children and applies its recipe once; a raw Level 1 sibling uses its own neutral recipe', () => {
  const items = [
    {ParentID: '0', ID: 1, Grade: 'Blend', RawGradeID: 1, RatioPct: '60', Process: true},
    {ParentID: '0/1', ID: 1, Grade: 'A', RawGradeID: 2, RatioPct: '25', Process: false},
    {ParentID: '0/1', ID: 2, Grade: 'B', RawGradeID: 3, RatioPct: '75', Process: false},
    {ParentID: '0', ID: 2, Grade: 'Raw', RawGradeID: 4, RatioPct: '40', Process: false}
  ];
  const leaves = classifyProcessLeaves(items, [
    {Path: '0/1/1', Grade: 'A', Proportion: '.15'},
    {Path: '0/1/2', Grade: 'B', Proportion: '.45'},
    {Path: '0/2', Grade: 'Raw', Proportion: '.4'}
  ]);
  const selections = [
    {Path: '0/1/1', DirectUSDPerLb: '2'},
    {Path: '0/1/2', DirectUSDPerLb: '4'},
    {Path: '0/2', DirectUSDPerLb: '8'}
  ];
  const input = {
    ...defaultInputs(),
    Prices: selections,
    ProcessingUSDPerLb: '99',
    // Every Level 1 grade has its own recipe (docs/npd-recipes.md); the raw grade's is 100% raw with no
    // processing, so the legacy opportunity-wide 99 $/lbs never reaches it.
    MaterialCosts: [
      {Path: '0/1', RMRatio: '90', SeasoningRatio: '10', SeasoningUSDPerLb: '1', OilPct: '0', ProcessingUSDPerLb: '.2'},
      {Path: '0/2', RMRatio: '100', SeasoningRatio: '0', OilPct: '0', ProcessingUSDPerLb: '0'}
    ]
  };
  // Since d200d6a RM counts only the raw share of each recipe (RM ratio), so RM + seasoning + processing = product.
  expect(money(costs(input, leaves, []).rm)).toBe('5.09 USD');
  expect(money(costs(input, leaves, []).product)).toBe('5.27 USD');
});

test('process toggles retain dormant child flags and recipes until save normalization', () => {
  const items = [
    {ParentID: '0', ID: 1, Grade: 'Blend', RawGradeID: 1, RatioPct: '100', Process: false},
    {ParentID: '0/1', ID: 1, Grade: 'Child', RawGradeID: 2, RatioPct: '100', Process: true}
  ];
  const selections = [{Path: '0/1/1', DirectUSDPerLb: '2'}];
  const d = {
    grades: items,
    selections,
    costingInputs: {
      ...defaultInputs(),
      Prices: selections,
      MaterialCosts: [{Path: '0/1/1', RMRatio: '100', SeasoningRatio: '0', OilPct: '0', ProcessingUSDPerLb: '.7'}]
    },
    quoteGrades: classifyProcessLeaves(items, [{Path: '0/1/1', Grade: 'Child', Proportion: '1'}]),
    pricingGradeKey: JSON.stringify(items)
  };
  const on = withTCBGrades(
    d,
    items.map(g => (g.ParentID === '0' ? {...g, Process: true} : g))
  );
  expect(on.selections).toEqual(selections);
  expect(on.costingInputs.MaterialCosts.find(r => r.Path === '0/1/1')?.ProcessingUSDPerLb).toBe('.7');
  // Nested processing is allowed since a7828e6: switching the parent on keeps the child's own flag.
  expect(savedProcessTree(on.grades).map(g => g.Process)).toEqual([true, true]);
  expect(activeCostInputs(on).MaterialCosts.map(r => r.Path)).toEqual(['0/1']);
  const off = withTCBGrades(
    on,
    on.grades.map(g => (g.ParentID === '0' ? {...g, Process: false} : g))
  );
  expect(savedProcessTree(off.grades).map(g => g.Process)).toEqual([false, true]);
  // Recipes are kept per Level 1 grade (docs/npd-recipes.md): the child's values survive toggling, on 0/1.
  expect(activeCostInputs(off).MaterialCosts.map(r => r.Path)).toEqual(['0/1']);
  expect(activeCostInputs(off).MaterialCosts[0].ProcessingUSDPerLb).toBe('.7');
  expect(money(costs({...off.costingInputs, Prices: off.selections}, off.quoteGrades, []).product)).toBe('2.70 USD');
});

test('raw price picker shows rounded text but saves the original quote precision', async ({page}) => {
  const quotes = prices.map((p, i) => ({
    ...p,
    QuantityFrom: '0.0000',
    QuantityTo: '1000.0000',
    USDPerLb: i ? '4.000000000' : '1.500000000'
  }));
  const {dialog, writes} = await setup(page, false, false, {}, 2, '15.5', quotes);
  // Prices are chosen per leaf in the grade tree; the Recipe Info table shows each Level 1 grade's ratio.
  await expect(
    dialog.getByRole('table', {name: 'Recipe Info', exact: true}).getByRole('columnheader', {name: 'Grade ratio'})
  ).toHaveCount(1);
  const first = dialog.getByLabel('Raw price item 11 grade 0/1');
  await expect(
    first.getByRole('option', {name: 'RM-A · Vendor A · 0–1,000 KG · 1.50 USD/lb', exact: true})
  ).toHaveCount(1);
  await first.selectOption('1:' + version + ':1.500000000');
  await dialog.getByLabel('Raw price item 11 grade 0/2').selectOption('2:' + version + ':4.000000000');
  await dialog.getByRole('button', {name: 'Review & save', exact: true}).click();
  await dialog.getByRole('button', {name: 'Confirm save', exact: true}).click();
  await expect(dialog.getByText('Saved item settings for 1 item(s).')).toBeVisible();
  expect(writes[0].Prices[0]).toMatchObject({PriceID: 1, ExpectedUSDPerLb: '1.500000000'});
});

test('pricing summary renders grade paths in numeric hierarchy order', async ({page}) => {
  const leafRows = ['0/4', '0/5', '0/1/10', '0/2/1', '0/1/2', '0/1/1'].map((Path, i) => ({
    ...grades[0],
    Path,
    Grade: 'Grade ' + i
  }));
  const {dialog} = await setup(page, false, false, {}, 2, '15.5', prices, leafRows);
  // Leaf prices sit in the grade tree now; both the price choices and the Raw Material cards follow the
  // numeric hierarchy, in reading (and Tab) order.
  const order = ['0/1/1', '0/1/2', '0/1/10', '0/2/1', '0/4', '0/5'];
  const choices = await dialog
    .getByRole('combobox', {name: /^Raw price item 11 grade /})
    .evaluateAll(list => list.map(el => el.getAttribute('aria-label')!.split(' ').pop()));
  expect(choices).toEqual(order);
  const cards = await dialog.locator('[aria-label="Raw Material"] .grade-material-card small').allTextContents();
  expect(cards).toEqual(order);
});

test('Recipe Info fits the viewport with inline fields and no nested scrollbars', async ({page}, info) => {
  const {dialog} = await setup(page);
  for (const width of [1920, 1440, 1280, 390]) {
    await page.setViewportSize({width, height: 1080});
    // The per-Level 1 recipe table (formerly Process Info): ten columns; Seasoning, Seasoning Ratio and
    // Processing are the editable fields of each row, RM Ratio is calculated.
    const table = dialog.getByRole('table', {name: 'Recipe Info', exact: true}),
      row = table
        .locator('tbody tr')
        .filter({has: page.getByRole('spinbutton')})
        .first();
    await expect(table.getByRole('columnheader', {includeHidden: true})).toHaveCount(10);
    await expect(table.getByRole('button')).toHaveCount(0);
    await expect(table.locator('details')).toHaveCount(0);
    await expect(row.getByRole('spinbutton')).toHaveCount(3);
    const headers = await table.locator('thead th').evaluateAll(cells =>
      cells.map(cell => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        const rects = Array.from(range.getClientRects()),
          box = cell.getBoundingClientRect();
        // Headers are drawn as two lines ("Line RM" / "($/lbs)"); count visual lines, not text boxes.
        const lines = new Set(rects.map(r => Math.round(r.top))).size;
        return {lines, right: Math.max(0, ...rects.map(r => r.right)), boxRight: box.right};
      })
    );
    if (width > 1000)
      for (const header of headers) {
        expect(header.lines).toBeLessThanOrEqual(2);
        expect(header.right).toBeLessThanOrEqual(header.boxRight + 1);
      }
    expect(await table.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const centers = await row.getByRole('spinbutton').evaluateAll(inputs =>
      inputs.map(input => {
        const b = input.getBoundingClientRect();
        return b.y + b.height / 2;
      })
    );
    if (width > 1000) for (const center of centers) expect(Math.abs(center - centers[0])).toBeLessThan(2);
    await table.screenshot({path: info.outputPath('process-table-' + width + '.png')});
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const tree = dialog.locator('.grade-tree-scroll');
    expect(await tree.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    await expect(dialog.locator('details.tcb-grade-editor')).toHaveCount(0);
  }
});

test('exact nested proportions, balanced ingredients and USD response conversion', () => {
  const input = {
    ...defaultInputs(),
    Prices: grades.map((g, i) => ({Path: g.Path, PriceID: i + 1, PriceVersion: version})),
    RMRatio: '90',
    SeasoningRatio: '5',
    SeasoningUSDPerLb: '1',
    OilPct: '5',
    OilUSDPerLb: '2',
    ProcessingUSDPerLb: '.15',
    LossProductPct: '20'
  };
  // RM is the raw share of the recipe: 90% of 2.80 USD.
  expect(money(costs(input, grades, prices).rm)).toBe('2.52 USD');
  expect(money(costs(input, grades, prices).product)).toBe('2.82 USD');
  expect(costs({...input, OilPct: '4'}, grades, prices).balanced).toBe(false);
  expect(money(packagingUSD(row, 0, row))).toBe('0.10 USD');
  expect(money(packagingUSD(row, 1, row))).toBe('0.20 USD');
  expect(packagingUSD(row, 2, row)).toBeNull();
  expect(
    money(
      packagingUSD(
        {...row, PrimaryPriceCurrencyCode: 'EUR', PrimaryLayerPricingSnapshot: '{"UnitUSDPrice":"0.123456"}'},
        0,
        row
      )
    )
  ).toBe('0.12 USD');
});
test('calculator selects prices, calculates live and saves item inputs even with active PCR', async ({page}) => {
  const {dialog, writes} = await setup(page, false, false, {
    Inputs: {LossProcesses: [{ProcessType: 'PrimaryPackaging', Sequence: 1, LossPct: '5'}]}
  });
  await expect(dialog.getByRole('button', {name: 'Review & save'})).toBeDisabled();
  await dialog.getByLabel('Raw price item 11 grade 0/1').selectOption('1:' + version + ':2');
  await dialog.getByLabel('Raw price item 11 grade 0/2').selectOption('2:' + version + ':4');
  // Raw blend: 0.6 × 2 + 0.4 × 4 = 2.80 $/lbs before any recipe.
  await expect(dialog.getByLabel('Total RM w/o Loss item 11', {exact: true})).toHaveText('2.80 USD');
  // Each Level 1 grade has its own recipe; RM Ratio is calculated as 100 − Seasoning Ratio.
  await dialog.getByLabel('Seasoning Ratio (%) 0/1', {exact: true}).fill('10');
  await dialog.getByLabel('Seasoning ($/lbs) 0/1', {exact: true}).fill('1');
  await dialog.getByLabel('Processing ($/lbs) 0/1', {exact: true}).fill('.15');
  await expect(dialog.getByLabel('RM Ratio (%) 0/1', {exact: true})).toHaveText('90');
  // Almonds line 0.9 × 2 + 0.1 × 1 + 0.15 = 2.05; product 0.6 × 2.05 + 0.4 × 4 = 2.83 $/lbs.
  await expect(dialog.getByLabel('Total Product with Loss item 11', {exact: true})).toHaveText('2.83 USD');
  await expect(dialog.getByText('0.10 USD', {exact: true})).toBeVisible();
  await expect(dialog.getByText('0.20 USD', {exact: true})).toBeVisible();
  await expect(dialog.getByText('Mix Primary PM ($/EA)', {exact: true})).toHaveCount(0);
  await expect(dialog.getByLabel('Palletization ($/EA)')).toHaveValue('15.50');
  await expect(dialog.getByLabel('Palletization ($/EA)')).toHaveAttribute('readonly', '');
  await dialog.getByRole('button', {name: 'Review & save'}).click();
  await dialog.getByRole('button', {name: 'Confirm save'}).click();
  await expect(dialog.getByText('Saved item settings for 1 item(s).')).toBeVisible();
  expect(writes[0]).toMatchObject({
    RowVersion: rv,
    CostInputs: {
      MaterialCosts: expect.arrayContaining([
        expect.objectContaining({Path: '0/1', RMRatio: '90', SeasoningRatio: '10', ProcessingUSDPerLb: '.15'})
      ])
    },
    Prices: [
      {Path: '0/1', PriceID: 1, PriceVersion: version},
      {Path: '0/2', PriceID: 2, PriceVersion: version}
    ]
  });
  expect(writes[0].CostInputs.RMCostUSDPerLb).toBeUndefined();
  expect(writes[0].CostInputs.PalletUSDPerEA).toBeUndefined();
  await dialog.getByRole('button', {name: 'Close TCB Review'}).click();
  await expect(page.getByRole('table', {name: 'Opportunity items'})).toBeVisible();
});
test('Mix parent has cumulative packaging labels, losses and pallet; no Product costing', async ({page}) => {
  const {dialog, writes} = await setup(
    page,
    true,
    false,
    {
      Inputs: {
        LossProcesses: [
          {ProcessType: 'MixSecondaryPackaging', Sequence: 1, LossPct: '3', MasterID: 8, MasterVersion: version}
        ]
      }
    },
    2,
    '15.5',
    prices,
    grades,
    {PackagingLayerStart: 3}
  );
  await expect(dialog.getByRole('heading', {name: 'Product', exact: true})).toHaveCount(0);
  await expect(dialog.getByText('Tertiary PM ($/EA)', {exact: true})).toBeVisible();
  await expect(dialog.getByText('Quaternary PM ($/EA)', {exact: true})).toBeVisible();
  await expect(dialog.getByLabel('Palletization ($/EA)')).toHaveValue('15.50');
  await expect(dialog.getByLabel('Palletization ($/EA)')).toHaveAttribute('readonly', '');
  await dialog.getByLabel('Packaging loss ratio item 11 layer 2', {exact: true}).fill('4');
  await dialog.getByRole('button', {name: 'Review & save'}).click();
  await dialog.getByRole('button', {name: 'Confirm save'}).click();
  expect(writes[0].CostInputs?.PalletUSDPerEA).toBeUndefined();
  expect(writes[0].Inputs.LossProcesses.find((p: any) => p.ProcessType === 'MixSecondaryPackaging')).toMatchObject({
    LossPct: '4'
  });
  expect(writes[0].Inputs.MixSecondaryLossPct).toBeUndefined();
});
test('read-only calculator closes without writes or closing Opportunity details', async ({page}) => {
  const {dialog, writes} = await setup(page, false, true);
  // RM Ratio is calculated (100 − Seasoning Ratio); the editable recipe fields are disabled.
  await expect(dialog.getByLabel('Processing ($/lbs) 0/1', {exact: true})).toBeDisabled();
  await expect(dialog.getByLabel('Seasoning Ratio (%) 0/1', {exact: true})).toBeDisabled();
  await expect(dialog.getByRole('button', {name: 'Review & save'})).toBeDisabled();
  await dialog.getByRole('button', {name: 'Close TCB Review'}).click();
  await expect(page.getByRole('table', {name: 'Opportunity items'})).toBeVisible();
  expect(writes).toEqual([]);
});
test('invalid total blocks save and unsaved close keeps the calculator when cancelled', async ({page}) => {
  const {dialog, writes} = await setup(page);
  // RM Ratio is 100 − Seasoning Ratio; a Seasoning Ratio over 100% cannot balance.
  await dialog.getByLabel('Seasoning Ratio (%) 0/1', {exact: true}).fill('101');
  // The problem list names the item and field; each entry focuses its field.
  await expect(
    dialog.getByRole('button', {name: /Almonds: Seasoning: ratio must be between 0 and 100%\./})
  ).toBeVisible();
  await expect(dialog.getByRole('button', {name: 'Review & save'})).toBeDisabled();
  page.once('dialog', d => d.dismiss());
  await dialog.getByRole('button', {name: 'Close TCB Review'}).click();
  await expect(dialog).toBeVisible();
  expect(writes).toEqual([]);
});

test('Palletization copies current response USD price instead of an old manual cost', async ({page}) => {
  const {dialog, writes} = await setup(page, true, false, {Inputs: {PalletUSDPerEA: '15'}});
  const field = dialog.getByLabel('Palletization ($/EA)', {exact: true});
  await expect(field).toHaveValue('15.50');
  await expect(field).toHaveAttribute('readonly', '');
  await expect(dialog.getByLabel('Pallet cost ($/EA)', {exact: true})).toHaveCount(0);
  expect(writes).toHaveLength(0);
});
test('missing response palletization stays blank and explicit zero is retained', async ({page}) => {
  for (const price of [null, '0']) {
    const {dialog} = await setup(page, true, false, {Inputs: {PalletUSDPerEA: '15'}}, 2, price);
    // Money shows two decimals; a missing price stays blank and an explicit zero shows as 0.00.
    await expect(dialog.getByLabel('Palletization ($/EA)', {exact: true})).toHaveValue(price == null ? '' : '0.00');
  }
});

test('TCB Review displays saved Product loss and exposes its loss editor', async ({page}) => {
  const {dialog} = await setup(page, false, false, {Inputs: {LossProcesses: lossMasters.slice(0, 2)}});
  await expect(dialog.getByRole('region', {name: 'Loss process', exact: true})).toHaveCount(0);
  await expect(dialog.getByText('Loss group', {exact: true})).toHaveCount(0);
  // The saved Product loss steps now appear in the Process Loss grid of the Level 1 grade, with their
  // sequential-yield formula; Test all evaluates it: 1 − (1 − 5%)(1 − 10%) = 14.5%.
  const losses = dialog.getByRole('region', {name: 'Process Loss item 11', exact: true});
  await expect(losses.getByRole('button', {name: 'Add process type 0/1 item 11', exact: true})).toBeVisible();
  await expect(losses.getByLabel('Process loss formula 0/1 item 11', {exact: true})).toHaveValue('1-(1-L1)*(1-L2)');
  // The server evaluates formulas (SQL is the authority); it returns 1 − 0.95 × 0.90 = 14.5% for 0/1.
  await page.route('**/api/opportunity/items/11/**', route => {
    const url = route.request().url();
    if (route.request().method() !== 'POST' || !/\/(loss-formula|preview)$/.test(url)) return route.fallback();
    const body = route.request().postDataJSON();
    const inputs = body.Inputs ?? body.CostInputs ?? {};
    // Like the server in per-grade mode: each row carries the formula from ProcessLossFormulas.
    const rows = (inputs.ProcessLosses ?? []).map((r: {Path: string}) => ({
      ...r,
      Formula: inputs.ProcessLossFormulas?.[r.Path] ?? ''
    }));
    return route.fulfill({
      json: {
        LossProductPct: '0',
        ProcessLossSnapshots: rows.map((r: {Path: string}) => ({...r, LossPct: r.Path === '0/1' ? '14.5' : '0'}))
      }
    });
  });
  await losses.getByRole('button', {name: 'Test all Process Loss item 11', exact: true}).click();
  await expect(losses.getByLabel('Process Loss result 0/1 item 11', {exact: true})).toHaveText(/^14\.5(0)?%$/);
});
test('TCB Review uses its own tab and Packaging Summary appears only in Packaging Request', async ({page}) => {
  const {dialog} = await setup(page);
  await dialog.getByRole('button', {name: 'Close TCB Review', exact: true}).click();
  await expect(page.getByRole('button', {name: 'Loss processes for PRD-2 item 11', exact: true})).toHaveCount(0);
  await expect(page.getByRole('button', {name: 'TCB Calculator for PRD-2 item 11', exact: true})).toHaveCount(0);
  const summary = page.getByRole('button', {name: 'Packaging Summary for PRD-2 item 11', exact: true});
  await expect(summary).toHaveCount(0);
  for (const name of ['Product Info', 'All Fields']) {
    await page.getByRole('button', {name, exact: true}).click();
    await expect(summary).toHaveCount(0);
  }
  // Responses are part of the Packaging Request tab (docs/sales-response-review.md), so Summary is there.
  await page.getByRole('button', {name: 'Packaging Request', exact: true}).click();
  await expect(summary).toBeVisible();
  await page.getByRole('button', {name: 'All Fields', exact: true}).click();
  await expect(summary).toHaveCount(0);
  await page.getByRole('button', {name: 'TCB Review', exact: true}).click();
  await page.getByRole('button', {name: 'TCB Review for PRD-2 item 11', exact: true}).click();
  await expect(page.getByRole('dialog', {name: 'TCB Review', exact: true}).getByRole('tab')).toHaveCount(0);
});

test('inline process recipes remain visible and independent', async ({page}) => {
  const {dialog, writes} = await setup(page);
  const recipes = dialog.locator('.tcb-process-row');
  await expect(recipes).toHaveCount(2);
  await expect(dialog.getByRole('columnheader', {name: 'Line RM ($/lbs)', exact: true})).toBeVisible();
  await expect(dialog.getByRole('columnheader', {name: 'Line product ($/lbs)', exact: true})).toBeVisible();
  // Seasoning ($/lbs), Seasoning Ratio (%) and Processing ($/lbs) are the editable fields of a recipe row.
  const fields = await recipes.nth(0).getByRole('spinbutton').all();
  expect(fields).toHaveLength(3);
  const boxes = await Promise.all(fields.map(field => field.boundingBox()));
  for (const box of boxes) expect(Math.abs(box!.y - boxes[0]!.y)).toBeLessThan(2);

  await recipes.nth(0).getByLabel('Processing ($/lbs) 0/1', {exact: true}).fill('.5');
  await expect(recipes.nth(1).getByLabel('Processing ($/lbs) 0/2', {exact: true})).toHaveValue('0');
  await dialog.getByLabel('Raw price item 11 grade 0/1').selectOption('1:' + version + ':2');
  await dialog.getByLabel('Raw price item 11 grade 0/2').selectOption('2:' + version + ':4');
  // 0.6 × (2 + 0.5) + 0.4 × 4 = 3.10 $/lbs.
  await expect(dialog.getByLabel('Total Product with Loss item 11', {exact: true})).toHaveText('3.10 USD');

  await expect(recipes.nth(0).getByLabel('Processing ($/lbs) 0/1', {exact: true})).toBeVisible();
  await expect(dialog.getByRole('button', {name: /Cost details/})).toHaveCount(0);
  const line = dialog.locator('[data-process-path="0/1"]');
  await expect(line.locator('.material-line-total')).toHaveText('2.50 USD');

  await expect(recipes.nth(0).getByLabel('Processing ($/lbs) 0/1', {exact: true})).toHaveValue('.5');
  await dialog.getByRole('button', {name: 'Review & save', exact: true}).click();
  await dialog.getByRole('button', {name: 'Confirm save', exact: true}).click();
  expect(writes[0].CostInputs.MaterialCosts).toEqual(
    expect.arrayContaining([expect.objectContaining({Path: '0/1', ProcessingUSDPerLb: '.5'})])
  );
  await page.screenshot({path: 'test-results/tcb-material-desktop.png', fullPage: true});
  await page.setViewportSize({width: 390, height: 844});

  await page.screenshot({path: 'test-results/tcb-material-mobile.png', fullPage: true});

  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});
test('Product Loss variable list exposes the captured net weight without editing it', async ({page}) => {
  const {dialog, writes} = await setup(page);
  await dialog.getByRole('button', {name: 'Product Loss variables', exact: true}).click();
  const variables = page.getByRole('dialog', {name: 'Product Loss variables', exact: true});
  await expect(variables.getByRole('cell', {name: 'NW', exact: true})).toBeVisible();
  await expect(variables.getByRole('cell', {name: '150', exact: true})).toBeVisible();
  await expect(variables.getByRole('textbox')).toHaveCount(0);
  await variables.getByRole('button', {name: 'Close variables', exact: true}).click();
  await expect(dialog).toBeVisible();
  expect(writes).toHaveLength(0);
});

test('packaging layers are horizontal columns with price and loss on one line and a separate pallet field', async ({
  page
}, info) => {
  for (const layers of [1, 2, 3, 4]) {
    await page.setViewportSize({width: 1440, height: 1000});
    const {dialog} = await setup(page, false, false, {}, layers);
    const packaging = dialog.locator('[aria-label="Packaging"]'),
      table = packaging.getByRole('table');
    await expect(table.getByRole('columnheader')).toHaveCount(layers + 1);
    await expect(table.getByRole('row')).toHaveCount(2);
    await expect(table.getByRole('rowheader', {name: 'PM price ($/EA) / Loss ratio (%)', exact: true})).toBeVisible();
    for (const cell of await table.locator('td').all()) {
      const price = (await cell.locator('output').boundingBox())!,
        loss = (await cell.locator('input').boundingBox())!;
      expect(Math.abs(price.y + price.height / 2 - loss.y - loss.height / 2)).toBeLessThan(1);
      expect(loss.x).toBeGreaterThan(price.x);
      const box = (await cell.boundingBox())!;
      expect(loss.x + loss.width).toBeLessThanOrEqual(box.x + box.width);
    }
    const inputs = table.locator('input'),
      bounds = await inputs.evaluateAll(elements => elements.map(el => el.getBoundingClientRect().toJSON()));
    expect(bounds).toHaveLength(layers);
    for (const field of bounds) expect(Math.abs(field.y - bounds[0].y)).toBeLessThan(1);
    await expect(packaging.getByLabel('Palletization ($/EA)', {exact: true})).toHaveCount(1);
    const pallet = (await packaging.getByLabel('Palletization ($/EA)', {exact: true}).boundingBox())!,
      box = (await table.boundingBox())!;
    expect(pallet.y).toBeGreaterThan(box.y + box.height);
    if (layers === 4) await packaging.screenshot({path: info.outputPath('four-layer-packaging-desktop.png')});
    await page.setViewportSize({width: 390, height: 844});
    expect(await packaging.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
});

test('standalone items offer read-only Analysis without enabling edits', async ({page}) => {
  const {dialog, writes} = await setup(page, false, true);
  await expect(dialog.getByRole('button', {name: 'Analysis', exact: true})).toBeVisible();
  await dialog.getByRole('button', {name: 'Analysis', exact: true}).click();
  await expect(dialog.getByRole('region', {name: 'TCB Analysis', exact: true})).toBeVisible();
  await dialog.getByRole('button', {name: 'Back to TCB inputs', exact: true}).click();
  // RM Ratio is calculated (100 − Seasoning Ratio); the editable recipe fields are disabled.
  await expect(dialog.getByLabel('Processing ($/lbs) 0/1', {exact: true})).toBeDisabled();
  await expect(dialog.getByLabel('Seasoning Ratio (%) 0/1', {exact: true})).toBeDisabled();
  expect(writes).toHaveLength(0);
});

test('seasoning edits balance RM for only the edited recipe', async ({page}) => {
  const {dialog} = await setup(page);
  const rm = (path: string) => dialog.getByLabel('RM Ratio (%) ' + path, {exact: true});
  const seasoning = dialog.getByLabel('Seasoning Ratio (%) 0/1', {exact: true});
  await seasoning.fill('3');
  await expect(rm('0/1')).toHaveText('97');
  await expect(rm('0/2')).toHaveText('100');
  await seasoning.fill('0.3');
  await expect(rm('0/1')).toHaveText('99.7');
  await seasoning.fill('0');
  await expect(rm('0/1')).toHaveText('100');
});

test('recipe remainder uses exact percentages and rejects an impossible remainder', () => {
  expect(changeRecipe({SeasoningRatio: '0.123456', OilPct: '0.000001'}, 'SeasoningRatio', '0.123456').RMRatio).toBe(
    '99.876543'
  );
  expect(changeRecipe({SeasoningRatio: '60', OilPct: '40'}, 'OilPct', '40').RMRatio).toBe('0');
  expect(changeRecipe({SeasoningRatio: '60', OilPct: '40'}, 'OilPct', '41').RMRatio).toBeNull();
  expect(changeRecipe({RMRatio: '100', SeasoningRatio: '0', OilPct: '0'}, 'ProcessingUSDPerLb', '3').RMRatio).toBe(
    '100'
  );
});

test('four-layer TCB shows Quaternary price and saves its loss with a direct price', async ({page}) => {
  const {dialog, writes} = await setup(
    page,
    false,
    false,
    {Inputs: {Prices: grades.map(g => ({Path: g.Path, DirectUSDPerLb: '0.2'}))}},
    4,
    '15.5',
    prices,
    grades,
    {ResponseLayerCount: 4, QuaternaryPricePerUnit: '0.75', QuaternaryPriceCurrencyCode: 'USD'}
  );
  const table = dialog.getByRole('table', {name: 'Packaging layers item 11', exact: true});
  await expect(table.getByRole('columnheader', {name: 'Quaternary PM ($/EA)', exact: true})).toBeVisible();
  await expect(table.locator('td').nth(3).locator('output')).toHaveText('0.75 USD');
  await dialog.getByLabel('Packaging loss ratio item 11 layer 4', {exact: true}).fill('3');
  await dialog.getByLabel('Direct USD/lb item 11 grade 0/1', {exact: true}).fill('0.1');
  await dialog.getByRole('button', {name: 'Review & save', exact: true}).click();
  await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
  expect(writes[0].Inputs.LossProcesses).toContainEqual(
    expect.objectContaining({ProcessType: 'QuaternaryPackaging', Sequence: 1, LossPct: '3'})
  );
  expect(writes[0].Prices).toContainEqual(expect.objectContaining({Path: '0/1', DirectUSDPerLb: '0.1'}));
});
