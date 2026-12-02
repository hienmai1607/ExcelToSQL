import {test, expect, type Page} from '@playwright/test';

// Use Packaging Config (166): start a response from an accepted config, preview per section, Undo, and the
// chip that says whether Sales acceptance will reuse a config or create a new one.
const rv = 'AAAAAAAAAAE=';
const orders = ['Primary', 'Secondary'];
async function setup(
  page: Page,
  match: {Status: string; ConfigNumber: string | null} = {Status: 'New', ConfigNumber: null}
) {
  const writes: any[] = [],
    previews: any[] = [],
    suggestionReads: URL[] = [],
    itemReads: URL[] = [],
    matchCalls: URL[] = [];
  const row: any = {
    RequestID: 1,
    ItemID: 1,
    OpportunityItemID: 101,
    ProductID: 7,
    ProductCode: 'PRD-7',
    ProductName: 'Cashew 400g',
    WeightGrams: '400',
    ItemStage: 'Working',
    PICUserID: 1,
    PIC: 'PIC',
    ItemRowVersion: rv,
    RequestedLayerCount: 2,
    ResponseLayerCount: 2,
    ResponseDefaultsInitialized: true,
    FirstPMType: 'Jar',
    SecondPMType: 'Carton',
    UnitsPerCarton: 6,
    ConfigurationRequest: 'Pallet load',
    // The item read carries the Packaging Config status when the editor asks for it (config_match=true).
    PackagingConfigMatch: {ItemID: 1, ...match}
  };
  const suggestion = (ID: number, reasons: string[], sections: string[]) => ({
    ID,
    ConfigNumber: 'PKC-' + String(ID).padStart(10, '0'),
    ConfigType: 'Single',
    ChildCount: 0,
    ProductCode: 'PRD-7',
    SourceProductCode: 'PRD-7',
    ProductName: 'Cashew 400g',
    SourceItemID: 500 + ID,
    LayerStart: 1,
    LayerCount: 2,
    FirstPMType: 'Glass jar',
    SecondPMType: 'Shipper 12',
    PalletSize: '1000x1200mm',
    PalletStacking: 'Single',
    CartonsPerLayer: 20,
    LayersPerPallet: 5,
    NetWeightGrams: 400,
    UsageCount: 3,
    LastUsedAt: '2026-11-30T08:00:00',
    Reasons: reasons,
    sections
  });
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (path.endsWith('/session'))
      return route.fulfill({json: {username: 'Admin', user_id: 1, is_admin: true, scopes: ['Admin']}});
    if (path.endsWith('/preferences')) return route.fulfill({json: {settings: {}, version: 0}});
    if (path === '/api/workbench/requests')
      return route.fulfill({
        json: {rows: [{RequestID: 1, RequestNumber: 'PCR-1', RequestStatus: 'Open', ItemCount: 1}], total: 1}
      });
    if (path === '/api/packaging/requests') {
      itemReads.push(url);
      return route.fulfill({json: {rows: [row], total: 1}});
    }
    if (path === '/api/packaging/lookups')
      return route.fulfill({
        json: {
          packagingTypes: [
            ['Jar', 'Primary'],
            ['Glass jar', 'Primary'],
            ['Carton', 'Secondary'],
            ['Shipper 12', 'Secondary']
          ].map(([PackagingType, order], i) => ({
            ID: i + 1,
            PackagingType,
            PackagingOrders: [order],
            ParentTypeID: null,
            Status: 'Active',
            Shipping: true
          })),
          pallets: []
        }
      });
    if (path === '/api/packaging-configs/match') {
      matchCalls.push(url);
      return route.fulfill({json: {items: [{ItemID: 1, ...match}]}});
    }
    if (path.endsWith('/config-suggestions')) {
      suggestionReads.push(url);
      return route.fulfill({
        json: {
          rows: [
            suggestion(12, ['Same product', 'Same net weight', 'Same layers'], [...orders, 'Palletization']),
            suggestion(4, [], ['Tertiary'])
          ]
        }
      });
    }
    if (path.endsWith('/copy-references/preview')) {
      const body = route.request().postDataJSON();
      previews.push(body);
      const sections: any = {};
      for (const [section, source] of Object.entries(body.sections))
        sections[section] =
          section === 'Palletization'
            ? {
                SourceItemID: source,
                values: {ResponsePalletSize: '1000x1200mm', PalletPricingJSON: ''},
                materials: [],
                warnings: []
              }
            : {
                SourceItemID: source,
                input: null,
                result: null,
                values: {
                  [section === 'Primary' ? 'FirstPMType' : 'SecondPMType']:
                    section === 'Primary' ? 'Glass jar' : 'Shipper 12',
                  ...(section === 'Secondary' ? {UnitsPerCarton: '12'} : {}),
                  [section + 'PricePerUnit']: '2'
                },
                materials: [],
                warnings: section === 'Primary' ? ['Primary: no applicable price; the price is blank.'] : []
              };
      return route.fulfill({json: {sections}});
    }
    if (path === '/api/packaging/response/batch') {
      const body = route.request().postDataJSON();
      writes.push(body);
      return route.fulfill({
        json: {results: body.rows.map((r: any) => ({RowNum: r.RowNum, NewID: r.ID, NewRowVersion: rv, Status: 'OK'}))}
      });
    }
    return route.fulfill({json: {rows: [], total: 0}});
  });
  await page.goto('./');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.getByRole('button', {name: 'Packaging Requests', exact: true}).click();
  await page.getByRole('button', {name: 'Edit request PCR-1', exact: true}).click();
  const editor = page.getByRole('dialog', {name: 'Edit Packaging request', exact: true});
  return {editor, writes, previews, suggestionReads, itemReads, matchCalls};
}

