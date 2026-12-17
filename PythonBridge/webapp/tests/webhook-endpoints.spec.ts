import {expect, test, type Page} from '@playwright/test';

const url = 'https://prod-1.logic.azure.com/workflows/a?sig=secret';
async function setup(page: Page, admin = true) {
  const sent: {path: string; body: any}[] = [];
  const row = {
    IsEnabled: false,
    HasWebhook: false,
    Settings: {},
    UpdatedAt: null,
    UpdatedByName: null,
    RowVersion: null
  };
  const state: {rows: any[]; fail: string} = {
    fail: '',
    rows: [
      {...row, Purpose: 'email', Name: 'Email notifications', Description: 'Sends an email.'},
      {
        ...row,
        Purpose: 'attachments',
        Name: 'Attachments',
        Description: 'For attachments.',
        Copies: {Pending: 4, Failed: 1}
      }
    ]
  };
  await page.route('**/api/**', route => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (path.endsWith('/session'))
      return route.fulfill({
        json: {
          username: 'Admin',
          user_id: 1,
          is_admin: admin,
          scopes: [admin ? 'Admin' : 'Opportunity'],
          permissions: null
        }
      });
    if (path.endsWith('/preferences')) return route.fulfill({json: {settings: {}, version: 0}});
    if (path.startsWith('/api/administrator/webhooks')) {
      if (request.method() === 'GET') return route.fulfill({json: {rows: state.rows}});
      const body = request.postDataJSON();
      sent.push({path, body});
      if (state.fail) return route.fulfill({status: 502, json: {detail: state.fail}});
      if (path.endsWith('/copy-missing')) {
        const left = state.rows[1].Copies.Pending - 3;
        state.rows[1].Copies = {Pending: Math.max(0, left), Failed: 0};
        return route.fulfill({json: {copied: left > 0 ? 3 : 1, error: null, ...state.rows[1].Copies}});
      }
      if (path.endsWith('/test')) return route.fulfill({json: {status: 202}});
      state.rows = state.rows.map(r =>
        path.endsWith('/' + r.Purpose)
          ? {
              ...r,
              IsEnabled: body.IsEnabled,
              HasWebhook: body.WebhookURL === null ? r.HasWebhook : !!body.WebhookURL,
              Settings: body.Settings,
              UpdatedAt: '2026-12-17T08:00:00',
              UpdatedByName: 'Admin',
              RowVersion: 'v' + sent.length
            }
          : r
      );
      return route.fulfill({json: {saved: true}});
    }
    return route.fulfill({json: {rows: [], total: 0}});
  });
  await page.goto('./admin-webhooks');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  return {sent, state};
}

test('Admin sets up, tests and turns off the email endpoint', async ({page}, info) => {
  const {sent, state} = await setup(page);
  await page.getByRole('button', {name: 'Edit Email notifications'}).click();
  const dialog = page.getByRole('dialog', {name: 'Email notifications'}),
    save = dialog.getByRole('button', {name: 'Save', exact: true}),
    address = dialog.getByLabel('Power Automate URL');
  await dialog.getByLabel('Turned on').check();
  await expect(dialog.getByText('Enter the URL to turn this on.')).toBeVisible();
  await address.fill(url);
  await expect(address).toHaveAttribute('type', 'password');
  await expect(save).toBeDisabled();
  await dialog.getByLabel('Email domain').fill('company.com');
  await dialog.getByLabel('Send everything to').fill('me@company.com');
  await expect(dialog.getByRole('button', {name: 'Send test'})).toBeDisabled();
  await page.screenshot({path: info.outputPath('webhook.png')});
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(sent[0]).toEqual({
    path: '/api/administrator/webhooks/email',
    body: {
      RowVersion: null,
      IsEnabled: true,
      WebhookURL: url,
      Settings: {EmailDomain: 'company.com', TestTo: 'me@company.com', AppURL: null}
    }
  });
  await expect(page.getByRole('row', {name: /Email notifications/})).toContainText('On Test mode');

  await page.getByRole('button', {name: 'Edit Email notifications'}).click();
  await expect(address).toHaveValue('');
  await dialog.getByRole('button', {name: 'Send test'}).click();
  await expect(dialog.getByRole('status')).toContainText('HTTP 202');
  expect(sent[1]).toEqual({path: '/api/administrator/webhooks/email/test', body: {To: 'me@company.com'}});
  state.fail = 'Not sent: the flow answered 401.';
  await dialog.getByRole('button', {name: 'Send test'}).click();
  await expect(dialog.getByText('the flow answered 401')).toBeVisible();
  state.fail = '';
  // Other changes keep the saved URL.
  await dialog.getByLabel('Turned on').uncheck();
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(sent[3].body).toMatchObject({RowVersion: 'v1', IsEnabled: false, WebhookURL: null});

  await page.getByRole('button', {name: 'Edit Email notifications'}).click();
  await dialog.getByRole('button', {name: 'Remove the saved URL'}).click();
  await save.click();
  await expect(page.getByRole('row', {name: /Email notifications/})).toContainText('Not set up');
  expect(sent[4].body.WebhookURL).toBe('');
});

test('only Admin sees Power Automate', async ({page}) => {
  await setup(page, false);
  await expect(page.getByRole('heading', {name: 'Opportunities', exact: true})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Power Automate'})).toHaveCount(0);
});

test('Admin sets up SharePoint copies and sends the missing files', async ({page}, info) => {
  const {sent} = await setup(page),
    row = page.getByRole('row', {name: /Attachments/});
  await expect(row).not.toContainText('not in SharePoint');
  await page.getByRole('button', {name: 'Edit Attachments'}).click();
  const dialog = page.getByRole('dialog', {name: 'Attachments'});
  await expect(dialog.getByLabel('Email domain')).toHaveCount(0);
  await dialog.getByLabel('Power Automate URL').fill(url);
  await dialog.getByLabel('Turned on').check();
  await dialog.getByLabel('Base folder').fill('Presales');
  await expect(dialog.getByText('Files go to: Presales / Customer / Opportunity number')).toBeVisible();
  await dialog.getByRole('button', {name: 'Save', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  expect(sent[0].body.Settings).toEqual({BaseFolder: 'Presales'});
  await expect(row).toContainText('4 files are not in SharePoint yet (1 failed)');
  await page.screenshot({path: info.outputPath('copies.png')});
  await row.getByRole('button', {name: 'Copy now'}).click();
  await expect(row).not.toContainText('not in SharePoint');
  expect(sent.filter(s => s.path.endsWith('/copy-missing'))).toHaveLength(2);
  await page.getByRole('button', {name: 'Edit Attachments'}).click();
  await dialog.getByRole('button', {name: 'Send test'}).click();
  await expect(dialog.getByRole('status')).toContainText('_Test folder');
});
