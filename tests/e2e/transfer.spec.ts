/**
 * REAL end-to-end tests: separate Chromium browser contexts, real RTCPeerConnection over loopback, and the REAL
 * signaling Worker (workerd via `wrangler dev`, Durable Objects included). Only the camera is simulated: the fake
 * camera shows the exact QR image drawn on the sender's screen, decoded by the app's real scanner.
 *
 * What this does NOT prove: behaviour across real separate networks (NAT, mobile data, CGNAT) or on a physical phone.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import QRCode from 'qrcode';
import { cameraStarts, installQrCamera, QR_LABEL, readVisibleQrPayload } from './qr';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
type F = { name: string; mimeType: string; buffer: Buffer };

async function open(browser: Browser, path = './', opts: { mobile?: boolean } = {}) {
  const ctx = await browser.newContext(opts.mobile ? { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true } : {});
  await ctx.addInitScript(() => {
    // Loopback tests use host candidates only; real devices default to public STUN. Force the in-memory save fallback
    // because native save dialogs cannot be driven in automation.
    localStorage.setItem('flashdrop.settings.v3', JSON.stringify({ deviceName: 'E2E device', theme: 'system', useStun: false, chunkKiB: 64, historyDays: 30 }));
    delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
    delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
  });
  const page = await ctx.newPage();
  await page.goto(path);
  return { ctx, page };
}

async function startSending(sender: Page, files: F[]) {
  await sender.evaluate(() => { location.hash = '#/send'; }); // in-page navigation keeps the query string and the session
  await sender.locator('input[type=file]:not([webkitdirectory])').setInputFiles(files);
  await sender.getByRole('button', { name: 'Create QR code' }).click();
  const link = await readVisibleQrPayload(sender);
  expect(link).toMatch(/^http:\/\/localhost:4173\/FlashDrop\/#\/join\/[\w-]{43}\.[\w-]{22}\.[\w-]{43}$/);
  return link!;
}

/** The receiver's one and only scan: the fake camera shows the sender's on-screen QR. */
async function scanOnce(receiver: Page, sender: Page) {
  const dataUrl = await qrCanvasDataUrl(sender);
  await installQrCamera(receiver, dataUrl);
  await receiver.evaluate(() => { location.hash = '#/scan'; });
  await expect(receiver.getByRole('heading', { name: 'Incoming files' })).toBeVisible({ timeout: 20_000 });
}
const qrCanvasDataUrl = (p: Page) => p.getByLabel(QR_LABEL).evaluate((el: HTMLCanvasElement) => el.toDataURL('image/png'));

async function downloads(page: Page) {
  const names = await page.locator('a[download]').evaluateAll((els) => els.map((e) => e.getAttribute('download')));
  const out: Record<string, string> = {};
  for (const name of names as string[]) {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator(`a[download="${name}"]`).click()]);
    out[name] = sha(readFileSync(await dl.path()));
  }
  return out;
}
const closeAll = (...c: BrowserContext[]) => Promise.all(c.map((x) => x.close()));

