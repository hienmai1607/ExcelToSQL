import {expect, test, type Page} from '@playwright/test';
import {flattenDetails} from '../src/recipe-levels';
import {seasoningPrice} from '../src/npd-model';

const rv = 'AAAAAAAAAAE=';
const level = (id: number, ratio: string) => ({
  ProcessName: '',
  ProcessTypeID: null,
  LossPct: '4',
  OutputName: '',
  BaseRatioPct: String(100 - Number(ratio)),
  Ingredients: [{IngredientID: id, RatioPct: ratio, LossPct: null}]
});
const source = {
  ID: 90,
  SheetNumber: '10007.02',
  RecipeCategory: 'Flavored nuts',
  NPDDescription: 'Wasabi',
  Grades: [{GradePath: '0/42', Description: 'Cashews'}],
  Lines: [{Kind: 'Raw', GradePath: '0/42', IngredientID: null, RatioPct: '94', LossPct: '0', PriceID: null}],
  RecipeDetails: {Version: 1, Nuts: [{GradePath: '0/42', BlendRatioPct: '100', Levels: [level(1, '6')]}]}
};

/** Sheet 21 belongs to a request item; sheet 30 was created without one. */
async function setup(
  page: Page,
  patch: Record<string, unknown> = {},
  linked: Record<string, unknown> | null = null,
  scopes = ['NPD']
) {
  const calls: {path: string; body: any}[] = [];
  const nut = {Version: 1, Nuts: [{GradePath: '0/42', BlendRatioPct: '100', Levels: [level(2, '0')]}]};
  const row: any = {
    ID: 21,
    RowVersion: rv,
    SheetNumber: 'RCP-21',
    RecipeCategoryID: 1,
    NPDDescription: 'Honey',
    RequestItemID: 11,
    RequestNumber: 'RRQ-1',
    Revision: 1,
    Status: 'Draft',
    ApprovalStatus: 'Draft',
    PICUserID: 2,
    ProductCode: 'PRD-1',
    ProductName: 'Roasted',
    WeightGrams: 200,
    AnnualUnit: 1000,
    EstPctAwarded: 50,
    ExchangeRateVNDPerUSD: '26500',
    GradeSnapshot: JSON.stringify({items: [{ParentID: '0', ID: 42, RawGradeID: 42, Grade: 'Cashews', RatioPct: 100}]}),
    ...patch
  };
  const manual: any = {
    ...row,
    ID: 30,
    ReusedSheetID: null,
    Status: 'Draft',
    ApprovalStatus: 'Draft',
    SheetNumber: 'RCP-30',
    RecipeCode: '10008.01',
    RequestItemID: null,
    RequestNumber: null,
    ProductCode: null,
    ProductName: null
  };
  await page.route('**/api/**', route => {
    const {pathname: path} = new URL(route.request().url()),
      body = route.request().method() === 'GET' ? null : route.request().postDataJSON();
    if (body) calls.push({path, body});
    let result: unknown = {rows: [], total: 0, page: 1};
    const current = path.includes('/sheets/30') ? manual : row;
    if (path.endsWith('/session'))
      result = {
        username: 'npd.member',
        user_id: 2,
        is_admin: false,
        scopes,
        permissions: Object.fromEntries(
          [
            'recipe-sheets',
            'recipe-requests',
            'ingredients',
            'ingredient-prices',
            'npd-categories',
            'ingredient-groups'
          ].map(k => [k, 'edit'])
        )
      };
    else if (path.endsWith('/preferences')) result = {settings: {}, version: 0};
    else if (path === '/api/npd/lookups')
      result = {
        units: [],
        currencies: [],
        vendors: [],
        members: [],
        ingredients: [
          {ID: 1, Description: 'Wasabi powder', Status: 'Active'},
          {ID: 2, Description: 'Salt', Status: 'Active'}
        ],
        recipeCategories: [{ID: 1, CategoryCode: '1', CategoryName: 'Flavored nuts', Status: 'Active'}],
        recipes: [],
        nutGrades: [
          {ID: 43, Name: 'Almonds'},
          {ID: 42, Name: 'Cashews'},
          {ID: 45, ParentGradeID: 42, Name: 'Cashews / W320'}
        ]
      };
    else if (path === '/api/npd/ingredients/2' || (path === '/api/npd/ingredients' && body))
      result = {
        row: {ID: 2, RowVersion: rv, Description: 'Salt', BaseUoMID: 1, Status: 'Active'},
        profile: {RowVersion: rv, SupplierID: 5, SupplierCode: 'QAS'}
      };
    else if (path === '/api/npd/ingredients/profiles')
      result = {
        options: {
          allergens: [
            {AllergenKey: 'Milk', AllergenName: 'Milk'},
            {AllergenKey: 'Soybean', AllergenName: 'Soybean'}
          ],
          certificates: [{Code: 'BRC', Name: 'BRC'}],
          documents: [],
          expiryWarningDays: 60
        },
        rows: [
          {
            ID: 2,
            profile: {
              AllergenStatus: 'Contains',
              Allergens: [{AllergenKey: 'Milk', Detail: null}],
              Certificates: [{CertType: 'BRC', CertStatus: null, ExpiryDate: '2020-01-01'}]
            }
          }
        ]
      };
    else if (path === '/api/npd/sheets/sources') result = {rows: [source], total: 1};
    else if (path === '/api/npd/sheets/codes')
      result = {
        rows: [
          {
            ID: 21,
            RecipeCode: '10009.01',
            RecipeCategory: 'Flavored nuts',
            NPDDescription: 'Honey',
            Nuts: 'Cashews',
            PIC: 'npd.member',
            ApprovalStatus: 'Approved',
            SheetCount: 1
          }
        ],
        total: 1
      };
    else if (path === '/api/npd/sheets' && body) result = {row: manual};
    else if (path === '/api/npd/sheets') result = {rows: [row], total: 1};
    else if (path.endsWith('/reuse')) {
      Object.assign(row, {
        ReusedSheetID: body.ReuseSheetID,
        RecipeCode: body.ReuseSheetID ? '10007.02' : row.RecipeCode
      });
      result = {row};
    } else if (path === '/api/npd/ingredient-groups')
      result = body
        ? {rows: [{ID: 9, RowVersion: rv, ...body}]}
        : {rows: [{ID: 1, RowVersion: rv, Code: 'FLV', Description: 'Flavoring', Status: 'Active'}], total: 1, page: 1};
    else if (path.startsWith('/api/npd/sheets/')) {
      const details = body?.RecipeDetails ?? nut,
        lines = flattenDetails(details, body?.Lines ?? []);
      result = {
        row: current,
        linkedCode: current === row && row.ReusedSheetID === 30 ? linked : null,
        sheets: current === row && row.RecipeCode ? [{ID: 21, SheetNumber: 'RCP-21'}] : [],
        lines,
        number:
          body?.RecipeNo === 5
            ? {Error: 'Number 0005 is already used by Honey in this Category.'}
            : {RecipeNo: body?.RecipeNo ?? 8},
        calculation: {
          RecipeDetails: details,
          Lines: lines.map(l => ({...l, BufferRatio: l.RatioPct, Candidates: []})),
          Issues: [],
          Warnings: []
        }
      };
    }
    return route.fulfill({json: result});
  });
  await page.goto('./');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.getByRole('navigation').getByRole('button', {name: 'Recipe Sheets', exact: true}).click();
  return calls;
}

