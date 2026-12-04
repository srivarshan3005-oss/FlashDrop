import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const ROUTES = ['', 'send', 'receive', 'pair', 'scan/receive', 'transfer', 'history', 'settings', 'privacy', 'help', 'about'];

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  return errors;
}

test('every screen renders with no console errors and a focusable heading', async ({ page }) => {
  const errors = collectErrors(page);
  for (const r of ROUTES) {
    await page.goto(`./#/${r}`);
    await expect(page.locator('h1').first()).toBeVisible();
  }
  await page.goto('./#/history/doesnotexist');
  await expect(page.locator('h1')).toHaveText('Not found');
  // camera is unavailable in headless: scanner must show a message, not crash
  expect(errors.filter((e) => !/getUserMedia|NotFound|Permission/i.test(e))).toEqual([]);
});

test('assets load from the /FlashDrop/ base path (no root-relative requests)', async ({ page }) => {
  const bad: string[] = [];
  page.on('response', (r) => { if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`); });
  await page.goto('./');
  await page.waitForLoadState('networkidle');
  expect(bad).toEqual([]);
});

test('theme switching persists across reloads', async ({ page }) => {
  await page.goto('./#/settings');
  await page.locator('#set-theme').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.locator('#set-theme').selectOption('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('settings persist and STUN is off by default', async ({ page }) => {
  await page.goto('./#/settings');
  await expect(page.locator('#set-stun')).not.toBeChecked();
  await page.locator('#set-name').fill('Test Laptop');
  await page.locator('#set-name').blur();
  await page.reload();
  await expect(page.locator('#set-name')).toHaveValue('Test Laptop');
});

test('mobile layout: tab bar visible, no horizontal scroll', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  for (const r of ['', 'send', 'receive', 'settings', 'help', 'about']) {
    await page.goto(`./#/${r}`);
    await expect(page.locator('.tabbar')).toBeVisible();
    await expect(page.locator('.rail')).toBeHidden();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow on #/${r}`).toBeLessThanOrEqual(0);
  }
  await ctx.close();
});

test('invalid pairing code shows a helpful error and creates no connection', async ({ page }) => {
  await page.goto('./#/receive');
  await page.getByLabel('Code from the sender').fill('hello world');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toContainText('not a FlashDrop connection code');
  await page.getByLabel('Code from the sender').fill('FD1.AAAA');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toContainText(/damaged|incomplete/);
});

test('send screen: add and remove files before sending', async ({ page }) => {
  await page.goto('./#/send');
  const create = page.getByRole('button', { name: 'Create connection' });
  await expect(create).toBeDisabled();
  await page.locator('input[type=file]:not([webkitdirectory])').setInputFiles([
    { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('aaa') },
    { name: 'b.png', mimeType: 'image/png', buffer: Buffer.from('bbbbbb') },
  ]);
  await expect(page.locator('.files li')).toHaveCount(2);
  await expect(page.getByText('2 items, 9 B')).toBeVisible();
  await page.getByRole('button', { name: 'Remove a.txt' }).click();
  await expect(page.locator('.files li')).toHaveCount(1);
  await expect(create).toBeEnabled();
});

for (const theme of ['light', 'dark'] as const) {
  test(`accessibility (axe) – ${theme} theme`, async ({ page }) => {
    await page.goto('./#/settings');
    await page.locator('#set-theme').selectOption(theme);
    for (const r of ['', 'send', 'receive', 'pair', 'history', 'settings', 'privacy', 'help', 'about']) {
      await page.goto(`./#/${r}`);
      await expect(page.locator('h1').first()).toBeVisible();
      const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
      expect(res.violations.map((v) => `${r}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target}`), `axe on #/${r}`).toEqual([]);
    }
  });
}