test('suggestions explain the match, the preview lists sections, and copying fills only the draft', async ({
  page
}, info) => {
  const {editor, writes, previews, suggestionReads} = await setup(page);
  await editor.getByRole('button', {name: 'Start from for item 1', exact: true}).click();
  const picker = page.getByRole('dialog', {name: 'Start from', exact: true});
  const best = picker.getByRole('radio', {name: 'Use PKC-0000000012', exact: true});
  await expect(best).toContainText('Same product');
  await expect(best).toContainText('Same net weight');
  await expect(best).toContainText('Used 3×');
  // A config without any of this response's sections cannot be chosen.
  await expect(picker.getByRole('radio', {name: 'Use PKC-0000000004', exact: true})).toBeDisabled();
  expect(suggestionReads[0].searchParams.get('layers')).toBe('2');
  await best.click();
  const preview = picker.getByRole('region', {name: 'Sections to copy'});
  await expect(preview.getByRole('rowheader', {name: 'Primary'})).toBeVisible();
  await expect(preview).toContainText('Shipper 12');
  await expect(preview).toContainText('Primary: no applicable price; the price is blank.');
  // Only the layer type and units differ; the re-resolved price is not counted as a configuration change.
  await expect(preview.getByRole('row', {name: /Secondary/})).toContainText('2 fields change');
  expect(previews[0]).toEqual({LayerCount: 2, sections: {Primary: 512, Secondary: 512, Palletization: 512}});
  await page.screenshot({path: info.outputPath('use-packaging-config.png')});
  await preview.getByRole('checkbox', {name: 'Copy Palletization'}).uncheck();
  await picker.getByRole('button', {name: 'Copy 2 sections', exact: true}).click();
  await expect(picker).toHaveCount(0);
  await expect(editor.getByText(/Copied from PKC-0000000012 \(Primary, Secondary\)/)).toBeVisible();
  expect(writes).toHaveLength(0);
  await editor.getByRole('button', {name: 'Review & save', exact: true}).click();
  await page.getByRole('button', {name: 'Confirm save', exact: true}).click();
  await expect.poll(() => writes.length).toBe(1);
  const saved = writes[0].rows[0];
  expect(saved.UnitsPerCarton).toBe('12');
  expect(saved.SecondPMType).toBe('Shipper 12');
  expect(Object.keys(JSON.parse(saved.ReferenceSetupJSON)).sort()).toEqual(['Primary', 'Secondary']);
});

