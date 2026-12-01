import {test, expect, type Page} from '@playwright/test';

// ofi theme: Light / Dark / System choice saved in the profile, tokens switch every surface, brand logo.
async function mock(page: Page, settings: Record<string, unknown> = {}) {
  let profile = {settings: {dark: false, nav_hidden: false, ...settings}, version: 0};
  const saved: any[] = [];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session'))
      return route.fulfill({json: {username: 'Alice', scopes: ['Customer'], is_admin: false}});
    if (path.endsWith('/preferences')) {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        saved.push(body.settings);
        profile = {settings: body.settings, version: profile.version + 1};
      }
      return route.fulfill({json: profile});
    }
    return route.fulfill({json: {rows: [], total: 0, page: 1}});
  });
  return saved;
}
const signIn = async (page: Page) => {
  await page.goto('./');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await expect(page.getByLabel('Colour theme', {exact: true})).toBeEnabled();
};
const token = (page: Page, name: string) =>
  page.evaluate(n => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
const background = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate(el => getComputedStyle(el).backgroundColor);

test('the sidebar shows the ofi logo and plum brand on a light surface', async ({page}) => {
  await mock(page);
  await signIn(page);
  const logo = page.locator('.sidebar .brand img');
  await expect(logo).toHaveAttribute('alt', 'ofi');
  expect(await logo.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await token(page, '--primary')).toBe('#860064');
  expect(await background(page, '.sidebar')).toBe('rgb(255, 255, 255)');
  // The active page uses the soft plum selection with the orange marker.
  const active = page.locator('.sidebar nav button.active');
  expect(await active.evaluate(el => getComputedStyle(el).boxShadow)).toContain('rgb(248, 141, 43)');
});

test('choosing Dark switches every token, saves the choice and survives a reload', async ({page}) => {
  const saved = await mock(page);
  await signIn(page);
  await page.getByLabel('Colour theme', {exact: true}).selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await background(page, '.sidebar')).toBe('rgb(29, 24, 28)');
  expect(await background(page, 'body')).toBe('rgb(20, 16, 19)');
  expect(saved.at(-1)).toMatchObject({theme: 'dark', dark: true});
  await page.reload();
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByLabel('Colour theme', {exact: true})).toHaveValue('dark');
});

test('System follows the operating system and changes with it', async ({page}) => {
  await page.emulateMedia({colorScheme: 'dark'});
  const saved = await mock(page, {theme: 'system'});
  await signIn(page);
  await expect(page.getByLabel('Colour theme', {exact: true})).toHaveValue('system');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({colorScheme: 'light'});
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(saved).toHaveLength(0);
});

test('profiles saved before the choice existed keep their dark setting', async ({page}) => {
  await mock(page, {dark: true});
  await signIn(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByLabel('Colour theme', {exact: true})).toHaveValue('dark');
});

test('the sign-in page follows the operating system before the profile loads', async ({page}) => {
  await page.emulateMedia({colorScheme: 'dark'});
  await mock(page);
  await page.goto('./');
  await expect(page.locator('.login-brand img')).toHaveAttribute('alt', 'ofi');
  expect(await background(page, 'body')).toBe('rgb(20, 16, 19)');
});

test('Compact density tightens table rows and is saved in the profile', async ({page}, info) => {
  const saved = await mock(page);
  await signIn(page);
  const header = page.locator('main th').first();
  await expect(page.locator('html')).toHaveAttribute('data-density', 'comfortable');
  const comfortable = await header.evaluate(el => parseFloat(getComputedStyle(el).paddingTop));
  await page.getByLabel('Density', {exact: true}).selectOption('compact');
  await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
  expect(await header.evaluate(el => parseFloat(getComputedStyle(el).paddingTop))).toBeLessThan(comfortable);
  expect(saved.at(-1)).toMatchObject({density: 'compact'});
  await page.locator('.sidebar-account').screenshot({path: info.outputPath('sidebar-footer.png')});
});
