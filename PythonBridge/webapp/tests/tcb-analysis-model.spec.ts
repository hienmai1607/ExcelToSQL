import {test, expect} from '@playwright/test';
import {buildTCBAnalysis, analysisRows} from '../src/tcb-analysis-model';
import type {Draft} from '../src/opportunity-losses';
import {defaultInputs, manualCostInputs, costs, recipeRows} from '../src/tcb-model';
import {quantityDisplay} from '../src/packaging-summary-model';
import {packingRate} from '../src/tcb-packing';
import {finalBoxDisplay} from '../src/tcb-final-box';

function draft(id = 1, extra: Partial<Draft> = {}): Draft {
  const row = {
    ItemID: id,
    ProductID: id,
    ProductCode: 'P' + id,
    ProductName: 'Product ' + id,
    ItemNumber: String(id),
    WeightGrams: '453.59237',
    AnnualUnit: '1000',
    EstPctAwarded: '50',
    ResponseLayerCount: 2,
    UnitsPerCarton: '10',
    UnitsPerPallet: '1000',
    PrimaryPricePerUnit: '.1',
    PrimaryPriceCurrencyCode: 'USD',
    SecondaryPricePerUnit: '1',
    SecondaryPriceCurrencyCode: 'USD',
    CustomerCurrencyCode: 'AUD',
    ExchangeRateCustomerCurrencyPerUSD: '1.5',
    ContainerRequest: '20DC',
    ConfigurationRequest: 'Pallet load',
    SelectedContainerType: '20DC',
    ContainerLoadProfiles: {'20DC': {PalletsPerContainer: 10, CartonsPerContainerFloor: 200}},
    ContainerLoadResults: {'20DC': {CalculatedCartonsPerContainer: 100}},
    ShipmentCostInfo: {
      PackingUSDPerLb: '.5',
      InitialDesignUSD: '100',
      OtherFixedCostsUSD: '50',
      FobbingUSDPerContainer: '200',
      InterestPct: '12',
      InterestMonths: '10',
      MarginPct: '10'
    }
  };
  const costingInputs = {...defaultInputs(), PalletUSDPerEA: '10'};
  const d: Draft = {
    row,
    version: 'rv',
    mix: false,
    readonly: false,
    layers: 2,
    masters: [],
    steps: [{ProcessType: 'Processing', Sequence: 1, LossPct: '10'}],
    formula: '',
    grades: [],
    baselineGrades: '[]',
    selections: [{Path: '0/1', DirectUSDPerLb: '2'}],
    baselinePrices: '[]',
    quoteGrades: [{Path: '0/1', Proportion: '1'}],
    quotes: [],
    costingInputs,
    baselineCosts: JSON.stringify(manualCostInputs(costingInputs)),
    pricingGradeKey: '[]',
    gradeLocked: false,
    baseline: '',
    ...extra
  };
  d.baseline = JSON.stringify({formula: d.formula, steps: d.steps});
  return d;
}
const values = (column: ReturnType<typeof buildTCBAnalysis>[number]['columns'][number]) =>
  column.cells.map(c => quantityDisplay(c.value, 8).replaceAll(',', ''));

test('Processing with Loss and Line product use the same grade yield', () => {
  const inputs = {
    ...defaultInputs(),
    Prices: [{Path: '0/1', DirectUSDPerLb: '2'}],
    ProcessLosses: [{Path: '0/1', Ratios: ['20']}],
    MaterialCosts: [
      {Path: '0/1', RMRatio: '90', SeasoningRatio: '10', SeasoningUSDPerLb: '1', OilPct: '0', ProcessingUSDPerLb: '.5'}
    ]
  };
  const grades = [{Path: '0/1', Proportion: '1', Grade: 'Grade'}];
  const recipe = recipeRows(
    inputs,
    [{ParentID: '0', ID: 1, Grade: 'Grade', RatioPct: '100', Process: true}],
    grades,
    []
  )[0];
  expect(quantityDisplay(recipe.lossPct, 6)).toBe('20');
  expect(quantityDisplay(recipe.processingWithLoss, 6)).toBe('0.625');
  expect(quantityDisplay(recipe.product, 6)).toBe('2.975');
  expect(quantityDisplay(costs(inputs, grades, []).product, 6)).toBe('2.975');
  expect(quantityDisplay(costs(inputs, grades, []).rmWithoutLoss, 6)).toBe('1.8');
  expect(quantityDisplay(costs(inputs, grades, []).rm, 6)).toBe('2.25');
});

