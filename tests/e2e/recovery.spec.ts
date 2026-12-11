/**
 * Resumable-receiving browser tests (Chromium, separate contexts, real RTCPeerConnection over loopback in Local mode,
 * real OPFS). NOT RUN in the environment where they were written (no Playwright/Vite available); see
 * docs/IMPLEMENTATION-STATUS.md. Not covered: Android Chrome, quota-full devices, OS-level browser kills, real networks.
 * The save dialog is removed (as on Android) so the receiver uses private storage, which is what enables recovery.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const REC_KEY = 'flashdrop.recovery.v1';
const SIZE = 40 * 1024 * 1024; // several 8 MiB segments

async function open(browser: Browser, name: string, ctx?: BrowserContext) {
  const c = ctx ?? (await browser.newContext());
  await c.addInitScript((n) => {
    localStorage.setItem('flashdrop.settings.v3', JSON.stringify({ deviceName: n, theme: 'light', useStun: false, chunkKiB: 64, historyDays: 30, recovery: 'auto' }));
    delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
    delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
  }, name);
  const page = await c.newPage();
  await page.goto('./');
  return { ctx: c, page };
}
const go = (p: Page, hash: string) => p.evaluate((h) => { location.hash = h; }, hash);
async function pick(sender: Page, buf: Buffer, name = 'm.bin') {
  await go(sender, '#/send');
  await sender.locator('input[type=file]:not([webkitdirectory])').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: buf });
}
/** Local mode pairing by exchanging two codes (no signaling server). Leaves the receiver on its "Incoming files" screen. */
async function localPair(a: Page, b: Page) {
  await a.locator('#mode-local').click();
  await a.getByRole('button', { name: /Create local code/ }).click();
  await a.locator('#local-step #show-code').click();
  const offer = await a.locator('#local-step textarea[aria-label="Local code"]').inputValue();
  await go(b, '#/receive');
  await b.locator('summary', { hasText: 'Camera not working' }).click();
  await b.locator('#local-start').click();
  await b.locator('#local-offer').fill(offer);
  await b.locator('#local-answer').click();
  await b.locator('#recv-local #show-code').click();
  const answer = await b.locator('#recv-local textarea[aria-label="Local code"]').inputValue();
  await a.locator('#local-reply').fill(answer);
  await a.locator('#local-connect').click();
  await expect(b.getByRole('heading', { name: 'Incoming files' })).toBeVisible({ timeout: 30_000 });
}
const segFiles = (p: Page) => p.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const out: string[] = [];
  for await (const k of root.keys()) if (k.startsWith('flashdrop-rec-')) out.push(k);
  return out;
});
const records = (p: Page) => p.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]') as { id: string; size: number; state: string; segLens: number[] }[], REC_KEY);
async function downloaded(page: Page, name: string) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator(`a[download="${name}"]`).click()]);
  return sha(readFileSync(await dl.path()));
}
/** Start a transfer, let some data land, pause it, then kill the sender's browser context to interrupt it. */
async function interrupt(browser: Browser, data: Buffer, receiverCtx?: BrowserContext) {
  const a = await open(browser, 'Sender');
  const b = await open(browser, 'Receiver', receiverCtx);
  await pick(a.page, data);
  await localPair(a.page, b.page);
  await b.page.locator('#accept-more').click();
  await expect.poll(async () => (await segFiles(b.page)).length, { timeout: 60_000 }).toBeGreaterThan(0);
  await b.page.getByRole('button', { name: 'Pause', exact: true }).click();
  await a.ctx.close(); // the connection is gone; the receiver must keep what it has
  await expect(b.page.getByText(/connection closed|did not survive|failed/i).first()).toBeVisible({ timeout: 30_000 });
  return b;
}

test('interrupt, reload the browser, see it in Recovery, resume on a NEW connection, hash matches', async ({ browser }) => {
  const data = randomBytes(SIZE);
  const b = await interrupt(browser, data);
  const before = await records(b.page);
  expect(before).toHaveLength(1);
  expect(before[0].state).toBe('partial');
  const stored = before[0].segLens.reduce((x, y) => x + y, 0);
  expect(stored).toBeGreaterThan(0);
  expect(stored).toBeLessThan(SIZE);

  await b.page.reload();
  await go(b.page, '#/recover');
  await expect(b.page.getByText('m.bin').first()).toBeVisible();
  await expect(b.page.getByText(/% stored/)).toBeVisible();

  const a2 = await open(browser, 'Sender again');
  await pick(a2.page, data);
  await localPair(a2.page, b.page);
  await b.page.locator('#accept-more').click();
  await expect(a2.page.getByText(/Delivered to .* and verified/)).toBeVisible({ timeout: 120_000 });
  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 60_000 });
  expect(await downloaded(b.page, 'm.bin')).toBe(sha(data));
  await a2.ctx.close(); await b.ctx.close();
});