test('ONE scan: sender shows one QR, receiver scans once, reviews, accepts; return signaling is automatic; files arrive byte-identical', async ({ browser }) => {
  const a = await open(browser);
  const b = await open(browser);
  const big = randomBytes(6 * 1024 * 1024 + 17);
  const small = Buffer.from('hello flashdrop');
  await startSending(a.page, [
    { name: 'big.bin', mimeType: 'application/octet-stream', buffer: big },
    { name: 'note.txt', mimeType: 'text/plain', buffer: small },
  ]);

  // Sender: exactly one QR, and nothing on the page asks the sender to scan anything.
  await expect(a.page.getByLabel(QR_LABEL)).toHaveCount(1);
  await expect(a.page.getByRole('link', { name: /scan/i })).toHaveCount(0);
  await expect(a.page.getByText('Waiting for the receiver to scan this QR code.')).toBeVisible();

  await scanOnce(b.page, a.page);

  // Receiver reviews BEFORE anything is transferred.
  await expect(b.page.locator('#review-from')).toContainText('E2E device wants to send you 2 items');
  await expect(b.page.locator('#review-from')).toContainText(/6\.0 MB|6 MB|6\.00 MB/);
  await expect(b.page.locator('#review-files')).toContainText('big.bin');
  await expect(b.page.locator('#review-files')).toContainText('note.txt');
  await expect(b.page.locator('#review-expiry')).toContainText('expires in');
  await expect(a.page.getByText('Waiting for them to accept')).toBeVisible();
  await expect(a.page.locator('#send-status')).not.toContainText(/Connected|Connecting/);
  await expect(b.page.locator('a[download]')).toHaveCount(0);
  await expect(b.page.getByLabel(QR_LABEL)).toHaveCount(0); // the receiver shows no QR at all

  await b.page.getByRole('button', { name: 'Accept', exact: true }).click(); // the only action after the scan

  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 60_000 });
  await expect(a.page.getByText(/Delivered to .* and verified/)).toBeVisible({ timeout: 30_000 });
  expect(await cameraStarts(b.page)).toBe(1); // scanned exactly once
  await expect(a.page.getByLabel(QR_LABEL)).toHaveCount(1); // still exactly one QR element on the sender: there was never a second
  await expect(a.page.getByLabel(QR_LABEL)).toBeHidden(); // and it is no longer shown once connected
  expect(await a.page.evaluate(() => (window as unknown as { __cameraStarts?: number }).__cameraStarts ?? 0)).toBe(0); // sender never opened a camera

  expect(await downloads(b.page)).toEqual({ 'big.bin': sha(big), 'note.txt': sha(small) });
  await a.page.goto('./#/history');
  await expect(a.page.getByText('big.bin').or(a.page.getByText('2 items')).first()).toBeVisible();
  await closeAll(a.ctx, b.ctx);
});

test('direct connection is reported as direct (no relay) when both sides are on loopback', async ({ browser }) => {
  const a = await open(browser);
  const b = await open(browser);
  await startSending(a.page, [{ name: 'p.txt', mimeType: 'text/plain', buffer: Buffer.from('path') }]);
  await scanOnce(b.page, a.page);
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(a.page.getByText(/Delivered to .* and verified/)).toBeVisible({ timeout: 30_000 });
  await expect(a.page.locator('#send-status')).not.toContainText('relay');
  await closeAll(a.ctx, b.ctx);
});

test('large file (48 MiB) arrives byte-identical (chunking and backpressure)', async ({ browser }) => {
  test.setTimeout(150_000);
  const a = await open(browser);
  const b = await open(browser);
  const data = randomBytes(48 * 1024 * 1024);
  await startSending(a.page, [{ name: 'large.bin', mimeType: 'application/octet-stream', buffer: data }]);
  await scanOnce(b.page, a.page);
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 120_000 });
  expect(await downloads(b.page)).toEqual({ 'large.bin': sha(data) });
  await closeAll(a.ctx, b.ctx);
});

test('Reject: sender is told, nothing is saved, the QR code is dead afterwards', async ({ browser }) => {
  const a = await open(browser);
  const b = await open(browser);
  const link = await startSending(a.page, [{ name: 'secret.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }]);
  await scanOnce(b.page, a.page);
  await b.page.getByRole('button', { name: 'Reject' }).click();
  await expect(b.page.locator('#recv-error')).toContainText('You rejected the transfer');
  await expect(a.page.locator('#send-status')).toContainText('declined', { timeout: 15_000 });
  await expect(b.page.locator('a[download]')).toHaveCount(0);

  // A third device that opens the same link afterwards finds nothing.
  const c = await open(browser);
  await c.page.goto(link);
  await expect(c.page.locator('#recv-error')).toContainText(/not found|expired|already/i, { timeout: 15_000 });
  await closeAll(a.ctx, b.ctx, c.ctx);
});

test('a QR code works once: a second device opening the same link is refused', async ({ browser }) => {
  const a = await open(browser);
  const b = await open(browser);
  const link = await startSending(a.page, [{ name: 'once.txt', mimeType: 'text/plain', buffer: Buffer.from('1') }]);
  await scanOnce(b.page, a.page);
  const thief = await open(browser);
  await thief.page.goto(link);
  await expect(thief.page.locator('#recv-error')).toContainText('already been scanned', { timeout: 15_000 });
  await expect(thief.page.getByRole('heading', { name: 'Incoming files' })).toHaveCount(0);
  // the legitimate receiver is unaffected and can still accept
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 30_000 });
  await closeAll(a.ctx, b.ctx, thief.ctx);
});

test('opening the link with the phone camera app: review, token removed from the address bar, transfer works', async ({ browser }) => {
  const a = await open(browser);
  const data = Buffer.from('via camera app');
  const link = await startSending(a.page, [{ name: 'cam.txt', mimeType: 'text/plain', buffer: data }]);
  const b = await open(browser, link);
  await expect(b.page.getByRole('heading', { name: 'Incoming files' })).toBeVisible({ timeout: 20_000 });
  expect(b.page.url()).toMatch(/#\/receive$/); // the secret is gone from the URL and history
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 30_000 });
  expect(await downloads(b.page)).toEqual({ 'cam.txt': sha(data) });
  await closeAll(a.ctx, b.ctx);
});