test('RM totals apply each recipe ratio and grade share without changing Line product', () => {
  const inputs = {
    ...defaultInputs(),
    Prices: [
      {Path: '0/1', DirectUSDPerLb: '2'},
      {Path: '0/2', DirectUSDPerLb: '4'}
    ],
    ProcessLosses: [{Path: '0/1', Ratios: ['20']}],
    MaterialCosts: [
      {Path: '0/1', RMRatio: '90', SeasoningRatio: '10', SeasoningUSDPerLb: '1', OilPct: '0', ProcessingUSDPerLb: '.5'},
      {Path: '0/2', RMRatio: '80', SeasoningRatio: '0', OilPct: '20', OilUSDPerLb: '2', ProcessingUSDPerLb: '.1'}
    ]
  };
  const result = costs(
    inputs,
    [
      {Path: '0/1', Proportion: '.6'},
      {Path: '0/2', Proportion: '.4'}
    ],
    []
  );
  expect(quantityDisplay(result.rmWithoutLoss, 6)).toBe('2.36');
  expect(quantityDisplay(result.rm, 6)).toBe('2.63');
  expect(quantityDisplay(result.product, 6)).toBe('3.265');
});

test('Mix packing prefills a weighted rate, preserves total, and a parent override uses each child weight', () => {
  const root = draft(10, {mix: true, steps: []}),
    a = draft(11, {steps: []}),
    b = draft(12, {steps: []});
  root.row.ProductMixSnapshot = {
    items: [
      {ProductID: 11, UnitQuantity: 2},
      {ProductID: 12, UnitQuantity: 1}
    ]
  };
  for (const child of [a, b]) {
    child.row.ParentItemID = 10;
    child.row.MixUnitQuantity = child === a ? 2 : 1;
  }
  a.row.OwnShipmentCostInfo = {PackingUSDPerLb: '.2'};
  b.row.OwnShipmentCostInfo = {PackingUSDPerLb: '.8'};
  b.row.WeightGrams = '907.18474';
  expect(quantityDisplay(packingRate(root, [a, b]), 12)).toBe('0.5');
  const columns = buildTCBAnalysis([root, a, b])[0].columns;
  expect(values(columns[0])[4]).toBe('0.5');
  expect(values(columns[1])[4]).toBe('1');
  expect(Number(values(columns[0])[4]) * 2 + Number(values(columns[1])[4])).toBe(2);
  root.costingInputs.PackingUSDPerLb = '.3';
  const overridden = buildTCBAnalysis([root, a, b])[0].columns;
  expect(values(overridden[0])[4]).toBe('0.3');
  expect(values(overridden[1])[4]).toBe('0.6');
  root.costingInputs.PackingUSDPerLb = '0';
  expect(values(buildTCBAnalysis([root, a, b])[0].columns[0])[4]).toBe('0');
});

test('final box sums the whole Mix with outer layer quantities and rounds currencies independently upward', () => {
  const root = draft(10, {mix: true, steps: []}),
    a = draft(11, {steps: []}),
    b = draft(12, {steps: []});
  root.row.ProductMixSnapshot = {
    items: [
      {ProductID: 11, UnitQuantity: 2},
      {ProductID: 12, UnitQuantity: 1}
    ]
  };
  root.row.ShipmentCostInfo = {FreightUSDPerContainer: '100'};
  root.costingInputs.PalletUSDPerEA = '0';
  root.costingInputs.PackingUSDPerLb = '.333333';
  for (const item of [root, a, b]) {
    item.row.PrimaryPricePerUnit = '0';
    item.row.SecondaryPricePerUnit = '0';
  }
  for (const child of [a, b]) {
    child.row.ParentItemID = 10;
    child.row.OwnShipmentCostInfo = {};
    child.row.MixUnitQuantity = child === a ? 2 : 1;
  }
  b.row.WeightGrams = '907.18474';
  const [first, second] = buildTCBAnalysis([root, a, b])[0].columns,
    box = first.finalBox!;
  expect(first.finalBox).toBe(second.finalBox);
  expect(finalBoxDisplay(box.FOB.usd.value!, 'USD')).toBe('93.34 USD');
  expect(finalBoxDisplay(box.FOB.customer.value!, 'AUD')).toBe('140.00 AUD');
  expect(finalBoxDisplay(box.CFR.usd.value!, 'USD')).toBe('94.34 USD');
  expect(finalBoxDisplay(box.DDP.customer.value!, 'AUD')).toBe('141.50 AUD');
  root.row.UnitsPerCarton = '';
  expect(buildTCBAnalysis([root, a, b])[0].columns[0].finalBox!.FOB.usd.value).toBeNull();
});