test('New Recipe Code without a request chooses nuts and shows no pricing', async ({page}, info) => {
  const calls = await setup(page);
  await expect(page.getByRole('button', {name: 'New Recipe Code', exact: true})).toHaveCount(0);
  await page.getByRole('navigation').getByRole('button', {name: 'Recipe Code', exact: true}).click();
  await page.getByRole('button', {name: 'New Recipe Code', exact: true}).click();
  const form = page.getByRole('dialog', {name: 'New Recipe Code', exact: true});
  await form.getByLabel('Category', {exact: true}).selectOption('1');
  await form.getByLabel('NPD Description', {exact: true}).fill('Wasabi');
  await expect(form.getByRole('button', {name: 'Create Recipe Code', exact: true})).toBeDisabled();
  await expect(form.getByLabel('Add nut', {exact: true}).locator('option[value="45"]')).toHaveCount(0);
  await form.getByLabel('Add nut', {exact: true}).selectOption('42');
  await form.getByRole('button', {name: 'Create Recipe Code', exact: true}).click();
  const sheet = page.getByRole('dialog', {name: '10008.01', exact: true});
  await expect(sheet.getByText('RRQ-', {exact: false})).toHaveCount(0);
  expect(calls.find(c => c.path === '/api/npd/sheets')!.body).toMatchObject({
    RecipeCategoryID: 1,
    NPDDescription: 'Wasabi',
    RawGradeIDs: [42]
  });
  for (const label of ['Exchange rate (VND / USD)', 'Net weight (g)', 'Seasoning price ($/kg)'])
    await expect(sheet.getByText(label)).toHaveCount(0);
  // It is approved with its Recipe Sheet, so it has no status or review actions of its own.
  await expect(sheet.getByLabel('Recipe status', {exact: true})).toHaveCount(0);
  await expect(sheet.getByRole('button', {name: 'Submit for approval', exact: true})).toHaveCount(0);
  await expect(sheet.getByRole('tab')).toHaveCount(0);
  await expect(sheet.getByRole('columnheader', {name: 'Price (USD/KG)'})).toHaveCount(0);
  await sheet.getByLabel('Nut blend ratio 0/42', {exact: true}).fill('60');
  // Only nut bases (Level 1): Cashews / W320 is not offered.
  await expect(sheet.getByLabel('Add nut', {exact: true}).locator('option[value="45"]')).toHaveCount(0);
  await sheet.getByLabel('Add nut', {exact: true}).selectOption('43');
  await expect(sheet.getByLabel('Nut blend ratio 0/43', {exact: true})).toHaveValue('40.00');
  await page.screenshot({path: info.outputPath('manual-recipe.png')});
  await sheet.getByRole('button', {name: 'Save recipe', exact: true}).click();
  await expect.poll(() => calls.some(c => c.path === '/api/npd/sheets/30')).toBe(true);
  const saved = calls.find(c => c.path === '/api/npd/sheets/30')!.body;
  expect(saved.Status).toBe('Draft');
  expect(saved.RecipeDetails.Nuts.map((n: any) => n.GradePath)).toEqual(['0/42', '0/43']);
});