test('mobile viewport receiver with simulated camera: scan, review, accept, no horizontal overflow', async ({ browser }) => {
  const a = await open(browser);
  const b = await open(browser, './', { mobile: true });
  await startSending(a.page, [{ name: 'phone.txt', mimeType: 'text/plain', buffer: Buffer.from('to phone') }]);
  await scanOnce(b.page, a.page);
  const overflow = await b.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 30_000 });
  await closeAll(a.ctx, b.ctx);
});

test('receiver pauses, then sender cancels mid-transfer; nothing is saved', async ({ browser }) => {
  const a = await open(browser);
  const b = await open(browser);
  await startSending(a.page, [{ name: 'large.bin', mimeType: 'application/octet-stream', buffer: randomBytes(40 * 1024 * 1024) }]);
  await scanOnce(b.page, a.page);
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await b.page.getByRole('button', { name: 'Pause' }).click();
  await a.page.bringToFront();
  await expect(a.page.getByText(/Paused by/)).toBeVisible({ timeout: 30_000 });
  await a.page.getByRole('button', { name: 'Cancel transfer' }).click();
  await expect(a.page.getByText('Cancelled').first()).toBeVisible({ timeout: 15_000 });
  await b.page.bringToFront();
  await expect(b.page.getByText('Cancelled').first()).toBeVisible({ timeout: 15_000 });
  await expect(b.page.locator('a[download]')).toHaveCount(0);
  await closeAll(a.ctx, b.ctx);
});

test('closing the receiver mid-transfer fails the sender with a clear message', async ({ browser }) => {
  // Setup (40 MB buffer, QR scan, accept) takes 20-35 s and ICE needs ~30 s to notice a vanished peer, so the default
  // 60 s test budget was too small (this, not the app, was the cause of the long-standing failure of this test).
  test.setTimeout(150_000);
  const a = await open(browser);
  const b = await open(browser);
  await startSending(a.page, [{ name: 'large.bin', mimeType: 'application/octet-stream', buffer: randomBytes(40 * 1024 * 1024) }]);
  await scanOnce(b.page, a.page);
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(a.page.getByText(/Sending to/)).toBeVisible({ timeout: 30_000 });
  const closedAt = Date.now();
  await b.ctx.close();
  await expect(a.page.getByText('The connection to the other device was lost.').first()).toBeVisible({ timeout: 60_000 });
  // Bounded detection: ICE disconnect (~5 s) + 8 s grace + one ICE-restart attempt (15 s). Fail if it ever takes over 50 s.
  expect(Date.now() - closedAt).toBeLessThan(50_000);
  // One-click retry is offered after the failure and starts a fresh pairing with the same files.
  const oldLink = await a.page.getByLabel(QR_LABEL).count();
  await expect(a.page.locator('#retry-btn')).toBeVisible();
  await a.page.locator('#retry-btn').click();
  await expect(a.page.getByLabel(QR_LABEL)).toBeVisible({ timeout: 20_000 });
  await expect(a.page.getByText('large.bin').first()).toBeVisible();
  expect(oldLink).toBeLessThanOrEqual(1);
  await a.ctx.close();
});