function pair(child = draft(11)) {
  const parent = draft(10, {mix: true, steps: []});
  parent.row = {
    ...child.row,
    ItemID: 10,
    ProductID: 10,
    ProductCode: 'MIX',
    ProductName: 'Mix parent',
    ParentItemID: null,
    PrimaryPricePerUnit: '0',
    SecondaryPricePerUnit: '0',
    TertiaryPricePerUnit: '0',
    ProductMixSnapshot: {items: [{ProductID: child.row.ProductID, UnitQuantity: 1}]}
  };
  parent.costingInputs = {...child.costingInputs};
  child.row.ParentItemID = 10;
  child.row.MixUnitQuantity = 1;
  return [parent, child];
}
test('child Analysis uses exact unit conversions and sequential interest and margin', () => {
  const drafts = pair(),
    scenarios = buildTCBAnalysis(drafts);
  expect(analysisRows).toHaveLength(28);
  expect(scenarios).toHaveLength(1);
  expect(scenarios[0].columns.map(c => c.id)).toEqual([11]);
  expect(values(scenarios[0].columns[0]).slice(0, 12)).toEqual([
    '2.22222222',
    '0.2',
    '0',
    '0.01',
    '0.5',
    '0.2',
    '0.1',
    '0.2',
    '0.34322222',
    '0.37754444',
    '4.15298889',
    '6.22948333'
  ]);
  drafts[0].row.ConfigurationRequest = 'Floor load';
  drafts[0].row.ContainerLoadResults = {'20DC': {CalculatedCartonsPerContainer: 200}};
  expect(values(buildTCBAnalysis(drafts)[0].columns[0]).slice(3, 12)).toEqual([
    '0',
    '0.5',
    '0.2',
    '0.1',
    '0.1',
    '0.33222222',
    '0.36544444',
    '4.01988889',
    '6.02983333'
  ]);
});
test('unequal Mix quantities allocate shared costs equally without a parent column', () => {
  const root = draft(10, {mix: true, steps: []}),
    a = draft(11),
    b = draft(12);
  root.row.ProductMixSnapshot = {
    items: [
      {ProductID: 11, UnitQuantity: 2},
      {ProductID: 12, UnitQuantity: 1}
    ]
  };
  for (const child of [a, b]) {
    child.row.ParentItemID = 10;
    child.row.MixUnitQuantity = child === a ? 2 : 1;
  }
  b.row.WeightGrams = '907.18474';
  const [scenario] = buildTCBAnalysis([root, a, b]),
    [first, second] = scenario.columns;
  expect(scenario.columns.map(c => c.id)).toEqual([11, 12]);
  for (const index of [2, 3, 7]) expect(values(first)[index]).toBe(values(second)[index]);
  expect(values(first)[2]).toBe('0.06666667');
  expect(values(first)[3]).toBe('0.00333333');
  expect(values(first)[5]).toBe('0.1');
  expect(values(second)[5]).toBe('0.2');
  expect(values(first)[7]).toBe('0.06666667');
});
test('child Others never inherit from parent and fixed costs use own awarded child units', () => {
  const root = draft(10, {mix: true, steps: []}),
    a = draft(11),
    b = draft(12);
  root.row.ProductMixSnapshot = {
    items: [
      {ProductID: 11, UnitQuantity: 2},
      {ProductID: 12, UnitQuantity: 1}
    ]
  };
  root.row.ShipmentCostInfo = {
    FobbingUSDPerContainer: '12000',
    PackingUSDPerLb: '999',
    InitialDesignUSD: '999999',
    OtherFixedCostsUSD: '999999'
  };
  for (const child of [a, b]) {
    child.row.ParentItemID = 10;
    child.row.ShipmentCostInfo = root.row.ShipmentCostInfo;
  }
  a.row.OwnShipmentCostInfo = {
    PackingUSDPerLb: '2',
    InitialDesignUSD: '100',
    OtherFixedCostsUSD: '200',
    InterestPct: '12',
    InterestDays: 30,
    MarginMode: 'USDPerLb',
    MarginUSDPerLb: '.5'
  };
  b.row.OwnShipmentCostInfo = null;
  const [first, second] = buildTCBAnalysis([root, a, b])[0].columns;
  expect(values(first)[7]).toBe('4');
  expect(values(second)[7]).toBe('4');
  expect(Number(values(first)[7]) * 2).toBe(8);
  expect(values(first).slice(4, 7)).toEqual(['1.33333333', '0.1', '0.2']);
  expect(values(second).slice(4, 7)).toEqual(['1.33333333', '0', '0']);
  expect(values(first)[9]).toBe('0.5');
  expect(values(second)[9]).toBe('0');
  expect(Number(values(first)[8])).toBeGreaterThan(0);
  expect(values(second)[8]).toBe('0');
});