test('the recipe number can be typed, and is automatic when left empty', async ({page}, info) => {
  const calls = await setup(page);
  await page.getByRole('navigation').getByRole('button', {name: 'Recipe Code', exact: true}).click();
  await page.getByRole('button', {name: 'New Recipe Code', exact: true}).click();
  const form = page.getByRole('dialog', {name: 'New Recipe Code', exact: true});
  await form.getByLabel('Category', {exact: true}).selectOption('1');
  await form.getByLabel('Recipe No.', {exact: true}).fill('12');
  await form.getByLabel('NPD Description', {exact: true}).fill('Wasabi');
  await form.getByLabel('Add nut', {exact: true}).selectOption('42');
  await expect(form.getByLabel('Recipe No.', {exact: true})).toHaveValue('0012');
  await form.getByRole('button', {name: 'Create Recipe Code', exact: true}).click();
  expect(calls.find(c => c.path === '/api/npd/sheets')!.body).toMatchObject({RecipeNo: 12});

  const sheet = page.getByRole('dialog', {name: '10008.01', exact: true}),
    number = sheet.getByLabel('Recipe No.', {exact: true}),
    previews = () => calls.filter(c => c.path === '/api/npd/sheets/30/preview'),
    save = sheet.getByRole('button', {name: 'Save recipe', exact: true});
  await expect(number).toHaveValue('0008');
  await number.fill('5');
  await expect(sheet.getByText('Number 0005 is already used by Honey in this Category.')).toBeVisible();
  await page.screenshot({path: info.outputPath('recipe-number.png')});
  // Emptied, it is automatic again and nothing is sent.
  await number.fill('');
  await number.blur();
  await expect(sheet.getByText('already used', {exact: false})).toHaveCount(0);
  await expect(number).toHaveValue('0008');
  expect(previews().at(-1)!.body).not.toHaveProperty('RecipeNo');
  await number.fill('x21');
  await number.blur();
  await expect(number).toHaveValue('0021');
  await save.click();
  await expect.poll(() => calls.find(c => c.path === '/api/npd/sheets/30')?.body).toMatchObject({RecipeNo: 21});
});