test('the sender cancelling before the receiver accepts is reported to the receiver', async ({ browser }) => {
  const a = await open(browser);
  const b = await open(browser);
  await startSending(a.page, [{ name: 'c.txt', mimeType: 'text/plain', buffer: Buffer.from('c') }]);
  await scanOnce(b.page, a.page);
  await a.page.getByRole('button', { name: 'Cancel' }).click();
  await expect(b.page.locator('#recv-error')).toContainText(/cancelled|disconnected|offline/i, { timeout: 20_000 });
  await closeAll(a.ctx, b.ctx);
});

test('signaling socket drops while the receiver is reviewing: it reconnects and the transfer still completes', async ({ browser }) => {
  const a = await open(browser);
  const b = await open(browser);
  const data = Buffer.from('survives a dropped signaling connection');
  await startSending(a.page, [{ name: 'drop.txt', mimeType: 'text/plain', buffer: data }]);
  let serverSide: { close: () => void } | null = null;
  await b.page.routeWebSocket(/\/v1\/sessions\//, (ws) => {
    const server = ws.connectToServer();
    if (!serverSide) serverSide = server; // remember the first socket only
    ws.onMessage((m) => server.send(m));
    server.onMessage((m) => ws.send(m));
  });
  await scanOnce(b.page, a.page);
  serverSide!.close(); // kill the receiver's signaling link right now
  await b.page.waitForTimeout(1500); // reconnect delay is 500 ms
  await expect(b.page.getByRole('heading', { name: 'Incoming files' })).toBeVisible();
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 30_000 });
  expect(await downloads(b.page)).toEqual({ 'drop.txt': sha(data) });
  await closeAll(a.ctx, b.ctx);
});

test('signaling service unreachable: sender sees a clear message, nothing is pretended', async ({ browser }) => {
  const a = await open(browser);
  await a.page.route('**/v1/sessions', (r) => r.abort('connectionrefused'));
  await a.page.goto('./#/send');
  await a.page.locator('input[type=file]:not([webkitdirectory])').setInputFiles({ name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await a.page.getByRole('button', { name: 'Create QR code' }).click();
  await expect(a.page.locator('#send-status')).toContainText('Could not reach the FlashDrop connection service');
  await expect(a.page.getByLabel(QR_LABEL)).toBeHidden(); // no QR is shown when no session exists
  await a.ctx.close();
});

test('daily service limit and rate limit produce clear, different messages', async ({ browser }) => {
  const a = await open(browser);
  await a.page.goto('./#/send');
  await a.page.locator('input[type=file]:not([webkitdirectory])').setInputFiles({ name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await a.page.route('**/v1/sessions', (r) => r.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: 'service-busy' }) }));
  await a.page.getByRole('button', { name: 'Create QR code' }).click();
  await expect(a.page.locator('#send-status')).toContainText('daily limit');
  // The retry button starts a fresh session itself. Change the mock before clicking it;
  // clicking "Create QR code" again would race/duplicate the retry instead of testing it.
  await a.page.unroute('**/v1/sessions');
  await a.page.route('**/v1/sessions', (r) => r.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: 'rate-limited' }) }));
  await a.page.getByRole('button', { name: 'Try again' }).click();
  await expect(a.page.locator('#send-status')).toContainText('Too many connections');
  await a.ctx.close();
});

test.describe('scanner rejects bad QR codes and stays on the scan screen', () => {
  const sid = 'A'.repeat(43), tok = 'B'.repeat(22), fp = 'C'.repeat(43);
  const cases: [string, string, RegExp][] = [
    ['not a FlashDrop link', 'https://example.com/not-flashdrop', /different app or website/],
    ['plain text', 'hello world', /not a FlashDrop QR code/],
    ['old two-scan code', 'FD1.eJxjYGBgAAAABAAB', /older version/],
    ['other website with a join-shaped link', `https://evil.example/FlashDrop/#/join/${sid}.${tok}.${fp}`, /different app or website/],
    ['damaged link (token truncated)', `http://localhost:4173/FlashDrop/#/join/${sid}.${tok.slice(0, 10)}.${fp}`, /damaged or incomplete/],
  ];
  for (const [name, payload, msg] of cases) {
    test(name, async ({ browser }) => {
      const { ctx, page } = await open(browser);
      await installQrCamera(page, await QRCode.toDataURL(payload, { width: 360, margin: 2 }));
      await page.goto('./#/scan');
      await expect(page.locator('#scan-error')).toContainText(msg, { timeout: 20_000 });
      await expect(page).toHaveURL(/#\/scan$/);
      await ctx.close();
    });
  }
});

test('camera permission denied: clear message, no crash', async ({ browser }) => {
  const { ctx, page } = await open(browser);
  await page.evaluate(() => Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: () => Promise.reject(new DOMException('denied', 'NotAllowedError')) }));
  await page.goto('./#/scan');
  await expect(page.locator('#scan-error')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('#scan-error')).toContainText(/camera/i);
  await expect(page.getByRole('link', { name: 'Back' })).toBeVisible();
  await ctx.close();
});

