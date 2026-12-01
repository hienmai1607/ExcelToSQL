import {test, expect, type Page} from '@playwright/test';
import {flattenDetails, detailsFromFlat, finalProcessRows, type RecipeDetails} from '../src/recipe-levels';
import {type RecipeLine} from '../src/npd-model';
const raw: RecipeLine = {
  Kind: 'Raw',
  GradePath: '0/1',
  IngredientID: null,
  RatioPct: '100',
  LossPct: '0',
  PriceID: null
};
const level = (
  ProcessName: string,
  BaseRatioPct: string,
  Ingredients: {IngredientID: number; RatioPct: string}[] = []
) => ({ProcessName, OutputName: '', BaseRatioPct, Ingredients});
test('repeated oil is flattened across levels and nut blend weights', () => {
  const details: RecipeDetails = {
    Version: 1,
    Nuts: [
      {
        GradePath: '0/1',
        BlendRatioPct: '40',
        Levels: [
          level('Oil roast', '96', [{IngredientID: 1, RatioPct: '4'}]),
          level('Seasoning', '94', [
            {IngredientID: 1, RatioPct: '3'},
            {IngredientID: 2, RatioPct: '3'}
          ])
        ]
      },
      {GradePath: '0/2', BlendRatioPct: '40', Levels: [level('Dry roast', '100')]},
      {GradePath: '0/3', BlendRatioPct: '20', Levels: [level('Dry roast', '100')]}
    ]
  };
  const full = flattenDetails(details, []);
  expect(full.map(r => r.RatioPct)).toEqual(['36.096000', '40.000000', '20.000000', '2.704000', '1.200000']);
  expect(full.filter(r => r.IngredientID === 1)).toHaveLength(1);
});
test('existing flat recipe can initialize levels without changing ingredient totals', () => {
  const lines: RecipeLine[] = [
    {...raw, RatioPct: '57'},
    {...raw, GradePath: '0/2', RatioPct: '38'},
    {...raw, Kind: 'Seasoning', GradePath: null, IngredientID: 1, RatioPct: '5'}
  ];
  expect(flattenDetails(detailsFromFlat(lines), lines).map(r => Number(r.RatioPct))).toEqual([57, 38, 5]);
});
async function setup(page: Page, mixed = false, options: {defaults?: any[]; manager?: boolean; saved?: any[]} = {}) {
  const writes: any[] = [],
    defaults = options.defaults ?? [];
  let lines = mixed
    ? [
        {...raw, RatioPct: '40'},
        {...raw, GradePath: '0/2', RatioPct: '40'},
        {...raw, GradePath: '0/3', RatioPct: '20'}
      ]
    : [raw];
  let details: RecipeDetails | undefined;
  const row = {
    ID: 21,
    RowVersion: 'AAAAAAAAAAE=',
    SheetNumber: 'RCP-LEVELS',
    RequestNumber: 'RRQ-1',
    Revision: 1,
    RequestItemID: 11,
    Status: 'Draft',
    ApprovalStatus: 'Draft',
    PICUserID: 2,
    PIC: 'npd.member',
    IsOpen: true,
    IsLinked: true,
    WeightGrams: 200,
    AnnualUnit: 100000,
    EstPctAwarded: 50,
    ExchangeRateVNDPerUSD: '26500',
    GradeSnapshot: JSON.stringify({
      items: (mixed ? ['Cashews', 'Almonds', 'Macadamias'] : ['Cashews']).map((Grade, i) => ({
        ParentID: '0',
        ID: i + 1,
        RawGradeID: 42 + i,
        Grade,
        RatioPct: mixed ? [40, 40, 20][i] : 100
      }))
    }),
    ProductCode: 'PRD-1',
    ProductName: 'Cashews'
  };
  const calc = (list = lines) => ({
    RecipeDetails: details,
    Lines: list.map(r => ({
      ...r,
      BufferRatio: r.RatioPct,
      TotalQtyMT: Number(r.RatioPct) / 10,
      Candidates: [],
      USDPerKg: r.DirectPricePerKg ?? '0'
    })),
    Issues: [],
    Warnings: [],
    RatioTotal: list.reduce((sum, r) => sum + Number(r.RatioPct), 0),
    SeasoningRatio: list.filter(r => r.Kind === 'Seasoning').reduce((sum, r) => sum + Number(r.RatioPct), 0),
    LossWeightBasis: 'Recipe',
    SeasoningLossPct: 0
  });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname,
      body = route.request().method() === 'GET' ? null : route.request().postDataJSON();
    let result: unknown = {rows: [], total: 0};
    if (path.endsWith('/session'))
      result = {
        username: 'npd.member',
        user_id: 2,
        is_admin: false,
        scopes: [options.manager ? 'NPDManager' : 'NPD'],
        permissions: {
          'recipe-sheets': 'edit',
          'recipe-requests': 'display',
          ingredients: 'edit',
          'ingredient-prices': 'edit'
        }
      };
    else if (path.endsWith('/preferences')) result = {settings: {}, version: 0};
    else if (path === '/api/npd/lookups')
      result = {
        units: [],
        currencies: [],
        vendors: [],
        members: [],
        ingredients: [
          {
            ID: 1,
            IngredientCode: 'ING-OIL',
            Description: 'Sunflower oil',
            GradeNature: 'Refined',
            Origin: 'Vietnam',
            Status: 'Active'
          },
          {ID: 2, IngredientCode: 'ING-SALT', Description: 'Salt', Status: 'Active'}
        ],
        processTypes: [
          {ID: 7, ProcessType: 'Oil Roasting', Status: 'Active'},
          {ID: 8, ProcessType: 'Seasoning', Status: 'Active'},
          {ID: 9, ProcessType: 'Retired', Status: 'Block'},
          {ID: 10, ProcessType: 'Sorting', LossPct: '0.30', Status: 'Active'}
        ],
        defaultRecipes: defaults,
        canSaveDefaultRecipes: !!options.manager,
        lossDefaults: [
          {RawGradeID: 43, ProcessTypeID: 7, LossPct: '9'},
          {RawGradeID: 42, ProcessTypeID: 7, LossPct: '5'},
          {RawGradeID: null, ProcessTypeID: 7, LossPct: '1'},
          {RawGradeID: null, ProcessTypeID: 8, LossPct: '2'}
        ]
      };
    else if (path.startsWith('/api/npd/process-types/') && body) {
      const id = Number(path.split('/')[4]);
      options.saved?.push({id, body});
      const recipe = {
        ID: 90 + id,
        ProcessTypeID: id,
        RawGradeID: body.RawGradeID,
        RowVersion: 'AAAAAAAAAAk=',
        SavedBy: 'npd.manager',
        Items: body.Items
      };
      const at = defaults.findIndex(r => r.ProcessTypeID === id && (r.RawGradeID ?? null) === body.RawGradeID);
      if (at >= 0) defaults[at] = recipe;
      else defaults.push(recipe);
      result = {recipe};
    } else if (path === '/api/npd/sheets') result = {rows: [row], total: 1};
    else if (path === '/api/npd/sheets/21' && !body) result = {row, lines, calculation: calc()};
    else if (path.startsWith('/api/npd/sheets/21') && body) {
      details = body.RecipeDetails ?? details;
      const next = details ? flattenDetails(details, body.Lines) : body.Lines;
      result = {row, lines: next, calculation: calc(next)};
      if (path === '/api/npd/sheets/21') {
        writes.push(body);
        lines = next;
      }
    }
    return route.fulfill({json: result});
  });
  await page.goto('./');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.getByRole('navigation').getByRole('button', {name: 'Recipe Sheets', exact: true}).click();
  await page.getByRole('button', {name: 'RCP-LEVELS', exact: true}).click();
  return writes;
}
test('Details levels feed a read-only Full ratio with shared ingredient pricing and reopen intact', async ({
  page
}, info) => {
  const writes = await setup(page),
    sheet = page.getByRole('dialog', {name: 'RCP-LEVELS', exact: true});
  await sheet.getByRole('tab', {name: 'Details', exact: true}).click();
  await expect(sheet.getByLabel('Nut recipe', {exact: true})).toBeVisible();
  await expect(sheet.getByLabel('Process type 0/1 Level 1', {exact: true})).toHaveValue('');
  await expect(sheet.getByRole('button', {name: 'Remove nut from sheet', exact: true})).toHaveCount(0);
  await sheet.getByLabel('Output name 0/1 Level 1', {exact: true}).fill('Oil roasted Cashews');
  await sheet.getByRole('button', {name: 'Add ingredient', exact: true}).click();
  await sheet.getByLabel('Ingredient 0/1 Level 1 line 2', {exact: true}).selectOption('1');
  await sheet.getByLabel('Ingredient ratio 0/1 Level 1 line 2', {exact: true}).fill('4');
  // Line 1 absorbs ingredient changes so the level totals 100%.
  await expect(sheet.getByLabel('Base ratio 0/1 Level 1', {exact: true})).toHaveText('96.00');
  await expect(
    sheet.locator('.recipe-level-card > header').getByRole('button', {name: 'Add level', exact: true})
  ).toHaveCount(1);
  await sheet.getByRole('button', {name: 'Add level', exact: true}).click();
  await expect(
    sheet.locator('.recipe-level-card').first().getByRole('button', {name: 'Add level', exact: true})
  ).toHaveCount(0);
  await expect(
    sheet.locator('.recipe-level-card').last().getByRole('button', {name: 'Add level', exact: true})
  ).toHaveCount(1);
  await sheet.getByLabel('Output name 0/1 Level 2', {exact: true}).fill('Seasoned Cashews');
  // Sections use their table to scope the second level?s ingredient control.
  await expect(
    sheet
      .getByRole('table', {name: 'Cashews Level 2 ingredients', exact: true})
      .getByText('Oil roasted Cashews', {exact: false})
  ).toBeVisible();
  await sheet.locator('.recipe-level-card').nth(1).getByRole('button', {name: 'Add ingredient', exact: true}).click();
  await sheet.getByLabel('Ingredient 0/1 Level 2 line 2', {exact: true}).selectOption('1');
  await sheet.getByLabel('Ingredient ratio 0/1 Level 2 line 2', {exact: true}).fill('3');
  for (const width of [1920, 1366]) {
    await page.setViewportSize({width, height: 1000});
    expect(await sheet.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
    expect(
      await sheet
        .locator('.recipe-level-card')
        .evaluateAll(cards =>
          cards.every(card =>
            Array.from(card.querySelectorAll('input,select,button')).every(
              control => control.getBoundingClientRect().right <= card.getBoundingClientRect().right + 1
            )
          )
        )
    ).toBe(true);
  }
  await sheet.screenshot({path: info.outputPath('recipe-details.png')});
  await expect(sheet.getByRole('columnheader', {name: 'Ingredient Code', exact: true})).toHaveCount(2);
  await expect(sheet.getByRole('cell', {name: 'ING-OIL', exact: true})).toHaveCount(2);
  await sheet.getByRole('tab', {name: 'Full view', exact: true}).click();
  await expect(sheet.getByPlaceholder('Manual ingredient description')).toHaveCount(0);
  await expect(sheet.getByRole('table', {name: 'Recipe ingredients', exact: true}).locator('tbody tr')).toHaveCount(2);
  await expect(sheet.getByLabel('Ratio line 1', {exact: true})).toHaveText('93.12');
  await expect(sheet.getByLabel('Ratio line 2', {exact: true})).toHaveText('6.88');
  await expect(sheet.getByRole('button', {name: 'Add seasoning ingredient', exact: true})).toHaveCount(0);
  // Pricing refreshes automatically after edits; without a master quote the line becomes a Direct price.
  await expect(sheet.locator('input[aria-label="Price (USD/KG) line 2"]')).toBeVisible();
  await sheet.getByLabel('Price (USD/KG) line 2', {exact: true}).fill('2');
  await sheet.getByRole('button', {name: 'Save sheet', exact: true}).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].RecipeDetails.Nuts[0].Levels).toHaveLength(2);
  expect(writes[0].Lines.filter((r: RecipeLine) => r.IngredientID === 1)).toHaveLength(1);
  await sheet
    .getByRole('button', {name: /^Close /})
    .first()
    .click();
  await page.getByRole('button', {name: 'RCP-LEVELS', exact: true}).click();
  await sheet.getByRole('tab', {name: 'Details', exact: true}).click();
  await expect(sheet.getByLabel('Output name 0/1 Level 1', {exact: true})).toHaveValue('Oil roasted Cashews');
});

