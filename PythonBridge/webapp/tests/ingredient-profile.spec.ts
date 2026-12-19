import {test, expect, type Page} from '@playwright/test';

// Ingredient record (167): tabs, allergens, Internal code and supplier.
const rv = 'AAAAAAAAAAE=';
const row = {
  ID: 1,
  RowVersion: rv,
  IngredientCode: 'ING-1',
  InternalCode: 'RM.FLV-0001-QAS',
  Description: 'QA Flavour',
  GradeNature: '',
  Origin: 'Vietnam',
  BaseUoMID: 1,
  BaseUoM: 'KG',
  Status: 'Active',
  GroupName: 'Flavoring',
  Allergens: 'Not reviewed',
  Missing: 'Manufacturer, Allergens'
};
const profile = {
  RowVersion: 'profile-1',
  GroupCode: 'FLV',
  IngredientNo: 1,
  SupplierID: 5,
  SupplierCode: 'QAS',
  AllergenStatus: 'Not reviewed',
  Allergens: [],
  Certificates: [
    {CertType: 'BRC', CertStatus: null, ExpiryDate: '2020-01-01', Agency: null, CertName: null, Note: null},
    {
      CertType: 'Kosher',
      CertStatus: 'Asking suppliers',
      ExpiryDate: '2020-01-01',
      Agency: null,
      CertName: null,
      Note: null
    }
  ],
  Documents: [{DocKey: 'Spec', Received: 'Yes', Comments: 'Rev 2'}],
  Factories: [{Factory: 'CPC', SAPName: 'QA NAME', SAPCode: null}]
};
async function setup(page: Page, {access = 'edit', qualification = '', settings = {}} = {}) {
  const saves: any[] = [],
    lists: URL[] = [];
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()),
      path = url.pathname,
      body = route.request().postDataJSON?.();
    if (path.endsWith('/session'))
      return route.fulfill({
        json: {
          username: 'NPD',
          user_id: 2,
          is_admin: false,
          scopes: ['NPD'],
          permissions: {ingredients: access, vendors: 'display'}
        }
      });
    if (path.endsWith('/preferences')) return route.fulfill({json: {settings, version: 0}});
    if (path === '/api/npd/lookups')
      return route.fulfill({
        json: {units: [{ID: 1, UoMCode: 'KG'}], vendors: [], currencies: [], ingredients: [], members: []}
      });
    if (path === '/api/npd/ingredients/options')
      return route.fulfill({
        json: {
          groups: [{Code: 'FLV', Name: 'Flavoring'}],
          factories: ['CPC', 'Ninja'],
          qualifications: ['Official', 'Obsolete'],
          allergens: [
            {AllergenKey: 'Peanut', AllergenName: 'Peanut', MarketNote: null},
            {AllergenKey: 'SO2', AllergenName: 'SO2 > 10ppm', MarketNote: null},
            {AllergenKey: 'Mango', AllergenName: 'Mango', MarketNote: 'Taiwan'}
          ],
          certificates: [
            {Code: 'BRC', Name: 'BRC'},
            {Code: 'Halal', Name: 'Halal'},
            {Code: 'Kosher', Name: 'Kosher'}
          ],
          certificateStatuses: ['Certified', 'Asking suppliers'],
          detailedCertificates: ['Halal', 'Kosher'],
          documentAnswers: ['Yes', 'Not applicable', 'Asking suppliers'],
          expiryWarningDays: 60,
          documents: [
            {Code: 'Spec', Name: 'SPEC'},
            {Code: 'CoA', Name: 'CoA'},
            {Code: 'Vegan', Name: 'Vegan/ vegetarian statement'}
          ],
          suppliers: [{ID: 5, VendorName: 'QA Supplier', Status: 'Active', SupplierCode: 'QAS'}]
        }
      });
    if (path === '/api/npd/ingredients/1')
      return route.fulfill({
        json: {
          row,
          profile: {...profile, Qualification: qualification || null}
        }
      });
    if (path === '/api/npd/ingredients') {
      if (body) {
        saves.push(body);
        return route.fulfill({json: {row}});
      }
      lists.push(url);
      return route.fulfill({json: {rows: [row], total: 1}});
    }
    return route.fulfill({json: {rows: [], total: 0}});
  });
  await page.goto('./');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.getByRole('navigation').getByRole('button', {name: 'Ingredients Master', exact: true}).click();
  return {saves, lists};
}

