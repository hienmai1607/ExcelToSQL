import {expect, test, type Page} from '@playwright/test';

const codes = [
  {ID: 1, RecipeCode: '10001.01', PIC: 'npd.member', ApprovalStatus: 'Draft'},
  {ID: 2, RecipeCode: '10002.01', PIC: 'npd.member', ApprovalStatus: 'Returned'},
  {ID: 3, RecipeCode: '10003.01', PIC: 'another', ApprovalStatus: 'Draft'},
  {ID: 4, RecipeCode: '10004.01', PIC: 'another', ApprovalStatus: 'Pending'},
  {ID: 5, RecipeCode: '10005.01', PIC: 'npd.member', ApprovalStatus: 'Approved'}
].map(r => ({...r, RowVersion: 'rv' + r.ID, RecipeCategory: 'Flavored nuts', NPDDescription: 'Recipe ' + r.ID}));
const result = (Row: number, Status: string, more = {}) => ({
  Row,
  RowCount: 2,
  RecipeCategory: 'Flavored nuts',
  NPDDescription: 'Upload ' + Row,
  Nuts: 'Cashews',
  IngredientCount: 2,
  RecipeCode: null,
  Status,
  Messages: [],
  ...more
});

async function setup(page: Page, edit: 'edit' | 'display' = 'edit', manages = false) {
  const calls: {path: string; query: string; body: any}[] = [];
  const answers: Record<string, {status?: number; json: unknown}[]> = {};
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()),
      path = url.pathname,
      raw = route.request().postData();
    calls.push({path, query: url.search, body: path.includes('/excel/') ? raw : raw && JSON.parse(raw)});
    const answer = answers[path]?.shift();
    if (answer) return route.fulfill(answer);
    let json: unknown = {rows: [], total: 0, page: 1};
    if (path.endsWith('/session'))
      json = {
        username: 'npd.member',
        user_id: 2,
        is_admin: false,
        scopes: manages ? ['NPD', 'NPDManager'] : ['NPD'],
        permissions: {'recipe-sheets': edit, 'recipe-requests': manages ? 'edit' : 'display'}
      };
    else if (path.endsWith('/preferences')) json = {settings: {}, version: 0};
    else if (path === '/api/npd/lookups')
      json = {units: [], currencies: [], vendors: [], members: [], ingredients: [], recipeCategories: [], recipes: []};
    else if (path === '/api/npd/sheets/codes') json = {rows: codes, total: codes.length};
    else if (path.endsWith('/excel/template'))
      return route.fulfill({body: 'template', contentType: 'application/octet-stream'});
    return route.fulfill({json});
  });
  await page.goto('/workbench/recipe-codes');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await expect(page.getByRole('button', {name: '10001.01', exact: true})).toBeVisible();
  return {calls, answers};
}
const workbook = {name: 'recipes.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('workbook')};

test('A workbook is checked, then saved as Draft, and a lost answer can be retried safely', async ({page}) => {
  const {calls, answers} = await setup(page);
  const root = '/api/npd/sheets/codes/excel/';
  const checked = [
    result(2, 'New'),
    result(4, 'New version', {RecipeCode: '10001.02'}),
    result(6, 'Already exists', {RecipeCode: '10002.01', Messages: ['It is skipped.']}),
    result(8, 'Error', {Messages: ['Row 8: enter the Nut.']})
  ];
  answers[root + 'preview'] = [{json: {rows: checked}}];
  answers[root + 'import'] = [
    {status: 502, json: {}},
    {json: {rows: [result(2, 'Saved', {RecipeCode: '10009.01'}), result(4, 'Saved'), ...checked.slice(2)]}}
  ];
  await page.getByRole('button', {name: 'Upload recipes from Excel'}).click();
  const dialog = page.getByRole('dialog', {name: 'Upload recipes from Excel'});
  const file = page.waitForEvent('download');
  await dialog.getByRole('button', {name: 'Download template'}).click();
  expect((await file).suggestedFilename()).toBe('Recipe_Code_Upload.xlsx');
  await dialog.locator('input[type=file]').setInputFiles(workbook);
  await expect(dialog).toContainText('2 recipes to save · 1 skipped (already there) · 1 recipe with errors');
  await expect(dialog.getByRole('row', {name: /Upload 8/})).toContainText('Row 8: enter the Nut.');
  await dialog.getByLabel('Only recipes that are not saved').check();
  await expect(dialog.getByRole('row')).toHaveCount(3);
  expect(calls.some(c => c.path.endsWith('/import'))).toBe(false);
  await dialog.getByRole('button', {name: 'Save 2 recipes as Draft'}).click();
  await expect(dialog).toContainText('recipes already saved are not saved twice');
  await dialog.getByRole('button', {name: 'Save again'}).click();
  await expect(dialog).toContainText('2 recipes saved as Draft');
  const saves = calls.filter(c => c.path.endsWith('/import'));
  expect(saves.map(c => c.body)).toEqual(['workbook', 'workbook']);
  expect(saves[0].query).toBe(saves[1].query);
  await dialog.getByRole('button', {name: 'Show my Drafts'}).click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => calls.filter(c => c.path === '/api/npd/sheets/codes').at(-1)?.query)
    .toMatch(/pic=npd\.member&status=Draft/);
});

