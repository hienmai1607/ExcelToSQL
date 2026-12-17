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
  const state: {rows: any[]; emails: any[]; fail: string} = {
    fail: '',
    emails: [],
    rows: [
      {
        ...row,
        Purpose: 'email',
        Name: 'Email notifications',
        Description: 'Sends an email.',
        Events: [
          {Key: 'PackagingRequestCreated', name: 'New Packaging Request', recipients: 'Packaging Managers'},
          {Key: 'RecipeReturned', name: 'Recipe Sheet returned by the manager', recipients: 'PIC'}
        ]
      },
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
      if (path.endsWith('/email/messages')) {
        const status = new URL(request.url()).searchParams.get('status');
        const rows = state.emails.filter(e => !status || e.Status === status);
        return route.fulfill({json: {rows, total: rows.length}});
      }
      if (request.method() === 'GET') return route.fulfill({json: {rows: state.rows}});
      const body = request.postDataJSON();
      sent.push({path, body});
      if (state.fail) return route.fulfill({status: 502, json: {detail: state.fail}});
      if (path.endsWith('/send-again')) {
        state.emails[0] = {...state.emails[0], Status: 'Waiting', Attempts: 0, Error: null};
        return route.fulfill({json: {queued: true}});
      }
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
  await dialog.getByLabel('BCC every email to').fill('admin@company.com');
  await expect(dialog.getByText('add bcc to the flow')).toBeVisible();
  await dialog.getByLabel('Text before the subject').fill('[TEST]');
  await dialog.getByLabel('Send everything to').fill('me@company.com');
  await expect(dialog.getByText('Not used in test mode.')).toBeVisible();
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
      Settings: {
        EmailDomain: 'company.com',
        TestTo: 'me@company.com',
        Bcc: 'admin@company.com',
        SubjectMark: '[TEST]',
        AppURL: null,
        Off: []
      }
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

test('Admin switches off one email and sends a failed one again', async ({page}, info) => {
  const {sent, state} = await setup(page);
  const email = {CreatedAt: '2026-12-17T08:00:00', NextAttemptAt: null, Event: 'New Packaging Request'};
  state.rows[0] = {
    ...state.rows[0],
    IsEnabled: true,
    HasWebhook: true,
    Settings: {EmailDomain: 'company.com'},
    UpdatedAt: '2026-12-17T08:00:00',
    UpdatedByName: 'Admin',
    RowVersion: 'v'
  };
  state.emails = [
    {
      ...email,
      ID: 2,
      To: 'boss',
      Subject: 'New Packaging Request PCR-2 - Northstar',
      Status: 'Failed',
      Attempts: 8,
      SentAt: null,
      Error: 'the flow answered 401'
    },
    {
      ...email,
      ID: 1,
      To: 'a@company.com;b@company.com',
      Subject: 'New Packaging Request PCR-1 - Northstar',
      Status: 'Sent',
      Attempts: 1,
      SentAt: '2026-12-17T08:00:05',
      Error: null
    }
  ];
  await page.getByRole('button', {name: 'Refresh Power Automate'}).click();
  const log = page.getByRole('region', {name: 'Emails'}),
    failed = log.getByRole('row', {name: /PCR-2/});
  await expect(log.getByRole('row', {name: /PCR-1/})).toContainText('a@company.com, b@company.com');
  await expect(failed).toContainText('Attempt 8: the flow answered 401.');
  await page.screenshot({path: info.outputPath('emails.png')});
  await log.getByLabel('Status').selectOption('Failed');
  await expect(log.getByRole('row', {name: /PCR-1/})).toHaveCount(0);
  await failed.getByRole('button', {name: /Send again/}).click();
  await expect(log.getByText('No emails.')).toBeVisible();
  expect(sent[0].path).toBe('/api/administrator/webhooks/email/messages/2/send-again');

  await page.getByRole('button', {name: 'Edit Email notifications'}).click();
  const dialog = page.getByRole('dialog', {name: 'Email notifications'});
  await dialog.getByLabel('New Packaging Request').uncheck();
  await dialog.locator('.webhook-events').scrollIntoViewIfNeeded();
  await page.screenshot({path: info.outputPath('switches.png')});
  await dialog.getByRole('button', {name: 'Save', exact: true}).click();
  await expect(page.getByRole('row', {name: /Email notifications/})).toContainText('1 switched off');
  expect(sent[1].body.Settings.Off).toEqual(['PackagingRequestCreated']);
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