test('a changed source file is never continued: the file is sent again and the final hash is the NEW file', async ({ browser }) => {
  const original = randomBytes(SIZE);
  const b = await interrupt(browser, original);
  const changed = Buffer.from(original);
  changed[1024] ^= 0xff; // differs inside the stored prefix
  const a2 = await open(browser, 'Sender again');
  await pick(a2.page, changed);
  await localPair(a2.page, b.page);
  await b.page.locator('#accept-more').click();
  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 120_000 });
  expect(await downloaded(b.page, 'm.bin')).toBe(sha(changed));
  await a2.ctx.close(); await b.ctx.close();
});

test('Delete removes the stored part and its files; Restart does too', async ({ browser }) => {
  const b = await interrupt(browser, randomBytes(SIZE));
  await go(b.page, '#/recover');
  await b.page.getByRole('button', { name: 'Delete stored data for m.bin' }).click();
  await expect(b.page.getByText('Nothing is waiting')).toBeVisible();
  expect(await records(b.page)).toHaveLength(0);
  await expect.poll(async () => (await segFiles(b.page)).length).toBe(0);
  await b.ctx.close();

  const b2 = await interrupt(browser, randomBytes(SIZE));
  await go(b2.page, '#/recover');
  await b2.page.getByRole('button', { name: 'Restart', exact: true }).click();
  expect(await records(b2.page)).toHaveLength(0);
  await expect.poll(async () => (await segFiles(b2.page)).length).toBe(0);
  await b2.ctx.close();
});

/** Plant a stored copy directly (as if a previous session left it), so damaged states can be tested without timing games. */
async function plant(page: Page, o: { size: number; segBytes: number; actualBytes: number; ageMs?: number; fill: 'random' | 'zero' }) {
  await page.evaluate(async ({ size, segBytes, actualBytes, ageMs, fill, key }) => {
    const id = `${Date.now() - (ageMs ?? 0)}-abcdef`;
    const root = await navigator.storage.getDirectory();
    const fh = await root.getFileHandle(`flashdrop-rec-${id}-0.seg`, { create: true });
    const w = await fh.createWritable();
    const bytes = new Uint8Array(actualBytes);
    if (fill === 'random') for (let i = 0; i < bytes.length; i += 65536) crypto.getRandomValues(bytes.subarray(i, Math.min(i + 65536, bytes.length)));
    await w.write(bytes);
    await w.close();
    const now = Date.now() - (ageMs ?? 0);
    localStorage.setItem(key, JSON.stringify([{ id, name: 'm.bin', path: ['m.bin'], size, type: 'application/octet-stream', state: 'partial', segLens: [segBytes], peer: 'x', createdAt: now, updatedAt: now }]));
  }, { ...o, key: REC_KEY });
}

for (const [label, segBytes, actualBytes, fill] of [
  ['truncated segment (record claims more bytes than the file holds)', 1024 * 1024, 1000, 'random'],
  ['corrupted segment (right length, wrong bytes)', 1024 * 1024, 1024 * 1024, 'random'],
] as const) {
  test(`${label}: never continued, transfer still completes with the right hash`, async ({ browser }) => {
    const data = randomBytes(6 * 1024 * 1024);
    const a = await open(browser, 'Sender');
    const b = await open(browser, 'Receiver');
    await plant(b.page, { size: data.length, segBytes, actualBytes, fill });
    await pick(a.page, data);
    await localPair(a.page, b.page);
    await b.page.locator('#accept-more').click();
    await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 60_000 });
    expect(await downloaded(b.page, 'm.bin')).toBe(sha(data));
    await a.ctx.close(); await b.ctx.close();
  });
}

test('expired recovery records and their files are removed at start-up', async ({ browser }) => {
  const b = await open(browser, 'Receiver');
  await plant(b.page, { size: 5 * 1024 * 1024, segBytes: 1024 * 1024, actualBytes: 1024 * 1024, ageMs: 25 * 60 * 60 * 1000, fill: 'zero' });
  expect((await segFiles(b.page)).length).toBe(1);
  await b.page.reload();
  await go(b.page, '#/recover');
  await expect(b.page.getByText('Nothing is waiting')).toBeVisible();
  await expect.poll(async () => (await segFiles(b.page)).length).toBe(0);
  await b.ctx.close();
});

test('recovery turned off keeps nothing', async ({ browser }) => {
  const b = await open(browser, 'Receiver');
  await go(b.page, '#/settings');
  await b.page.evaluate(() => { const s = JSON.parse(localStorage.getItem('flashdrop.settings.v3') ?? '{}'); s.recovery = 'off'; localStorage.setItem('flashdrop.settings.v3', JSON.stringify(s)); });
  await b.page.reload();
  await go(b.page, '#/recover');
  await expect(b.page.getByText(/Resumable receiving is off/)).toBeVisible();
  await b.ctx.close();
});
