import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { qrCanvas, readVisibleQrPayload, simulateSlowIceGathering } from './qr';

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

test('settings persist and STUN is on by default', async ({ page }) => {
  await page.goto('./#/settings');
  await expect(page.locator('#set-stun')).toBeChecked();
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

test('pairing uses QR scanning and has no manual code-entry fields', async ({ page }) => {
  await page.goto('./#/receive');
  await expect(page.getByRole('heading', { name: 'Scan the sender’s QR code' })).toBeVisible();
  await expect(page.locator('textarea')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Scan sender QR' })).toBeVisible();

  await page.goto('./#/send');
  await expect(page.locator('textarea')).toHaveCount(0);
  await page.locator('input[type=file]:not([webkitdirectory])').setInputFiles({ name: 'pair.txt', mimeType: 'text/plain', buffer: Buffer.from('pair') });
  await page.getByRole('button', { name: 'Create connection' }).click();
  // The QR only exists after ICE gathering (up to ICE_GATHER_TIMEOUT_MS with default STUN): wait for it, then decode it.
  expect(await readVisibleQrPayload(page)).toMatch(/^FD1\./);
  await expect(page.getByRole('link', { name: 'Scan receiver QR' })).toBeVisible();
});

test('sender QR stays hidden while slow ICE gathering runs, then is visible and decodable (default STUN settings)', async ({ page }) => {
  // Public STUN is on by default and can answer slowly; hold gathering just inside the app's ceiling.
  await simulateSlowIceGathering(page, 5_500);
  await page.goto('./#/send');
  await page.locator('input[type=file]:not([webkitdirectory])').setInputFiles({ name: 'slow.txt', mimeType: 'text/plain', buffer: Buffer.from('slow') });
  await page.getByRole('button', { name: 'Create connection' }).click();
  // While gathering is held open there must be no blank QR box and no false "expired" message.
  await expect(page.getByText('Preparing your QR code…')).toBeVisible();
  await expect(qrCanvas(page)).toBeHidden();
  await expect(page.getByText(/has expired/)).toHaveCount(0);
  // Once gathering finishes the QR is drawn, visible and decodable. Waits on the real condition, not a sleep.
  expect(await readVisibleQrPayload(page)).toMatch(/^FD1\./);
  await expect(page.getByText('Preparing your QR code…')).toBeHidden();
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