test('Undo copy restores the draft as it was', async ({page}) => {
  const {editor} = await setup(page);
  const save = editor.getByRole('button', {name: 'Review & save', exact: true});
  await expect(save).toBeDisabled();
  await editor.getByRole('button', {name: 'Start from for item 1', exact: true}).click();
  const picker = page.getByRole('dialog', {name: 'Start from', exact: true});
  await picker.getByRole('radio', {name: 'Use PKC-0000000012', exact: true}).click();
  await picker.getByRole('button', {name: 'Copy 3 sections', exact: true}).click();
  await expect(save).toBeEnabled();
  await editor.getByRole('button', {name: 'Undo copy', exact: true}).click();
  await expect(editor.getByText(/Copied from PKC-/)).toHaveCount(0);
  await expect(save).toBeDisabled();
});

test('the item says when Sales acceptance will reuse a config, and links to it', async ({page}, info) => {
  const {editor, itemReads, matchCalls} = await setup(page, {Status: 'Matches', ConfigNumber: 'PKC-0000000012'});
  const chip = editor.getByRole('button', {name: 'Matches PKC-0000000012 · reused on acceptance', exact: true});
  await expect(chip).toBeVisible();
  // One read: the status comes with the items, not from a second request.
  expect(itemReads.every(u => u.searchParams.get('config_match') === 'true')).toBe(true);
  expect(matchCalls).toHaveLength(0);
  await page.screenshot({path: info.outputPath('config-match-chip.png')});
  await chip.click();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/workbench/packaging-configs/PKC-0000000012');
});

test('a changed copy says a new config will be created', async ({page}) => {
  const {editor} = await setup(page, {Status: 'Changed', ConfigNumber: 'PKC-0000000012'});
  await expect(
    editor.getByRole('button', {name: 'Changed from PKC-0000000012 · new config on acceptance', exact: true})
  ).toBeVisible();
});

test('the item header groups actions: labelled Submit, Start from… and More with Cancel last', async ({page}, info) => {
  const {editor} = await setup(page);
  await expect(editor.getByRole('button', {name: 'Submit 1', exact: true})).toHaveText('Submit');
  // Assign appears only after choosing a different PIC.
  await expect(editor.getByRole('button', {name: 'Assign PIC for item 1', exact: true})).toHaveCount(0);
  // One Start from… for both sources: Packaging Configs first, any saved response on request.
  await editor.getByRole('button', {name: 'Start from for item 1', exact: true}).click();
  const start = page.getByRole('dialog', {name: 'Start from', exact: true});
  await expect(start.getByRole('button', {name: 'Packaging Configs', exact: true})).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(start.getByRole('button', {name: 'Any saved response', exact: true})).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  await page.screenshot({path: info.outputPath('item-header-start-from.png')});
  await start.getByRole('button', {name: 'Close Start from', exact: true}).click();
  await expect(start).toHaveCount(0);
  await editor.getByRole('button', {name: 'More actions for item 1', exact: true}).click();
  const more = editor.getByRole('menu', {name: 'More actions for item 1'});
  await expect(more.getByRole('menuitem')).toHaveText(['Saved pricing history', 'Cancel request item…']);
  await page.screenshot({path: info.outputPath('item-header-more.png')});
  await more.getByRole('menuitem', {name: 'Cancel request item 1', exact: true}).click();
  await expect(page.getByRole('dialog', {name: 'Confirm response action'})).toContainText('Cancel request item?');
});