test('A refused workbook shows the reason and nothing can be saved', async ({page}) => {
  const {answers} = await setup(page);
  answers['/api/npd/sheets/codes/excel/preview'] = [{status: 422, json: {detail: 'Missing columns in row 1: Nut.'}}];
  await page.getByRole('button', {name: 'Upload recipes from Excel'}).click();
  const dialog = page.getByRole('dialog', {name: 'Upload recipes from Excel'});
  await dialog.locator('input[type=file]').setInputFiles({...workbook, name: 'recipes.xls'});
  await expect(dialog).toContainText('Choose an Excel workbook (.xlsx).');
  await dialog.locator('input[type=file]').setInputFiles(workbook);
  await expect(dialog).toContainText('Missing columns in row 1: Nut.');
  await expect(dialog.getByRole('button', {name: /^Save/})).toHaveCount(0);
});

test('NPD submits own Drafts in one go; the manager approves what is Pending', async ({page}) => {
  const {calls, answers} = await setup(page);
  const box = (code: string) => page.getByRole('checkbox', {name: 'Select ' + code});
  for (const code of ['10003.01', '10004.01', '10005.01']) await expect(box(code)).toBeDisabled();
  await page.getByRole('checkbox', {name: /^Select all/}).check();
  await expect(box('10002.01')).toBeChecked();
  answers['/api/npd/sheets/codes/review'] = [
    {
      json: {
        rows: [
          {ID: 1, Error: null},
          {ID: 2, Error: 'This record changed.'}
        ]
      }
    }
  ];
  await page.getByRole('button', {name: 'Submit 2 Recipe Codes'}).click();
  await expect(page.getByText('1 Recipe Code submitted.')).toBeVisible();
  await expect(page.getByText('10002.01: This record changed.')).toBeVisible();
  expect(calls.find(c => c.path.endsWith('/review'))?.body).toEqual({
    Action: 'Submit',
    Items: [
      {ID: 1, RowVersion: 'rv1'},
      {ID: 2, RowVersion: 'rv2'}
    ]
  });
  await expect(page.getByRole('group', {name: 'Selected Recipe Codes'})).toHaveCount(0);
});

test('The manager approves Pending codes; a display user has no tick boxes or upload', async ({page, context}) => {
  const {calls, answers} = await setup(page, 'edit', true);
  answers['/api/npd/sheets/codes/review'] = [{json: {rows: [{ID: 4, Error: null}]}}];
  await page.getByRole('checkbox', {name: 'Select 10004.01'}).check();
  await page.getByRole('button', {name: 'Approve 1 Recipe Code'}).click();
  await expect(page.getByText('1 Recipe Code approved.')).toBeVisible();
  expect(calls.find(c => c.path.endsWith('/review'))?.body.Action).toBe('Approve');
  const reader = await context.newPage();
  await setup(reader, 'display');
  await expect(reader.getByRole('checkbox')).toHaveCount(0);
  await expect(reader.getByRole('button', {name: 'Upload recipes from Excel'})).toHaveCount(0);
});