test('Recipe Code shows only the recipe; its Recipe Sheet has the request and prices', async ({page}, info) => {
  await setup(page, {RecipeCode: '10009.01', ApprovalStatus: 'Approved', CodeStatus: 'Approved', Status: 'Final'});
  const requestOnly = [
    'PRD-1',
    'RRQ-1',
    'Net weight (g)',
    'MOQ',
    'Estimate Delivery',
    'Exchange rate',
    'Special comments'
  ];
  const prices = ['Seasoning price ($/kg)', 'Cost of FG ($/kg)'];
  await page.getByRole('navigation').getByRole('button', {name: 'Recipe Code', exact: true}).click();
  await expect(page.getByRole('columnheader', {name: 'Product'})).toHaveCount(0);
  await page.getByRole('button', {name: '10009.01', exact: true}).click();
  const code = page.getByRole('dialog', {name: '10009.01', exact: true});
  await expect(code.getByRole('button', {name: 'New version', exact: true})).toBeVisible();
  for (const label of [...requestOnly, ...prices]) await expect(code.getByText(label, {exact: false})).toHaveCount(0);
  await expect(code.getByRole('columnheader', {name: 'Vendor'})).toHaveCount(0);
  await page.screenshot({path: info.outputPath('recipe-code.png')});
  await code.getByRole('button', {name: 'RCP-21', exact: true}).click();
  await expect(page).toHaveURL(/recipe-sheets\/RCP-0000000021$/);
  const sheet = page.getByRole('dialog', {name: 'RCP-21', exact: true});
  for (const label of [...requestOnly, ...prices])
    await expect(sheet.getByText(label, {exact: false}).first()).toBeVisible();
  await page.screenshot({path: info.outputPath('recipe-sheet.png')});
  await sheet.getByRole('button', {name: 'View Recipe Code 10009.01', exact: true}).click();
  await expect(page.getByRole('dialog', {name: '10009.01', exact: true})).toBeVisible();
});