test('TURN relay: with direct paths disabled, credentials come from the Worker and the file still arrives byte-identical', async ({ browser }) => {
  test.setTimeout(90_000);
  const frames: string[] = [];
  const a = await open(browser, './?relay=1');
  const b = await open(browser, './?relay=1');
  for (const p of [a.page, b.page]) {
    await p.routeWebSocket(/\/v1\/sessions\//, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => { frames.push(String(m)); server.send(m); });
      server.onMessage((m) => { frames.push(String(m)); ws.send(m); });
    });
  }
  const data = randomBytes(2 * 1024 * 1024 + 5);
  await startSending(a.page, [{ name: 'relayed.bin', mimeType: 'application/octet-stream', buffer: data }]);
  await scanOnce(b.page, a.page);
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 60_000 });
  await expect(a.page.getByText(/Delivered to .* and verified/)).toBeVisible({ timeout: 30_000 });
  expect(await downloads(b.page)).toEqual({ 'relayed.bin': sha(data) });
  // The sender reports (via the browser's own statistics) that the selected route is the relay.
  await expect(a.page.locator('#send-status')).toContainText('through a relay server');
  // Short-lived credentials were requested server-side with the secret token, once per side, with a 1 hour TTL.
  const calls = (await (await fetch('http://127.0.0.1:8898/calls')).json()) as { authorised: boolean; ttl: number }[];
  expect(calls.length).toBeGreaterThanOrEqual(2);
  expect(calls.every((c) => c.authorised && c.ttl === 3600)).toBe(true);
  // The Cloudflare API token never reached either browser.
  expect(frames.join('')).not.toContain('e2e-secret-token');
  await closeAll(a.ctx, b.ctx);
});

test('transfer queue: a second batch queued during the first is offered automatically and arrives intact', async ({ browser }) => {
  test.setTimeout(150_000);
  const a = await open(browser);
  const b = await open(browser);
  const first = randomBytes(24 * 1024 * 1024);
  const second = randomBytes(1024 * 1024 + 5);
  await startSending(a.page, [{ name: 'first.bin', mimeType: 'application/octet-stream', buffer: first }]);
  await scanOnce(b.page, a.page);
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  // the Send screen keeps the current selection listed; clear it so the queued batch contains only the new file
  await a.page.getByRole('button', { name: 'Clear list' }).click();
  await a.page.locator('input[type=file]:not([webkitdirectory])').setInputFiles([{ name: 'second.bin', mimeType: 'application/octet-stream', buffer: second }]);
  await expect(a.page.locator('#queue-btn')).toBeVisible({ timeout: 20_000 });
  await a.page.locator('#queue-btn').click();
  // first batch completes; the queued batch is then offered automatically over the same connection, and the receiver still approves it
  // (the queue only advances after the first batch reached the 'completed', i.e. verified, state)
  // (later batches arrive on the open data channel and are approved in the #recv-request panel)
  await expect(b.page.locator('#recv-request')).toContainText('second.bin', { timeout: 90_000 });
  await expect(b.page.locator('#recv-request')).not.toContainText('first.bin');
  await b.page.locator('#recv-request').getByRole('button', { name: /^Accept/ }).click();
  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 60_000 });
  await expect(b.page.locator('a[download="second.bin"]')).toHaveCount(1, { timeout: 60_000 });
  await expect(a.page.getByText(/Delivered to .* and verified/).first()).toBeVisible({ timeout: 30_000 });
  const got = await downloads(b.page);
  expect(got['second.bin']).toBe(sha(second));
  await closeAll(a.ctx, b.ctx);
});