test('allergens are recorded on the ingredient and only the profile is sent with its own version', async ({
  page
}, info) => {
  const {saves} = await setup(page);
  await page.getByRole('button', {name: 'Edit ingredient 1', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Edit ingredient', exact: true});
  await expect(dialog.getByLabel('Internal code', {exact: true})).toHaveValue('RM.FLV-0001-QAS');
  await dialog.getByLabel('No', {exact: true}).fill('446');
  await expect(dialog.getByLabel('Internal code', {exact: true})).toHaveValue('RM.FLV-0446-QAS');
  await expect(dialog.getByLabel('CPC SAP name', {exact: true})).toHaveValue('QA NAME');
  await page.screenshot({path: info.outputPath('ingredient-general.png')});
  await dialog.getByRole('button', {name: 'Composition & allergens', exact: true}).click();
  await dialog.getByRole('button', {name: 'Contains', exact: true}).click();
  await dialog.getByRole('button', {name: 'Save master', exact: true}).click();
  await expect(dialog.getByText('Tick the allergens this ingredient contains', {exact: false})).toBeVisible();
  expect(saves).toHaveLength(0);
  await dialog.getByLabel('Peanut', {exact: true}).check();
  await dialog.getByLabel('SO2 > 10ppm', {exact: true}).check();
  await dialog.getByLabel('SO2 > 10ppm detail', {exact: true}).fill('Max 30 ppm');
  await dialog.getByLabel('Allergen comments', {exact: true}).fill('May contain traces of milk');
  expect(await dialog.getByLabel('Allergen comments', {exact: true}).evaluate(el => getComputedStyle(el).resize)).toBe(
    'none'
  );
  await page.screenshot({path: info.outputPath('ingredient-allergens.png')});
  await dialog.getByRole('button', {name: 'Specification & safety', exact: true}).click();
  await dialog.getByLabel('Shelf-life', {exact: true}).fill('24 months, sealed');
  await page.screenshot({path: info.outputPath('ingredient-specification.png')});
  await dialog.getByRole('button', {name: 'Save master', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  expect(saves[0]).toMatchObject({
    ID: 1,
    RowVersion: rv,
    Profile: {
      RowVersion: 'profile-1',
      AllergenStatus: 'Contains',
      Allergens: [
        {AllergenKey: 'Peanut', Detail: null},
        {AllergenKey: 'SO2', Detail: 'Max 30 ppm'}
      ],
      AllergenComments: 'May contain traces of milk',
      ShelfLife: '24 months, sealed',
      IngredientNo: 446,
      SupplierCode: null
    }
  });
});

test('certificates show their validity; documents and markets are saved with them', async ({page}, info) => {
  const {saves} = await setup(page);
  await page.getByRole('button', {name: 'Edit ingredient 1', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Edit ingredient', exact: true});
  await dialog.getByRole('button', {name: 'Certificates', exact: true}).click();
  await expect(dialog.getByRole('row', {name: /^BRC/})).toContainText('Expired');
  await expect(dialog.getByRole('row', {name: /^Kosher/})).not.toContainText('Expired');
  // Only Halal and Kosher have a status, an agency and a name.
  await expect(dialog.getByLabel('BRC note', {exact: true})).toBeVisible();
  for (const field of ['status', 'agency', 'name on certificate'])
    await expect(dialog.getByLabel('BRC ' + field, {exact: true})).toHaveCount(0);
  await expect(dialog.getByLabel('Kosher status', {exact: true})).toHaveValue('Asking suppliers');
  await dialog.getByLabel('Halal expiry date', {exact: true}).fill('2099-12-31');
  await dialog.getByLabel('Halal agency', {exact: true}).fill('MUIS');
  await expect(dialog.getByRole('row', {name: /^Halal/})).toContainText('Valid');
  await page.screenshot({path: info.outputPath('ingredient-certificates.png')});
  await dialog.getByRole('button', {name: 'Documents', exact: true}).click();
  await expect(dialog.getByLabel('SPEC', {exact: true})).toHaveValue('Yes');
  await expect(dialog.getByLabel('SPEC comments', {exact: true})).toHaveValue('Rev 2');
  await expect(dialog.getByLabel('CoA', {exact: true}).getByRole('option')).toHaveText([
    'Not recorded',
    'Yes',
    'Not applicable',
    'Asking suppliers'
  ]);
  await dialog.getByLabel('CoA comments', {exact: true}).fill('By email');
  await page.screenshot({path: info.outputPath('ingredient-documents.png')});
  await dialog.getByRole('button', {name: 'Markets', exact: true}).click();
  await dialog.getByLabel('Does not comply with markets', {exact: true}).fill('ID');
  await dialog.getByRole('button', {name: 'Save master', exact: true}).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].Profile).toMatchObject({
    MarketNotComply: 'ID',
    Documents: [
      {DocKey: 'Spec', Received: 'Yes', Comments: 'Rev 2'},
      {DocKey: 'CoA', Received: null, Comments: 'By email'}
    ]
  });
  expect(saves[0].Profile.Certificates).toContainEqual({
    CertType: 'Halal',
    CertStatus: null,
    ExpiryDate: '2099-12-31',
    Agency: 'MUIS',
    CertName: null,
    Note: null
  });
});

test('palm oil decides hydrogenation; removed fields and old qualifications', async ({page}, info) => {
  const {saves} = await setup(page, {qualification: 'Reserve'});
  await page.getByRole('button', {name: 'Edit ingredient 1', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Edit ingredient', exact: true}),
    tabs = dialog.getByRole('group', {name: 'Ingredient sections'}).getByRole('button');
  await expect(tabs).toHaveText([
    'General',
    'Documents',
    'Composition & allergens',
    'Specification & safety',
    'Certificates',
    'Markets'
  ]);
  await expect(dialog.getByLabel('SAP code', {exact: true})).toHaveCount(0);
  await expect(dialog.getByLabel('CPC SAP code', {exact: true})).toBeVisible();
  // Reserve is no longer offered, but stays on a record that has it.
  await expect(dialog.getByLabel('Qualification', {exact: true}).getByRole('option')).toHaveText([
    'Not recorded',
    'Official',
    'Obsolete',
    'Reserve'
  ]);
  await tabs.nth(2).click();
  const palm = dialog.getByLabel('Contains palm oil/fat', {exact: true}),
    hydrogenation = dialog.getByLabel('Hydrogenation', {exact: true});
  await expect(hydrogenation).toBeDisabled();
  await palm.selectOption('N');
  await expect(hydrogenation).toHaveValue('Not applicable');
  await expect(hydrogenation).toBeDisabled();
  await palm.selectOption('Y');
  await expect(hydrogenation).toHaveValue('');
  await expect(hydrogenation.getByRole('option')).toHaveText(['Choose…', 'Non', 'Partly', 'Fully', 'Not recorded']);
  await page.screenshot({path: info.outputPath('ingredient-composition.png')});
  await tabs.nth(0).click();
  await dialog.getByRole('button', {name: 'Save master', exact: true}).click();
  await expect(dialog.getByText('choose Hydrogenation', {exact: false})).toBeVisible();
  expect(saves).toHaveLength(0);
  await hydrogenation.selectOption('Not recorded');
  await dialog.getByRole('button', {name: 'Save master', exact: true}).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].Profile).toMatchObject({PalmOil: 'Y', Hydrogenation: 'Not recorded', Qualification: 'Reserve'});
});

test('editing only the description leaves the profile out; closing with changes asks first', async ({page}) => {
  const {saves} = await setup(page);
  await page.getByRole('button', {name: 'Edit ingredient 1', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Edit ingredient', exact: true});
  await dialog.getByLabel('Description', {exact: true}).fill('Renamed');
  page.once('dialog', d => d.dismiss());
  await dialog.getByRole('button', {name: 'Cancel', exact: true}).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name: 'Save master', exact: true}).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].Description).toBe('Renamed');
  expect(saves[0]).not.toHaveProperty('Profile');
});

test('NPD adds a new supplier from the ingredient form', async ({page}) => {
  const {saves} = await setup(page);
  await page.getByRole('button', {name: 'Edit ingredient 1', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Edit ingredient', exact: true});
  await dialog.getByLabel('Vendor', {exact: true}).selectOption('new');
  await dialog.getByRole('button', {name: 'Save master', exact: true}).click();
  await expect(dialog.getByText('Enter the new vendor name', {exact: false})).toBeVisible();
  await dialog.getByLabel('New vendor name', {exact: true}).fill('New Trader');
  await dialog.getByRole('button', {name: 'Save master', exact: true}).click();
  await expect(dialog.getByText('Enter the NPD Code of the vendor', {exact: false})).toBeVisible();
  await dialog.getByLabel('NPD Code', {exact: true}).fill('ntr');
  await dialog.getByRole('button', {name: 'Save master', exact: true}).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].Profile).toMatchObject({SupplierID: null, NewSupplierName: 'New Trader', SupplierCode: 'NTR'});
});

test('an active ingredient needs a vendor; a blocked one does not', async ({page}) => {
  const {saves} = await setup(page);
  await page.getByRole('button', {name: 'Edit ingredient 1', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Edit ingredient', exact: true});
  await dialog.getByLabel('Vendor', {exact: true}).selectOption('');
  await dialog.getByRole('button', {name: 'Save master', exact: true}).click();
  await expect(dialog.getByText('Vendor is required for an active ingredient.', {exact: true})).toBeVisible();
  expect(saves).toHaveLength(0);
  await dialog.getByLabel('Status', {exact: true}).selectOption('Block');
  await dialog.getByRole('button', {name: 'Save master', exact: true}).click();
  await expect.poll(() => saves.length).toBe(1);
});

test('the list filters by group; there are no allergen or certificate filters', async ({page}) => {
  const {lists} = await setup(page);
  await expect(page.getByRole('button', {name: 'Edit ingredient 1', exact: true})).toHaveText('RM.FLV-0001-QAS');
  await expect(page.getByRole('columnheader', {name: /Internal code/})).toHaveCount(1);
  await expect(page.getByText('ING-1')).toHaveCount(0);
  await expect(page.getByRole('columnheader', {name: /Missing information/})).toBeVisible();
  await expect(page.getByRole('columnheader', {name: /Base UoM/})).toHaveCount(0);
  await expect(page.getByLabel('Allergen', {exact: true})).toHaveCount(0);
  await expect(page.getByLabel('Certificates', {exact: true})).toHaveCount(0);
  await page.getByLabel('Group', {exact: true}).selectOption('FLV');
  await page.getByRole('button', {name: 'Search', exact: true}).click();
  await expect.poll(() => lists.at(-1)!.searchParams.get('group')).toBe('FLV');
});

test('display-only users can open the record but not save', async ({page}) => {
  await setup(page, {access: 'display'});
  await page.getByRole('button', {name: 'Edit ingredient 1', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Edit ingredient', exact: true});
  await expect(dialog.getByRole('button', {name: 'Save master', exact: true})).toHaveCount(0);
  await expect(dialog.getByLabel('Description', {exact: true})).toBeDisabled();
});

test('a saved layout with the removed filters shows only the current ones', async ({page}) => {
  const layout = {
    columns: ['Description', 'GroupName'],
    sort: [{column: 'InternalCode', direction: 'asc'}],
    filters: ['search', 'status', 'group', 'qualification', 'certificate', 'allergen'],
    values: {allergen: 'Peanut', group: 'FLV'},
    page_size: 25
  };
  const {lists} = await setup(page, {settings: {shared_masters: {ingredients: layout}}});
  await expect(page.getByLabel('Group', {exact: true})).toBeVisible();
  await expect(page.getByLabel('Status', {exact: true})).toHaveCount(1);
  await expect(page.getByPlaceholder(/Name, code/)).toHaveCount(1);
  await expect.poll(() => lists.length).toBeGreaterThan(0);
  expect(lists.every(url => !url.searchParams.has('allergen'))).toBe(true);
});

for (const density of ['comfortable', 'compact'])
  test('allergen status and comments line up in ' + density + ' density', async ({page}) => {
    await setup(page);
    await page.evaluate(d => document.documentElement.setAttribute('data-density', d), density);
    await page.getByRole('button', {name: 'Edit ingredient 1', exact: true}).click();
    const dialog = page.getByRole('dialog', {name: 'Edit ingredient', exact: true});
    await dialog.getByRole('button', {name: 'Composition & allergens', exact: true}).click();
    const status = (await dialog.getByRole('group', {name: 'Allergen status', exact: true}).boundingBox())!,
      comments = (await dialog.getByLabel('Allergen comments', {exact: true}).boundingBox())!;
    expect(Math.abs(status.y - comments.y)).toBeLessThan(1);
    expect(Math.abs(status.height - comments.height)).toBeLessThan(1);
  });

for (const density of ['comfortable', 'compact'])
  test('growing boxes are as tall as one-line boxes beside them in ' + density + ' density', async ({page}) => {
    await setup(page);
    await page.evaluate(d => document.documentElement.setAttribute('data-density', d), density);
    await page.getByRole('button', {name: 'Edit ingredient 1', exact: true}).click();
    const dialog = page.getByRole('dialog', {name: 'Edit ingredient', exact: true});
    await dialog.getByRole('button', {name: 'Specification & safety', exact: true}).click();
    const grow = (await dialog.getByLabel('Shelf-life', {exact: true}).boundingBox())!,
      line = (await dialog.getByLabel('Moisture %', {exact: true}).boundingBox())!;
    expect(Math.abs(grow.y - line.y)).toBeLessThan(1);
    expect(Math.abs(grow.height - line.height)).toBeLessThan(1);
  });
