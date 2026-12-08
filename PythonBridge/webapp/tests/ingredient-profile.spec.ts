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
  Missing: 'SAP code, Allergens'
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
    {CertType: 'Kosher', CertStatus: 'Not required', ExpiryDate: '2020-01-01', Agency: null, CertName: null, Note: null}
  ],
  Documents: [{DocKey: 'Spec', Received: 'Y'}],
  Factories: [{Factory: 'CPC', SAPName: 'QA NAME', SAPCode: null}]
};
async function setup(page: Page, {access = 'edit'} = {}) {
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
    if (path.endsWith('/preferences')) return route.fulfill({json: {settings: {}, version: 0}});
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
          certificateStatuses: ['Certified', 'Not required'],
          expiryWarningDays: 60,
          documents: [{Code: 'Spec', Name: 'SPEC'}],
          suppliers: [{ID: 5, VendorName: 'QA Supplier', Status: 'Active', SupplierCode: 'QAS'}]
        }
      });
    if (path === '/api/npd/ingredients/1')
      return route.fulfill({
        json: {
          row,
          profile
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
  await page.screenshot({path: info.outputPath('ingredient-allergens.png')});
  await dialog.getByRole('button', {name: 'Specification & safety', exact: true}).click();
  await dialog.getByLabel('Shelf life (months)', {exact: true}).fill('24');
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
      ShelfLifeMonths: 24,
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
  await dialog.getByLabel('Halal expiry date', {exact: true}).fill('2099-12-31');
  await dialog.getByLabel('Halal agency', {exact: true}).fill('MUIS');
  await expect(dialog.getByRole('row', {name: /^Halal/})).toContainText('Valid');
  await page.screenshot({path: info.outputPath('ingredient-certificates.png')});
  await dialog.getByRole('button', {name: 'Documents', exact: true}).click();
  await expect(dialog.getByLabel('SPEC', {exact: true})).toHaveValue('Y');
  await dialog.getByRole('button', {name: 'Markets', exact: true}).click();
  await dialog.getByLabel('Does not comply with markets', {exact: true}).fill('ID');
  await dialog.getByRole('button', {name: 'Save master', exact: true}).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].Profile).toMatchObject({MarketNotComply: 'ID', Documents: [{DocKey: 'Spec', Received: 'Y'}]});
  expect(saves[0].Profile.Certificates).toContainEqual({
    CertType: 'Halal',
    CertStatus: null,
    ExpiryDate: '2099-12-31',
    Agency: 'MUIS',
    CertName: null,
    Note: null
  });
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

test('the list filters by allergen and group', async ({page}) => {
  const {lists} = await setup(page);
  await expect(page.getByRole('button', {name: 'Edit ingredient 1', exact: true})).toHaveText('RM.FLV-0001-QAS');
  await expect(page.getByRole('columnheader', {name: /Internal code/})).toHaveCount(1);
  await expect(page.getByText('ING-1')).toHaveCount(0);
  await expect(page.getByRole('columnheader', {name: /Missing information/})).toBeVisible();
  await expect(page.getByRole('columnheader', {name: /Base UoM/})).toHaveCount(0);
  await page.getByLabel('Allergen', {exact: true}).selectOption('Peanut');
  await page.getByLabel('Group', {exact: true}).selectOption('FLV');
  await page.getByRole('button', {name: 'Search', exact: true}).click();
  await expect.poll(() => lists.at(-1)!.searchParams.get('allergen')).toBe('Peanut');
  expect(lists.at(-1)!.searchParams.get('group')).toBe('FLV');
});

test('display-only users can open the record but not save', async ({page}) => {
  await setup(page, {access: 'display'});
  await page.getByRole('button', {name: 'Edit ingredient 1', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Edit ingredient', exact: true});
  await expect(dialog.getByRole('button', {name: 'Save master', exact: true})).toHaveCount(0);
  await expect(dialog.getByLabel('Description', {exact: true})).toBeDisabled();
});