test('nut dropdown preserves separate outputs and keeps nut information inline', async ({page}) => {
  await setup(page, true);
  const sheet = page.getByRole('dialog', {name: 'RCP-LEVELS', exact: true});
  await sheet.getByRole('tab', {name: 'Details', exact: true}).click();
  const picker = sheet.getByLabel('Nut recipe', {exact: true});
  await expect(picker.locator('option')).toHaveCount(3);
  await sheet.getByLabel('Output name 0/1 Level 1', {exact: true}).fill('Roasted Cashews');
  await picker.selectOption('0/2');
  await expect(sheet.getByLabel('Nut blend ratio 0/2', {exact: true})).toHaveValue('40.00');
  await sheet.getByLabel('Output name 0/2 Level 1', {exact: true}).fill('Roasted Almonds');
  await picker.selectOption('0/1');
  await expect(sheet.getByLabel('Output name 0/1 Level 1', {exact: true})).toHaveValue('Roasted Cashews');
  for (const width of [1920, 1366]) {
    await page.setViewportSize({width, height: 1000});
    expect(
      await sheet.locator('.recipe-nut-heading').evaluate(e => {
        const controls = Array.from(e.querySelectorAll('select,input'));
        return Math.abs(controls[0].getBoundingClientRect().top - controls[1].getBoundingClientRect().top) < 2;
      })
    ).toBe(true);
    expect(
      await sheet
        .locator('.recipe-level-card tbody tr')
        .first()
        .evaluate(e => e.getBoundingClientRect().height)
    ).toBeLessThan(50);
  }
});