test('Both allocates only floor cost to the child, excluding pallet cost', () => {
  const drafts = pair();
  drafts[0].row.ConfigurationRequest = 'Both';
  drafts[0].row.ShipmentCostInfo = {FloorLoadUSDPerMT: '100'};
  drafts[1].row.ApplicableNetWeightGrams = '150';
  const scenario = buildTCBAnalysis(drafts)[0];
  expect(scenario.columns.map(c => c.id)).toEqual([11]);
  expect(values(scenario.columns[0])[3]).toBe('0.015');
  const cartonBefore = finalBoxDisplay(scenario.columns[0].finalBox!.FOB.usd.value!, 'USD');
  drafts[0].row.PalletPricingJSON = {UnitUSDPrice: '99999'};
  expect(finalBoxDisplay(buildTCBAnalysis(drafts)[0].columns[0].finalBox!.FOB.usd.value!, 'USD')).toBe(cartonBefore);
  expect(values(buildTCBAnalysis(drafts)[0].columns[0])[3]).toBe('0.015');
  expect(scenario.columns[0].cells[10].value).not.toBeNull();
});

test('Analysis uses response palletization rather than stale manual cost', () => {
  const d = draft();
  d.row.PalletPricingJSON = JSON.stringify({UnitUSDPrice: '15.5'});
  expect(values(buildTCBAnalysis([d])[0].columns[0])[3]).toBe('0.0155');
  d.row.PalletPricingJSON = null;
  expect(buildTCBAnalysis([d])[0].columns[0].cells[3].value).toBeNull();
  d.row.PalletPricingJSON = JSON.stringify({UnitUSDPrice: '0'});
  expect(values(buildTCBAnalysis([d])[0].columns[0])[3]).toBe('0');
});

test('customer clearance is per container and zero overrides historical pallet values', () => {
  const d = draft();
  d.row.UnitsPerPallet = '100';
  d.row.ShipmentCostInfo = {
    ImportClearanceCustomerPerContainer: '150',
    ImportClearanceCustomerPerPallet: '900',
    ImportClearanceUSDPerContainer: '700'
  };
  expect(values(buildTCBAnalysis([d])[0].columns[0])[14]).toBe('0.1');
  d.row.ShipmentCostInfo = {ImportClearanceCustomerPerContainer: '0', ImportClearanceCustomerPerPallet: '900'};
  expect(values(buildTCBAnalysis([d])[0].columns[0])[14]).toBe('0');
});

test('destination and design customer amounts convert once, preserve legacy USD and require FX', () => {
  const d = draft();
  d.row.ShipmentCostInfo = {
    InitialDesignCustomer: '300',
    PortToWHCustomerPerContainer: '150',
    WHCostCustomerPerPallet: '30'
  };
  let column = buildTCBAnalysis([d])[0].columns[0];
  expect(values(column)[5]).toBe('0.4');
  expect(values(column)[15]).toBe('0.1');
  expect(values(column)[16]).toBe('0.02');
  d.row.ExchangeRateCustomerCurrencyPerUSD = null;
  column = buildTCBAnalysis([d])[0].columns[0];
  for (const index of [5, 15, 16]) expect(column.cells[index].value).toBeNull();
  d.row.ShipmentCostInfo = {InitialDesignUSD: '300', PortToWHUSDPerContainer: '150', WHCostUSDPerPallet: '30'};
  column = buildTCBAnalysis([d])[0].columns[0];
  expect(values(column)[5]).toBe('0.6');
  expect(values(column)[15]).toBe('0.15');
  expect(values(column)[16]).toBe('0.03');
  d.row.CustomerCurrencyCode = 'USD';
  d.row.ShipmentCostInfo = {
    InitialDesignCustomer: '300',
    PortToWHCustomerPerContainer: '0',
    WHCostCustomerPerPallet: '0',
    PortToWHUSDPerContainer: '900',
    WHCostUSDPerPallet: '900'
  };
  column = buildTCBAnalysis([d])[0].columns[0];
  expect(values(column)[5]).toBe('0.6');
  expect(values(column)[15]).toBe('0');
  expect(values(column)[16]).toBe('0');
  d.row.CustomerCurrencyCode = 'VND';
  d.row.ExchangeRateVNDPerUSD = '25000';
  d.row.ShipmentCostInfo = {
    InitialDesignCustomer: '25000',
    PortToWHCustomerPerContainer: '25000',
    WHCostCustomerPerPallet: '25000'
  };
  column = buildTCBAnalysis([d])[0].columns[0];
  expect(values(column)[5]).toBe('0.002');
  expect(values(column)[15]).toBe('0.001');
  expect(values(column)[16]).toBe('0.001');
});

