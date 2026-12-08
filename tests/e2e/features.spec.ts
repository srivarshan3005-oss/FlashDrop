/**
 * Real-browser verification of two features that previously had no browser test: the aggregate throughput dashboard (feature 10)
 * and paste-to-send (feature 23). Chromium, separate contexts, real RTCPeerConnection over loopback, real Worker on workerd.
 * Not covered: real separate networks or phones.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { installQrCamera, readVisibleQrPayload } from './qr';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const LOBBY_LABEL = 'Scan this QR code to join this sender (several devices can scan it)';

async function open(browser: Browser, name: string, viewport?: { width: number; height: number }) {
  const ctx = await browser.newContext(viewport ? { viewport } : {});
  await ctx.addInitScript((n) => {
    localStorage.setItem('flashdrop.settings.v3', JSON.stringify({ deviceName: n, theme: 'light', useStun: false, chunkKiB: 64, historyDays: 30 }));
    delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
    delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
  }, name);
  const page = await ctx.newPage();
  await page.goto('./');
  return { ctx, page };
}
const go = (p: Page, hash: string) => p.evaluate((h) => { location.hash = h; }, hash);
async function pick(sender: Page, buf: Buffer, name = 'm.bin') {
  await go(sender, '#/send');
  await sender.locator('input[type=file]:not([webkitdirectory])').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: buf });
}
async function scan(receiver: Page, sender: Page, label: string) {
  const url = await sender.getByLabel(label).evaluate((el: HTMLCanvasElement) => el.toDataURL('image/png'));
  await installQrCamera(receiver, url);
  await go(receiver, '#/scan');
}
async function downloaded(page: Page, name: string) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator(`a[download="${name}"]`).click()]);
  return sha(readFileSync(await dl.path()));
}

const pasteFiles = (page: Page, files: { name: string; type: string; text: string }[]) =>
  page.evaluate((fs) => {
    const dt = new DataTransfer();
    for (const f of fs) dt.items.add(new File([f.text], f.name, { type: f.type }));
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    document.dispatchEvent(ev);
    return ev.defaultPrevented;
  }, files);

test('#23 paste-to-send: pasted files and screenshots are added, named sensibly, and really transfer', async ({ browser }) => {
  test.setTimeout(120_000);
  const a = await open(browser, 'Paste sender');
  const b = await open(browser, 'Paste receiver');
  await go(a.page, '#/send');
  // a screenshot has the generic name image.png: it gets a timestamped name; a real name is kept
  expect(await pasteFiles(a.page, [{ name: 'image.png', type: 'image/png', text: 'png-bytes' }, { name: 'notes.txt', type: 'text/plain', text: 'hello from the clipboard' }])).toBe(true);
  await expect(a.page.getByText('Added 2 pasted items.')).toBeVisible();
  await expect(a.page.getByText('notes.txt').first()).toBeVisible();
  await expect(a.page.getByText(/pasted-\d{8}-\d{6}\.png/).first()).toBeVisible();
  await expect(a.page.getByText('image.png', { exact: true })).toHaveCount(0);
  // an empty clipboard (text only) changes nothing and is not swallowed
  expect(await a.page.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/plain', 'just text'); const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); document.dispatchEvent(ev); return ev.defaultPrevented; })).toBe(false);
  await a.page.getByRole('button', { name: 'Create QR code' }).click();
  const PAIR_LABEL = 'Scan this QR code to pair devices';
  await readVisibleQrPayload(a.page, PAIR_LABEL); // wait until the QR is actually drawn and decodable
  await scan(b.page, a.page, PAIR_LABEL);
  await expect(b.page.locator('#review-files')).toContainText('notes.txt', { timeout: 20_000 });
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 60_000 });
  expect(await downloaded(b.page, 'notes.txt')).toBe(sha(Buffer.from('hello from the clipboard')));
  await a.ctx.close();
  await b.ctx.close();
});

test('#10 aggregate throughput dashboard: counts, measured combined speed, peak and graph for several receivers', async ({ browser }) => {
  test.setTimeout(150_000);
  const a = await open(browser, 'Dash sender');
  const r1 = await open(browser, 'Dash One');
  const r2 = await open(browser, 'Dash Two');
  await pick(a.page, randomBytes(24 * 1024 * 1024), 'dash.bin');
  await a.page.locator('#opt-multi').check();
  await a.page.getByRole('button', { name: /Open lobby/ }).click();
  await readVisibleQrPayload(a.page, LOBBY_LABEL);
  await scan(r1.page, a.page, LOBBY_LABEL);
  await scan(r2.page, a.page, LOBBY_LABEL);
  await expect(a.page.locator('#hub-slots').getByText('Dash One')).toBeVisible({ timeout: 20_000 });
  await expect(a.page.locator('#hub-slots').getByText('Dash Two')).toBeVisible({ timeout: 20_000 });
  const stat = (label: string) => a.page.locator('#hub-panel .stat', { hasText: label }).locator('b');
  // before any transfer: honest empty values, nothing invented
  await expect(stat('Delivered')).toHaveText('0');
  await expect(stat('Peak combined')).toHaveText('–');
  await a.page.getByRole('button', { name: 'Approve' }).first().click();
  await a.page.getByRole('button', { name: 'Approve' }).first().click();
  for (const r of [r1, r2]) {
    await expect(r.page.getByRole('heading', { name: 'Incoming files' })).toBeVisible({ timeout: 40_000 });
    await r.page.getByRole('button', { name: 'Accept', exact: true }).click();
  }
  await expect(stat('Delivered')).toHaveText('2', { timeout: 90_000 });
  await expect(stat('Failed')).toHaveText('0');
  await expect(stat('Receiving now')).toHaveText('0');
  // the peak combined speed was measured while sending and is kept after the transfers end
  await expect(stat('Peak combined')).toHaveText(/\d[\d.,]*\s*(KB|MB|GB)\/s/);
  await expect(a.page.locator('#hub-panel svg[aria-label="Combined speed over time"]')).toBeVisible();
  for (const r of [r1, r2]) await expect(r.page.getByText('Received and verified')).toBeVisible({ timeout: 30_000 });
  await a.ctx.close(); await r1.ctx.close(); await r2.ctx.close();
});