test('level process losses compound through later levels in Full view', () => {
  const lvl = (BaseRatioPct: string, LossPct: string, Ingredients: {IngredientID: number; RatioPct: string}[]) => ({
    ProcessName: '',
    ProcessTypeID: null,
    LossPct,
    OutputName: '',
    BaseRatioPct,
    Ingredients
  });
  const full = flattenDetails(
    {
      Version: 1,
      Nuts: [
        {
          GradePath: '0/1',
          BlendRatioPct: '100',
          Levels: [
            lvl('90', '5', [{IngredientID: 1, RatioPct: '10'}]),
            lvl('95', '2', [{IngredientID: 2, RatioPct: '5'}])
          ]
        }
      ]
    },
    [{...raw, Kind: 'Seasoning', GradePath: null, IngredientID: 2, BufferRatioPct: '6'}]
  );
  expect(full.map(r => [r.RatioPct, r.LossPct])).toEqual([
    ['85.500000', '6.900000'],
    ['9.500000', '6.900000'],
    ['5.000000', '2.000000']
  ]);
  expect(full[2].BufferRatioPct).toBe('6');
});
test('Process Type applies its Loss default and Full view buffers can be overridden and reset', async ({
  page
}, info) => {
  const writes = await setup(page),
    sheet = page.getByRole('dialog', {name: 'RCP-LEVELS', exact: true});
  await sheet.getByRole('tab', {name: 'Details', exact: true}).click();
  const type = sheet.getByLabel('Process type 0/1 Level 1', {exact: true});
  await expect(type.locator('option')).toHaveText(['No process', 'Oil Roasting', 'Seasoning', 'Sorting']);
  // Exact nut grade default wins over All grades and other grades.
  await type.selectOption('7');
  await expect(sheet.getByLabel('Process loss 0/1 Level 1', {exact: true})).toHaveValue('5.00');
  await sheet.getByRole('button', {name: 'Add ingredient', exact: true}).click();
  await sheet.getByLabel('Ingredient 0/1 Level 1 line 2', {exact: true}).selectOption('1');
  await sheet.getByLabel('Ingredient ratio 0/1 Level 1 line 2', {exact: true}).fill('10');
  await sheet.getByRole('button', {name: 'Add level', exact: true}).click();
  await sheet.getByLabel('Process type 0/1 Level 2', {exact: true}).selectOption('8');
  await expect(sheet.getByLabel('Process loss 0/1 Level 2', {exact: true})).toHaveValue('2.00');
  await sheet.getByLabel('Process loss 0/1 Level 2', {exact: true}).fill('0');
  const header = await sheet
    .locator('.recipe-level-card > header')
    .first()
    .evaluate(e => {
      const box = (s: string) => e.querySelector(s)!.getBoundingClientRect();
      return {
        output: box('input[aria-label^="Output name"]'),
        type: box('select'),
        loss: box('.recipe-level-loss input')
      };
    });
  expect(header.type.left).toBeGreaterThan(header.output.left);
  expect(header.loss.left).toBeGreaterThan(header.type.left);
  expect(Math.abs(header.type.top - header.loss.top)).toBeLessThan(4);
  await sheet.screenshot({path: info.outputPath('recipe-level-process.png')});
  await sheet.getByRole('tab', {name: 'Full view', exact: true}).click();
  await expect(sheet.getByLabel('Loss line 1', {exact: true})).toHaveText('5.00');
  await expect(sheet.getByLabel('Loss line 2', {exact: true})).toHaveText('5.00');
  await expect(sheet.getByLabel('Buffer ratio line 1', {exact: true})).toHaveValue('94.74');
  await sheet.getByLabel('Buffer ratio line 2', {exact: true}).fill('12');
  await expect(sheet.locator('td.npd-buffer-manual')).toHaveCount(1);
  await sheet.screenshot({path: info.outputPath('recipe-full-buffer.png')});
  await sheet.getByRole('button', {name: 'Save sheet', exact: true}).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].RecipeDetails.Nuts[0].Levels.map((l: any) => [l.ProcessTypeID, l.ProcessName, l.LossPct])).toEqual([
    [7, 'Oil Roasting', '5'],
    [8, 'Seasoning', '0']
  ]);
  expect(writes[0].Lines.find((r: RecipeLine) => r.IngredientID === 1).BufferRatioPct).toBe('12');
  await sheet.getByRole('button', {name: 'Reset buffer line 2', exact: true}).click();
  await expect(sheet.locator('td.npd-buffer-manual')).toHaveCount(0);
  await expect(sheet.getByLabel('Buffer ratio line 2', {exact: true})).toHaveValue('10.53');
});
test('line losses follow the level unless overridden; Line 1 overrides compound later material', () => {
  const lvl = (
    BaseRatioPct: string,
    LossPct: string,
    Ingredients: {IngredientID: number; RatioPct: string; LossPct?: string | null}[],
    BaseLossPct: string | null = null
  ) => ({ProcessName: '', ProcessTypeID: null, LossPct, BaseLossPct, OutputName: '', BaseRatioPct, Ingredients});
  // Same numbers as tests/python/process_default_recipe_contract.py.
  const own = flattenDetails(
    {
      Version: 1,
      Nuts: [
        {
          GradePath: '0/1',
          BlendRatioPct: '100',
          Levels: [lvl('90', '5', [{IngredientID: 7, RatioPct: '10', LossPct: '20'}])]
        }
      ]
    },
    []
  );
  expect(own.map(r => r.LossPct)).toEqual(['5.000000', '20.000000']);
  const chained = flattenDetails(
    {
      Version: 1,
      Nuts: [
        {
          GradePath: '0/1',
          BlendRatioPct: '100',
          Levels: [lvl('90', '10', [{IngredientID: 7, RatioPct: '10'}]), lvl('100', '0', [], '20')]
        }
      ]
    },
    []
  );
  expect(chained.map(r => r.LossPct)).toEqual(['28.000000', '28.000000']);
});
test('Details shows a Loss column per line that follows the level until edited, with highlight and reset', async ({
  page
}, info) => {
  const writes = await setup(page),
    sheet = page.getByRole('dialog', {name: 'RCP-LEVELS', exact: true});
  await sheet.getByRole('tab', {name: 'Details', exact: true}).click();
  const table = sheet.getByRole('table', {name: 'Cashews Level 1 ingredients', exact: true});
  await expect(table.getByRole('columnheader', {name: 'Loss (%)', exact: true})).toBeVisible();
  await sheet.getByLabel('Process type 0/1 Level 1', {exact: true}).selectOption('7');
  await sheet.getByRole('button', {name: 'Add ingredient', exact: true}).click();
  await sheet.getByLabel('Ingredient 0/1 Level 1 line 2', {exact: true}).selectOption('1');
  await sheet.getByLabel('Ingredient ratio 0/1 Level 1 line 2', {exact: true}).fill('10');
  const nutLoss = sheet.getByLabel('Line loss 0/1 Level 1 line 1', {exact: true}),
    oilLoss = sheet.getByLabel('Line loss 0/1 Level 1 line 2', {exact: true});
  await expect(nutLoss).toHaveValue('5.00');
  await expect(oilLoss).toHaveValue('5.00');
  await oilLoss.fill('20');
  await oilLoss.blur();
  await expect(table.locator('td.npd-buffer-manual')).toHaveCount(1);
  // The header Loss still drives lines that were not edited by hand.
  await sheet.getByLabel('Process loss 0/1 Level 1', {exact: true}).fill('8');
  await sheet.getByLabel('Process loss 0/1 Level 1', {exact: true}).blur();
  await expect(nutLoss).toHaveValue('8.00');
  await expect(oilLoss).toHaveValue('20.00');
  await sheet.screenshot({path: info.outputPath('recipe-line-loss.png')});
  await sheet.getByRole('button', {name: 'Save sheet', exact: true}).click();
  await expect.poll(() => writes.length).toBe(1);
  const level = writes[0].RecipeDetails.Nuts[0].Levels[0];
  expect([level.LossPct, level.BaseLossPct ?? null, level.Ingredients[0].LossPct]).toEqual(['8', null, '20']);
  await sheet.getByRole('button', {name: 'Reset Line loss 0/1 Level 1 line 2', exact: true}).click();
  await expect(oilLoss).toHaveValue('8.00');
  await expect(table.locator('td.npd-buffer-manual')).toHaveCount(0);
});
test('a Process Type without grade rows uses its own Process Type Master Loss %', async ({page}) => {
  await setup(page);
  const sheet = page.getByRole('dialog', {name: 'RCP-LEVELS', exact: true});
  await sheet.getByRole('tab', {name: 'Details', exact: true}).click();
  await sheet.getByLabel('Process type 0/1 Level 1', {exact: true}).selectOption('10');
  await expect(sheet.getByLabel('Process loss 0/1 Level 1', {exact: true})).toHaveValue('0.30');
});
const roastingDefault = {
  ID: 97,
  ProcessTypeID: 7,
  RawGradeID: null,
  GradeName: 'All grades',
  RowVersion: 'AAAAAAAAAAc=',
  SavedBy: 'npd.manager',
  Items: [
    {IngredientID: 1, RatioPct: '3'},
    {IngredientID: 2, RatioPct: '1.5'}
  ]
};
test('choosing a Process Type fills an empty level from its Default Recipe', async ({page}, info) => {
  await setup(page, false, {defaults: [roastingDefault]});
  const sheet = page.getByRole('dialog', {name: 'RCP-LEVELS', exact: true});
  await sheet.getByRole('tab', {name: 'Details', exact: true}).click();
  await sheet.getByLabel('Process type 0/1 Level 1', {exact: true}).selectOption('7');
  await expect(page.getByRole('dialog', {name: 'Apply default recipe', exact: true})).toHaveCount(0);
  await expect(sheet.getByLabel('Ingredient 0/1 Level 1 line 2', {exact: true})).toHaveValue('1');
  await expect(sheet.getByLabel('Ingredient ratio 0/1 Level 1 line 2', {exact: true})).toHaveValue('3.00');
  await expect(sheet.getByLabel('Ingredient 0/1 Level 1 line 3', {exact: true})).toHaveValue('2');
  await expect(sheet.getByLabel('Ingredient ratio 0/1 Level 1 line 3', {exact: true})).toHaveValue('1.50');
  await expect(sheet.getByLabel('Base ratio 0/1 Level 1', {exact: true})).toHaveText('95.50');
  await expect(sheet.getByLabel('Process loss 0/1 Level 1', {exact: true})).toHaveValue('5.00');
  // Members get the default but cannot change it.
  await expect(sheet.getByRole('button', {name: /^Save default recipe/})).toHaveCount(0);
  await sheet.screenshot({path: info.outputPath('recipe-default-applied.png')});
});
test('an existing level asks before replacing its lines with the Default Recipe', async ({page}) => {
  await setup(page, false, {defaults: [roastingDefault]});
  const sheet = page.getByRole('dialog', {name: 'RCP-LEVELS', exact: true});
  await sheet.getByRole('tab', {name: 'Details', exact: true}).click();
  await sheet.getByRole('button', {name: 'Add ingredient', exact: true}).click();
  await sheet.getByLabel('Ingredient 0/1 Level 1 line 2', {exact: true}).selectOption('2');
  await sheet.getByLabel('Ingredient ratio 0/1 Level 1 line 2', {exact: true}).fill('7');
  await sheet.getByLabel('Process type 0/1 Level 1', {exact: true}).selectOption('7');
  const confirm = page.getByRole('dialog', {name: 'Apply default recipe', exact: true});
  await expect(confirm).toContainText('Replace the 1 ingredient line(s) of Level 1');
  await confirm.getByRole('button', {name: 'Keep current lines', exact: true}).last().click();
  await expect(confirm).toHaveCount(0);
  await expect(sheet.getByLabel('Ingredient ratio 0/1 Level 1 line 2', {exact: true})).toHaveValue('7.00');
  await expect(sheet.getByLabel('Process loss 0/1 Level 1', {exact: true})).toHaveValue('5.00');
  await sheet.getByLabel('Process type 0/1 Level 1', {exact: true}).selectOption('');
  await sheet.getByLabel('Process type 0/1 Level 1', {exact: true}).selectOption('7');
  await page
    .getByRole('dialog', {name: 'Apply default recipe', exact: true})
    .getByRole('button', {name: 'Replace with default', exact: true})
    .click();
  await expect(sheet.getByLabel('Ingredient 0/1 Level 1 line 3', {exact: true})).toHaveValue('2');
  await expect(sheet.getByLabel('Base ratio 0/1 Level 1', {exact: true})).toHaveText('95.50');
});
test('NPD Managers save the level lines as the Process Type Default Recipe', async ({page}, info) => {
  const saved: any[] = [];
  await setup(page, false, {manager: true, saved});
  const sheet = page.getByRole('dialog', {name: 'RCP-LEVELS', exact: true});
  await sheet.getByRole('tab', {name: 'Details', exact: true}).click();
  await expect(sheet.getByRole('button', {name: /^Save default recipe/})).toHaveCount(0);
  await sheet.getByLabel('Process type 0/1 Level 1', {exact: true}).selectOption('7');
  await sheet.getByRole('button', {name: 'Add ingredient', exact: true}).click();
  await sheet.getByLabel('Ingredient 0/1 Level 1 line 2', {exact: true}).selectOption('1');
  await sheet.getByLabel('Ingredient ratio 0/1 Level 1 line 2', {exact: true}).fill('4');
  await sheet.getByRole('button', {name: 'Save default recipe for Oil Roasting from 0/1 Level 1', exact: true}).click();
  const confirm = page.getByRole('dialog', {name: 'Save default recipe', exact: true});
  await expect(confirm).toContainText('Sunflower oil: 4%');
  // Saving defaults to the nut's exact grade; All grades is the alternative.
  await expect(confirm.getByLabel('Cashews only', {exact: true})).toBeChecked();
  await expect(confirm.getByLabel('All grades', {exact: true})).not.toBeChecked();
  await page.screenshot({path: info.outputPath('recipe-default-save.png')});
  await confirm.getByRole('button', {name: 'Save default', exact: true}).click();
  await expect(confirm).toHaveCount(0);
  await expect(
    sheet.getByRole('status').filter({hasText: 'Default recipe saved for Oil Roasting · Cashews.'})
  ).toBeVisible();
  expect(saved).toEqual([{id: 7, body: {RawGradeID: 42, RowVersion: null, Items: [{IngredientID: 1, RatioPct: '4'}]}}]);
  // A later level with the same Process Type now gets the saved default.
  await sheet.getByRole('button', {name: 'Add level', exact: true}).click();
  await sheet.getByLabel('Process type 0/1 Level 2', {exact: true}).selectOption('7');
  await expect(sheet.getByLabel('Ingredient ratio 0/1 Level 2 line 2', {exact: true})).toHaveValue('4.00');
});
test('the nut grade own Default Recipe wins over the All grades one, and Full view puts loss columns after Ratio', async ({
  page
}) => {
  const cashews = {
    ID: 98,
    ProcessTypeID: 7,
    RawGradeID: 42,
    GradeName: 'Cashews',
    RowVersion: 'AAAAAAAAAAg=',
    Items: [{IngredientID: 2, RatioPct: '2'}]
  };
  await setup(page, false, {defaults: [roastingDefault, cashews]});
  const sheet = page.getByRole('dialog', {name: 'RCP-LEVELS', exact: true});
  await sheet.getByRole('tab', {name: 'Details', exact: true}).click();
  await sheet.getByLabel('Process type 0/1 Level 1', {exact: true}).selectOption('7');
  await expect(sheet.getByLabel('Ingredient 0/1 Level 1 line 2', {exact: true})).toHaveValue('2');
  await expect(sheet.getByLabel('Ingredient 0/1 Level 1 line 3', {exact: true})).toHaveCount(0);
  await expect(sheet.getByLabel('Base ratio 0/1 Level 1', {exact: true})).toHaveText('98.00');
  // Removing the line returns its share to line 1.
  await sheet.getByRole('button', {name: 'Remove ingredient 0/1 Level 1 line 2', exact: true}).click();
  await expect(sheet.getByLabel('Base ratio 0/1 Level 1', {exact: true})).toHaveText('100.00');
  await sheet.getByRole('tab', {name: 'Full view', exact: true}).click();
  await expect(
    sheet.getByRole('table', {name: 'Recipe ingredients', exact: true}).getByRole('columnheader')
  ).toHaveText([
    'No.',
    'Code',
    'Ingredient',
    'Grade/ type/ nature',
    'Origin',
    'Ratio (%)',
    'Ingredient Loss (%)',
    'Buffer Ratio (%)',
    'Total Qty (KG)',
    '#',
    'Vendor',
    'Price (VND/KG)',
    'Price (USD/KG)',
    'Note',
    'Actions'
  ]);
});