test('days, USD-per-lb margin and customer clearance use exact revised units', () => {
  const d = draft();
  d.row.ShipmentCostInfo = {
    InterestPct: '12',
    InterestDays: 30,
    MarginMode: 'USDPerLb',
    MarginUSDPerLb: '.5',
    ImportClearanceCustomerPerPallet: '150',
    PaymentTermDays: 999
  };
  const actual = values(buildTCBAnalysis([d])[0].columns[0]);
  expect(actual[8]).toBe('0.02432222');
  expect(actual[9]).toBe('0.5');
  expect(actual[14]).toBe('0.1');
  d.row.ShipmentCostInfo = {...(d.row.ShipmentCostInfo as object), PaymentTermDays: 0};
  expect(values(buildTCBAnalysis([d])[0].columns[0])).toEqual(actual);
});

test('standalone products use their own costs and Mix parents without children remain excluded', () => {
  const scenarios = buildTCBAnalysis([draft()]);
  expect(scenarios).toHaveLength(1);
  expect(scenarios[0].columns.map(c => c.id)).toEqual([1]);
  expect(values(scenarios[0].columns[0]).slice(0, 12)).toEqual([
    '2.22222222',
    '0.2',
    '0',
    '0.01',
    '0.5',
    '0.2',
    '0.1',
    '0.2',
    '0.34322222',
    '0.37754444',
    '4.15298889',
    '6.22948333'
  ]);
  expect(buildTCBAnalysis([draft(10, {mix: true})])).toEqual([]);
});