test('Copy from fills one nut with ingredients, ratios and losses and keeps the nut', async ({page}, info) => {
  const calls = await setup(page);
  await page.getByRole('button', {name: 'RCP-21', exact: true}).click();
  const priced = page.getByRole('dialog', {name: 'RCP-21', exact: true});
  await priced.getByRole('tab', {name: 'Details', exact: true}).click();
  await expect(priced.getByRole('button', {name: 'Copy recipe to Cashews', exact: true})).toHaveCount(0);
  await priced.getByRole('button', {name: 'Create Recipe Code', exact: true}).click();
  const sheet = page.getByRole('dialog', {name: 'Recipe Code for RCP-21', exact: true});
  await expect(sheet.getByText('Exchange rate (VND / USD)')).toHaveCount(0);
  await expect(sheet.getByLabel('Add nut', {exact: true})).toHaveCount(0);
  await page.screenshot({path: info.outputPath('recipe-code-popup.png')});
  await sheet.getByRole('button', {name: 'Copy recipe to Cashews', exact: true}).click();
  const picker = page.getByRole('dialog', {name: 'Copy nut recipe', exact: true});
  await expect(picker.getByText('Wasabi powder 6%', {exact: true})).toBeVisible();
  await picker.getByRole('button', {name: 'Copy Cashews from 10007.02', exact: true}).click();
  await expect(sheet.getByLabel('Ingredient ratio 0/42 Level 1 line 2', {exact: true})).toHaveValue('6.00');
  await expect(sheet.getByLabel('Process loss 0/42 Level 1', {exact: true})).toHaveValue('4.00');
  await sheet.getByRole('button', {name: 'Save recipe', exact: true}).click();
  await expect.poll(() => calls.some(c => c.path === '/api/npd/sheets/21')).toBe(true);
  const [nut] = calls.find(c => c.path === '/api/npd/sheets/21')!.body.RecipeDetails.Nuts;
  expect([nut.GradePath, nut.BlendRatioPct, nut.Levels[0].Ingredients[0].IngredientID]).toEqual(['0/42', '100', 1]);
});

test('A reused Recipe Code locks the recipe but not its prices', async ({page}, info) => {
  const calls = await setup(page, {RecipeCode: '10008.01'});
  await page.getByRole('button', {name: 'RCP-21', exact: true}).click();
  const sheet = page.getByRole('dialog', {name: 'RCP-21', exact: true});
  await sheet.getByRole('button', {name: 'Select Recipe Code', exact: true}).click();
  // The recipe is replaced, so the user confirms; the sheet's own Recipe Code is kept.
  let question = '';
  page.once('dialog', d => {
    question = d.message();
    void d.accept();
  });
  await page.getByRole('button', {name: 'Select 10007.02', exact: true}).click();
  await expect(sheet.getByText('Uses approved Recipe Code 10007.02', {exact: false})).toBeVisible();
  expect(question).toContain('Recipe Code 10008.01 is kept in the Recipe Code list as a Draft');
  expect(calls.find(c => c.path.endsWith('/reuse'))!.body).toEqual({RowVersion: rv, ReuseSheetID: 90});
  await expect(sheet.getByRole('textbox', {name: 'NPD Description', exact: true})).toHaveCount(0);
  await expect(sheet.getByLabel('Ingredient line 2', {exact: true})).toHaveText('Salt');
  await expect(sheet.getByLabel('Price (USD/KG) line 2', {exact: true})).toBeEnabled();
  await expect(sheet.locator('input[aria-label="Buffer ratio line 2"]')).toHaveCount(0);
  await page.screenshot({path: info.outputPath('reused-recipe.png')});
  await sheet.getByRole('button', {name: 'Edit as new version', exact: true}).click();
  const recipe = page.getByRole('dialog', {name: 'Recipe Code 10007.02', exact: true});
  await expect(recipe.getByLabel('NPD Description', {exact: true})).toBeEnabled();
});

test('A sheet that reuses a Recipe Code can start a new Recipe Code', async ({page}) => {
  const calls = await setup(page, {ReusedSheetID: 90, RecipeCode: '10007.02'});
  await page.getByRole('button', {name: 'RCP-21', exact: true}).click();
  const sheet = page.getByRole('dialog', {name: 'RCP-21', exact: true});
  await sheet.getByRole('button', {name: 'Select Recipe Code', exact: true}).click();
  const picker = page.getByRole('dialog', {name: 'Select Recipe Code', exact: true});
  await expect(picker.getByText('It gets a new number', {exact: false})).toBeVisible();
  // Cancelling the confirmation changes nothing.
  page.once('dialog', d => void d.dismiss());
  await picker.getByRole('button', {name: 'Create new Recipe Code', exact: true}).click();
  await expect(picker).toBeVisible();
  expect(calls.some(c => c.path.endsWith('/reuse'))).toBe(false);
  let question = '';
  page.once('dialog', d => {
    question = d.message();
    void d.accept();
  });
  await picker.getByRole('button', {name: 'Create new Recipe Code', exact: true}).click();
  await expect.poll(() => calls.find(c => c.path.endsWith('/reuse'))?.body).toEqual({RowVersion: rv, NewRecipe: true});
  expect(question).toContain('Recipe Code 10007.02 is kept in the Recipe Code list.');
  await expect(picker).toHaveCount(0);
});