test('Final Process lists each nut last-level inputs with a rolled-up output cost and combined ingredients', () => {
  const details: RecipeDetails = {
    Version: 1,
    Nuts: [
      {
        GradePath: '0/1',
        BlendRatioPct: '40',
        Levels: [
          {
            ...level('Oil roast', '96', [{IngredientID: 1, RatioPct: '4'}]),
            OutputName: 'Oil roasted Cashews',
            LossPct: '5'
          },
          level('Seasoning', '94', [
            {IngredientID: 1, RatioPct: '3'},
            {IngredientID: 2, RatioPct: '3'}
          ])
        ]
      },
      {GradePath: '0/2', BlendRatioPct: '40', Levels: [level('Dry roast', '97', [{IngredientID: 2, RatioPct: '3'}])]},
      {GradePath: '0/3', BlendRatioPct: '20', Levels: [level('Dry roast', '100')]}
    ]
  };
  const lines = flattenDetails(details, []),
    prices = new Map(lines.map((line, i) => [i, line.Kind === 'Raw' ? 2 : line.IngredientID === 1 ? 3 : 0.5])),
    rows = finalProcessRows(
      details,
      lines,
      i => prices.get(i) ?? null,
      path => path
    );
  expect(rows.map(r => r.kind)).toEqual(['output', 'line', 'line', 'line', 'line']);
  const output = rows[0] as Extract<(typeof rows)[number], {kind: 'output'}>;
  expect(output.name).toBe('Oil roasted Cashews');
  expect(output.fromLevel).toBe(1);
  expect(output.ratio).toBeCloseTo(37.6);
  // Level 1 output per kg: (96% raw + 4% oil) / 95% yield.
  expect(output.usdPerKg).toBeCloseTo((0.96 * 2 + 0.04 * 3) / 0.95);
  expect(rows.map(r => Number(r.ratio.toFixed(6)))).toEqual([37.6, 38.8, 20, 1.2, 2.4]);
  expect(rows.reduce((sum, r) => sum + r.ratio, 0)).toBeCloseTo(100);
  // Salt from both nuts is one row pointing at the Full view salt line.
  const salt = rows[4] as Extract<(typeof rows)[number], {kind: 'line'}>;
  expect(lines[salt.index].IngredientID).toBe(2);
  // A missing price anywhere in the earlier levels leaves the output cost unknown.
  expect(
    (
      finalProcessRows(
        details,
        lines,
        i => (i === 3 ? null : 1),
        p => p
      )[0] as any
    ).usdPerKg
  ).toBeNull();
});