test('grade Process Loss mode never applies the historical overall loss again', () => {
  const d = draft();
  d.costingInputs.ProcessLosses = [];
  d.costingInputs.LossProductPct = '50';
  d.formula = 'L1';
  expect(values(buildTCBAnalysis([d])[0].columns[0])[0]).toBe('2');
});
test('missing input or zero denominator never fabricates a complete FOB', () => {
  const drafts = pair(),
    [root, child] = drafts;
  root.row.EstPctAwarded = '0';
  let col = buildTCBAnalysis(drafts)[0].columns[0];
  expect(col.cells[5].value).toBeNull();
  expect(col.cells[10].value).toBeNull();
  root.row.ShipmentCostInfo = {};
  root.costingInputs.PalletUSDPerEA = null;
  col = buildTCBAnalysis(drafts)[0].columns[0];
  expect(col.cells[3].value).toBeNull();
  root.row.ConfigurationRequest = 'Floor load';
  col = buildTCBAnalysis(drafts)[0].columns[0];
  expect(col.cells[3].value?.n).toBe(0n);
  child.row.ResponseLayerCount = null;
  col = buildTCBAnalysis(drafts)[0].columns[0];
  expect(col.cells[1].value).toBeNull();
  expect(col.cells[10].value).toBeNull();
});
test('each child and Mix parent packaging layer uses its own yield before allocation', () => {
  const root = draft(10, {
      mix: true,
      steps: [
        {ProcessType: 'MixPrimaryPackaging', Sequence: 1, LossPct: '10'},
        {ProcessType: 'MixSecondaryPackaging', Sequence: 1, LossPct: '20'},
        {ProcessType: 'MixTertiaryPackaging', Sequence: 1, LossPct: '50'}
      ]
    }),
    child = draft(11),
    other = draft(12);
  root.layers = 3;
  root.row.ResponseLayerCount = 3;
  root.row.UnitsPerTertiary = 5;
  root.row.TertiaryPricePerUnit = 5;
  root.row.TertiaryPriceCurrencyCode = 'USD';
  root.row.ProductMixSnapshot = {
    items: [
      {ProductID: 11, UnitQuantity: 2},
      {ProductID: 12, UnitQuantity: 1}
    ]
  };
  for (const d of [child, other]) d.row.ParentItemID = 10;
  child.layers = 3;
  child.row.ResponseLayerCount = 3;
  child.row.UnitsPerTertiary = 5;
  child.row.TertiaryPricePerUnit = 5;
  child.row.TertiaryPriceCurrencyCode = 'USD';
  child.steps.push(
    {ProcessType: 'PrimaryPackaging', Sequence: 1, LossPct: '10'},
    {ProcessType: 'SecondaryPackaging', Sequence: 1, LossPct: '20'},
    {ProcessType: 'TertiaryPackaging', Sequence: 1, LossPct: '50'}
  );
  const [a, b] = buildTCBAnalysis([root, child, other])[0].columns;
  expect(values(a)[1]).toBe('0.43611111');
  expect(values(b)[1]).toBe('0.2');
  expect(values(a)[2]).toBe('0.14537037');
  expect(values(b)[2]).toBe('0.14537037');
  expect(a.cells[10].value).not.toBeNull();
  const previousFOB = values(a)[10];
  child.steps[1].LossPct = '0';
  expect(values(buildTCBAnalysis([root, child, other])[0].columns[0])[10]).not.toBe(previousFOB);
});
test('standalone layer loss handles zero and refuses zero yield or invalid ratios', () => {
  const d = draft();
  d.steps.push({ProcessType: 'PrimaryPackaging', Sequence: 1, LossPct: '0'});
  expect(values(buildTCBAnalysis([d])[0].columns[0])[1]).toBe('0.2');
  for (const ratio of ['100', '101', '-1', 'invalid']) {
    d.steps[1].LossPct = ratio;
    const col = buildTCBAnalysis([d])[0].columns[0];
    expect(col.cells[1].value).toBeNull();
    expect(col.cells[10].value).toBeNull();
  }
});
test('destination costs and shared fee gross-up produce CFR and DDP without double counting', () => {
  const d = draft();
  d.row.ShipmentCostInfo = {
    ...(d.row.ShipmentCostInfo as object),
    FreightUSDPerContainer: '1000',
    DutyPct: '10',
    ImportClearanceUSDPerContainer: '100',
    PortToWHUSDPerContainer: '200',
    WHCostUSDPerPallet: '300',
    OverageShortageDamagePct: '5',
    WHToCoManWHUSDPerPallet: '400',
    CoManOverheadUSDPerPallet: '500',
    FreightToCustomerUSDPerPallet: '600',
    SpoilageAllowancePct: '2',
    PaymentTermPct: '3',
    CoManFeePct: '4',
    BrokerFeePct: '1'
  };
  const col = buildTCBAnalysis([d])[0].columns[0],
    actual = values(col).map(Number);
  const base = 8.081702166666667,
    gross = base / 0.9;
  const expected = [
    1,
    0.515298888888889,
    0.1,
    0.2,
    0.3,
    0.313414388888889,
    0.4,
    0.5,
    0.6,
    gross * 0.02,
    gross * 0.03,
    gross * 0.04,
    gross * 0.01,
    5.152988888888889,
    gross,
    gross * 1.5
  ];
  expected.forEach((value, i) => expect(actual[i + 12]).toBeCloseTo(value, 7));
  d.row.ConfigurationRequest = 'Floor load';
  d.row.ContainerLoadResults = {'20DC': {CalculatedCartonsPerContainer: 200}};
  expect(values(buildTCBAnalysis([d])[0].columns[0])[12]).toBe('0.5');
  expect(values(buildTCBAnalysis([d])[0].columns[0])[16]).toBe('0.3');
  d.row.CustomerCurrencyCode = 'USD';
  const usd = values(buildTCBAnalysis([d])[0].columns[0]);
  expect(usd[27]).toBe(usd[26]);
  d.row.CustomerCurrencyCode = 'VND';
  d.row.ExchangeRateVNDPerUSD = '25000';
  const vnd = values(buildTCBAnalysis([d])[0].columns[0]).map(Number);
  expect(vnd[27] / 25000).toBeCloseTo(vnd[26], 7);
});
test('Mix logistics allocate equally per smallest child unit and invalid fees cannot create DDP', () => {
  const root = draft(10, {mix: true}),
    a = draft(11),
    b = draft(12);
  root.row.ProductMixSnapshot = {
    items: [
      {ProductID: 11, UnitQuantity: 2},
      {ProductID: 12, UnitQuantity: 1}
    ]
  };
  for (const child of [a, b]) child.row.ParentItemID = 10;
  root.row.ShipmentCostInfo = {
    FreightUSDPerContainer: '300',
    WHCostUSDPerPallet: '600',
    SpoilageAllowancePct: '50',
    PaymentTermPct: '50'
  };
  const [first, second] = buildTCBAnalysis([root, a, b])[0].columns;
  for (const column of [first, second]) {
    expect(values(column)[12]).toBe('0.1');
    expect(values(column)[16]).toBe('0.2');
    expect(column.cells[25].value).not.toBeNull();
    expect(column.cells[26].value).toBeNull();
    expect(column.cells[21].issues.join(' ')).toContain('less than 100%');
  }
  root.row.ConfigurationRequest = 'Both';
  const deferred = buildTCBAnalysis([root, a, b])[0].columns[0];
  expect(deferred.cells[12].value).not.toBeNull();
  expect(deferred.cells[26].value).toBeNull();
});
test('custom loss formulas require current server result and use unrounded percentages', () => {
  const d = draft(11, {formula: 'L1'});
  d.steps[0].LossPct = '20';
  const drafts = pair(d);
  expect(buildTCBAnalysis(drafts)[0].columns[0].cells[0].value).toBeNull();
  expect(values(buildTCBAnalysis(drafts, {11: '20'})[0].columns[0])[0]).toBe('2.5');
});
test('VND and USD conversion use Opportunity rates and missing FX is incomplete', () => {
  const drafts = pair(),
    d = drafts[0];
  d.row.CustomerCurrencyCode = 'VND';
  d.row.ExchangeRateVNDPerUSD = '25000';
  expect(values(buildTCBAnalysis(drafts)[0].columns[0])[11]).toBe('103824.72222222');
  d.row.ExchangeRateVNDPerUSD = null;
  expect(buildTCBAnalysis(drafts)[0].columns[0].cells[11].value).toBeNull();
  d.row.CustomerCurrencyCode = 'USD';
  expect(values(buildTCBAnalysis(drafts)[0].columns[0])[11]).toBe('4.15298889');
});
test('tertiary normalization uses the selected container only, not separate tables', () => {
  const d = draft(11);
  d.row.ResponseLayerCount = 3;
  d.layers = 3;
  d.row.UnitsPerTertiary = 5;
  d.row.TertiaryPricePerUnit = 5;
  d.row.TertiaryPriceCurrencyCode = 'USD';
  const drafts = pair(d),
    root = drafts[0];
  root.row.ContainerLoadProfiles = {'20DC': {CartonsPerContainerFloor: 200}, '40DC': {CartonsPerContainerFloor: 400}};
  root.row.ContainerLoadResults = {
    '20DC': {CalculatedCartonsPerContainer: 100},
    '40DC': {CalculatedCartonsPerContainer: 300}
  };
  let scenarios = buildTCBAnalysis(drafts);
  expect(scenarios).toHaveLength(1);
  expect(values(scenarios[0].columns[0])[1]).toBe('0.3');
  expect(values(scenarios[0].columns[0])[7]).toBe('0.04');
  root.row.ContainerRequest = '40DC';
  scenarios = buildTCBAnalysis(drafts);
  expect(scenarios).toHaveLength(1);
  expect(values(scenarios[0].columns[0])[7]).toBe('0.01333333');
});
test('partial captured Mix compositions do not allocate parent costs across visible children only', () => {
  const root = draft(10, {mix: true}),
    a = draft(11);
  a.row.ParentItemID = 10;
  root.row.ProductMixSnapshot = {
    items: [
      {ProductID: 11, UnitQuantity: 2},
      {ProductID: 12, UnitQuantity: 1}
    ]
  };
  const [child] = buildTCBAnalysis([root, a])[0].columns;
  expect(child.cells[2].value).toBeNull();
  expect(child.cells[10].value).toBeNull();
});