test('A selected Recipe Code that is not approved is edited from its Recipe Sheet', async ({page}) => {
  const calls = await setup(
    page,
    {ReusedSheetID: 30, RecipeCode: '10008.01'},
    {ID: 30, PICUserID: 2, PIC: 'npd.member', CodeStatus: 'Draft'}
  );
  await page.getByRole('button', {name: 'RCP-21', exact: true}).click();
  const sheet = page.getByRole('dialog', {name: 'RCP-21', exact: true});
  await expect(
    sheet.getByText('which must be approved before this Recipe Sheet is submitted', {exact: false})
  ).toBeVisible();
  await expect(sheet.getByRole('button', {name: 'Edit as new version', exact: true})).toBeVisible();
  const edit = sheet.getByRole('button', {name: 'Edit Recipe Code', exact: true});
  // Prices defaulted on opening are saved first, so the shared recipe change cannot drop them.
  if (await edit.isDisabled()) await sheet.getByRole('button', {name: 'Save recipe', exact: true}).click();
  await edit.click();
  const code = page.getByRole('dialog', {name: '10008.01', exact: true});
  await code.getByLabel('NPD Description', {exact: true}).fill('Honey butter');
  await code.getByRole('button', {name: 'Save recipe', exact: true}).click();
  await expect(code).toHaveCount(0);
  await expect(sheet).toBeVisible();
  expect(calls.find(c => c.path === '/api/npd/sheets/30')!.body).toMatchObject({
    Status: 'Draft',
    NPDDescription: 'Honey butter'
  });
});