test('Final Process tab shows the previous output and last-level ingredients like Full view', async ({page}) => {
  await setup(page);
  const sheet = page.getByRole('dialog', {name: 'RCP-LEVELS', exact: true});
  await sheet.getByRole('tab', {name: 'Details', exact: true}).click();
  await sheet.getByLabel('Output name 0/1 Level 1', {exact: true}).fill('Oil roasted Cashews');
  await sheet.getByRole('button', {name: 'Add ingredient', exact: true}).click();
  await sheet.getByLabel('Ingredient 0/1 Level 1 line 2', {exact: true}).selectOption('1');
  await sheet.getByLabel('Ingredient ratio 0/1 Level 1 line 2', {exact: true}).fill('4');
  await sheet.getByRole('button', {name: 'Add level', exact: true}).click();
  await sheet.locator('.recipe-level-card').nth(1).getByRole('button', {name: 'Add ingredient', exact: true}).click();
  await sheet.getByLabel('Ingredient 0/1 Level 2 line 2', {exact: true}).selectOption('1');
  await sheet.getByLabel('Ingredient ratio 0/1 Level 2 line 2', {exact: true}).fill('3');
  await sheet.getByRole('tab', {name: 'Full view', exact: true}).click();
  // The ingredient price becomes editable once the automatic pricing preview finds no master quote.
  await expect(sheet.locator('input[aria-label="Price (USD/KG) line 2"]')).toBeVisible();
  await sheet.getByLabel('Price (USD/KG) line 1', {exact: true}).fill('2');
  await sheet.getByLabel('Price (USD/KG) line 2', {exact: true}).fill('3');
  await sheet.getByRole('tab', {name: 'Final Process', exact: true}).click();
  const table = sheet.getByRole('table', {name: 'Final process ingredients', exact: true});
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await expect(table.locator('tbody tr').first()).toContainText('Oil roasted Cashews');
  await expect(table.locator('tbody tr').first()).toContainText('Level 1 output');
  await expect(sheet.getByLabel('Ratio final line 1', {exact: true})).toHaveText('97.00');
  await expect(sheet.getByLabel('Ratio final line 2', {exact: true})).toHaveText('3.00');
  await expect(sheet.getByLabel('Price (USD/KG) final line 1', {exact: true})).toHaveText('2.04');
  // The ingredient line keeps its Full view price controls.
  await expect(sheet.getByLabel('Price (USD/KG) line 2', {exact: true})).toHaveValue('3.00');
});