test('product loss uses inverse yield and rejects a zero surviving yield', () => {
  const d = draft();
  d.row.WeightGrams = '400';
  d.selections = [{Path: '0/1', DirectUSDPerLb: '4.40674'}];
  d.steps[0].LossPct = '2.54';
  expect(values(buildTCBAnalysis([d])[0].columns[0])[0]).toBe('3.98735838');
  d.steps[0].LossPct = '100';
  expect(buildTCBAnalysis([d])[0].columns[0].cells[0].value).toBeNull();
  expect(buildTCBAnalysis([d])[0].columns[0].cells[10].value).toBeNull();
  d.steps[0].LossPct = '0';
  expect(values(buildTCBAnalysis([d])[0].columns[0])[0]).toBe('3.88607948');
});
test('Sales container wins over response selection, saved plan and response family', () => {
  const d = draft();
  d.row.ContainerRequest = '40DC';
  d.row.ResponseContainerFamily = '20DC';
  d.row.ShipmentCostInfo = {FobbingUSDPerContainer: '700', ContainerSizeFT: '40FT'};
  d.row.UnitsPerCarton = '6';
  d.row.ContainerLoadResults = {
    '20DC': {CalculatedCartonsPerContainer: 2000},
    '40DC': {CalculatedCartonsPerContainer: 4000}
  };
  d.row.LoadPlanJSON = {ID: 196, Code: '20DC', Inputs: {}, Result: {}};
  d.row.PackingConfiguration = 'Floor load';
  const scenario = buildTCBAnalysis([d])[0];
  expect(scenario.label).toBe('40DC');
  expect(values(scenario.columns[0])[7]).toBe('0.02916667');
  expect(values(scenario.columns[0])[3]).toBe('0.01');
  d.row.ContainerRequest = '20DC';
  expect(values(buildTCBAnalysis([d])[0].columns[0])[7]).toBe('0.05833333');
});
test('missing Sales choice or missing matching capacity never borrows another response option', () => {
  const d = draft();
  d.row.ContainerRequest = 'Dry';
  d.row.LoadPlanJSON = {ID: 196, Code: '20DC', Inputs: {}, Result: {}};
  expect(buildTCBAnalysis([d])[0].columns[0].cells[7].value).toBeNull();
  d.row.ContainerRequest = '40DC';
  expect(buildTCBAnalysis([d])[0].label).toBe('40DC');
  expect(buildTCBAnalysis([d])[0].columns[0].cells[7].value).toBeNull();
});