test('The Recipe Code is submitted and approved before its Recipe Sheet', async ({page}, info) => {
  const price = {RecipeCode: '10009.01', Status: 'Price Ready'};
  const calls = await setup(page, price);
  await page.getByRole('button', {name: 'RCP-21', exact: true}).click();
  const sheet = page.getByRole('dialog', {name: 'RCP-21', exact: true});
  const save = sheet.getByRole('button', {name: 'Save recipe', exact: true});
  if (await save.isEnabled()) await save.click();
  await expect(sheet.getByText('Recipe Code 10009.01 must be approved first.')).toBeVisible();
  await expect(sheet.getByRole('button', {name: 'Submit for approval', exact: true})).toBeDisabled();
  await page.screenshot({path: info.outputPath('sheet-code-draft.png')});
  await sheet.getByRole('button', {name: 'Submit Recipe Code', exact: true}).click();
  await expect
    .poll(() => calls.find(c => c.path.endsWith('/code-review'))?.body)
    .toEqual({
      RowVersion: rv,
      Action: 'Submit',
      Comment: null
    });
});
test('The NPD manager approves or returns a submitted Recipe Code', async ({page}, info) => {
  const calls = await setup(page, {RecipeCode: '10009.01', CodeStatus: 'Pending'}, null, ['NPDManager']);
  await page.getByRole('navigation').getByRole('button', {name: 'Recipe Code', exact: true}).click();
  await page.getByRole('button', {name: '10009.01', exact: true}).click();
  const code = page.getByRole('dialog', {name: '10009.01', exact: true});
  await expect(code.getByText('Approval: Pending')).toBeVisible();
  await expect(code.getByRole('button', {name: 'Save recipe', exact: true})).toHaveCount(0);
  await expect(code.getByRole('button', {name: 'Return Recipe Code', exact: true})).toBeDisabled();
  await code.getByLabel('Review note').fill('Reduce salt');
  await page.screenshot({path: info.outputPath('code-pending.png')});
  await code.getByRole('button', {name: 'Return Recipe Code', exact: true}).click();
  await expect
    .poll(() => calls.find(c => c.path.endsWith('/code-review'))?.body)
    .toMatchObject({
      Action: 'Return',
      Comment: 'Reduce salt'
    });
  await code.getByRole('button', {name: 'Approve Recipe Code', exact: true}).click();
  await expect.poll(() => calls.filter(c => c.path.endsWith('/code-review')).length).toBe(2);
});
test('Recipe Code switches to the Ingredients Master data of its ingredients', async ({page}) => {
  const calls = await setup(page);
  await page.getByRole('navigation').getByRole('button', {name: 'Recipe Code', exact: true}).click();
  await page.getByRole('button', {name: '10009.01', exact: true}).click();
  const code = page.getByRole('dialog').first(),
    views = code.getByRole('group', {name: 'Ingredient data', exact: true});
  await views.getByRole('button', {name: 'Allergens', exact: true}).click();
  await expect(code.getByText('Contains Milk', {exact: true})).toBeVisible();
  await expect(code.getByRole('columnheader', {name: 'Soybean', exact: true})).toHaveCount(0);
  await views.getByRole('button', {name: 'Certificates', exact: true}).click();
  await expect(code.getByText('1 expired', {exact: true})).toBeVisible();
  // Edit opens the matching section of the ingredient and leaves the recipe unchanged.
  await code.getByRole('button', {name: 'Edit certificates of Salt', exact: true}).click();
  const editor = page.getByRole('dialog', {name: 'Edit ingredient', exact: true});
  await expect(editor.getByRole('button', {name: 'Certificates', exact: true})).toHaveAttribute('aria-pressed', 'true');
  await editor.getByRole('button', {name: 'Save master', exact: true}).click();
  await expect(editor).toHaveCount(0);
  expect(calls.some(c => c.path === '/api/npd/ingredients')).toBe(true);
  await expect(code.getByText('No changes yet.', {exact: true})).toBeVisible();
  await views.getByRole('button', {name: 'Recipe', exact: true}).click();
  await expect(code.getByLabel('Nut recipe', {exact: true})).toBeVisible();
});

test('Ingredient Group master saves a description and code', async ({page}) => {
  const calls = await setup(page);
  await page.getByRole('navigation').getByRole('button', {name: 'Ingredient Group', exact: true}).click();
  await expect(page.getByRole('cell', {name: 'Flavoring', exact: true})).toBeVisible();
  await page.getByRole('button', {name: 'New Ingredient Group', exact: true}).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Description', {exact: true}).fill('Oils');
  await form.getByLabel('Code', {exact: true}).fill('oil');
  await form.getByRole('button', {name: 'Review & save', exact: true}).click();
  await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
  await expect
    .poll(() => calls.find(c => c.path === '/api/npd/ingredient-groups')?.body)
    .toMatchObject({Description: 'Oils', Code: 'OIL', Status: 'Active'});
});

test('Seasoning price covers the ingredient lines only, not the nuts', () => {
  // One ingredient at 0.20 USD/kg is 2% of the recipe: 0.004 per kg of finished product, 0.20 per kg of seasoning.
  const saved = {SeasoningRatio: '2', SeasoningUSDPerKg: '0.004', SeasoningCostBasis: 'FinishedProduct'};
  expect(Number(seasoningPrice(saved, 'SeasoningUSDPerKg'))).toBeCloseTo(0.2);
  // Older approvals already store the price of the seasoning alone.
  expect(seasoningPrice({...saved, SeasoningCostBasis: undefined}, 'SeasoningUSDPerKg')).toBe('0.004');
  expect(seasoningPrice({...saved, SeasoningUSDPerKg: null}, 'SeasoningUSDPerKg')).toBeNull();
  expect(seasoningPrice({...saved, SeasoningRatio: '0', SeasoningUSDPerKg: '0'}, 'SeasoningUSDPerKg')).toBe('0');
});