test('three child layers plus one shared Quaternary apply each loss once', () => {
  const parent = draft(10, {
    mix: true,
    layers: 1,
    steps: [{ProcessType: 'MixPrimaryPackaging', Sequence: 1, LossPct: '4'}]
  });
  const a = draft(11, {
      layers: 3,
      steps: [
        {ProcessType: 'PrimaryPackaging', Sequence: 1, LossPct: '1'},
        {ProcessType: 'SecondaryPackaging', Sequence: 1, LossPct: '2'},
        {ProcessType: 'TertiaryPackaging', Sequence: 1, LossPct: '3'}
      ]
    }),
    b = draft(12, {layers: 1, steps: []});
  Object.assign(parent.row, {
    ResponseLayerCount: 1,
    PackagingLayerStart: 4,
    PrimaryPricePerUnit: '2',
    PrimaryPriceCurrencyCode: 'USD',
    ProductMixSnapshot: {
      items: [
        {ProductID: 11, UnitQuantity: 6},
        {ProductID: 12, UnitQuantity: 10}
      ]
    }
  });
  Object.assign(a.row, {
    ParentItemID: 10,
    MixUnitQuantity: 6,
    ResponseLayerCount: 3,
    UnitsPerCarton: 3,
    UnitsPerTertiary: 2,
    PrimaryPricePerUnit: '.1',
    SecondaryPricePerUnit: '.6',
    TertiaryPricePerUnit: '1.2',
    TertiaryPriceCurrencyCode: 'USD'
  });
  Object.assign(b.row, {ParentItemID: 10, MixUnitQuantity: 10, ResponseLayerCount: 1});
  let [scenario] = buildTCBAnalysis([parent, a, b]);
  expect(values(scenario.columns[0])[1]).toBe('0.5112773');
  for (const column of scenario.columns) expect(values(column)[2]).toBe('0.13020833');
  a.steps[2].LossPct = '0';
  [scenario] = buildTCBAnalysis([parent, a, b]);
  expect(values(scenario.columns[0])[1]).toBe('0.50509173');
  for (const column of scenario.columns) expect(values(column)[2]).toBe('0.13020833');
  parent.steps[0].LossPct = '0';
  [scenario] = buildTCBAnalysis([parent, a, b]);
  for (const column of scenario.columns) expect(values(column)[2]).toBe('0.125');
});
