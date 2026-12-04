/**
 * REAL browser-to-browser tests: two separate Chromium browser contexts, real RTCPeerConnection over loopback,
 * pairing through the same application session handlers that the QR scanner calls.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import jsQR from 'jsqr';
import QRCode from 'qrcode';

async function open(browser: Browser, path: string) {
  const ctx = await browser.newContext();
  // Force the in-memory save fallback: native save dialogs cannot be driven in automation.
  await ctx.addInitScript(() => {
    // Loopback browser tests should exercise host candidates only; real devices default to public STUN.
    localStorage.setItem('flashdrop.settings.v3', JSON.stringify({ deviceName: 'E2E device', theme: 'system', useStun: false, chunkKiB: 64, historyDays: 30 }));
    delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
    delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
  });
  const page = await ctx.newPage();
  await page.goto(path);
  return { ctx, page };
}

async function installQrCamera(page: Page, qrDataUrl: string) {
  // Scanner screens are reached through hash navigation (`#/scan/...`), which keeps the same document and the
  // in-memory pairing session. addInitScript would therefore never run, and a reload would lose the session.
  // Install the fake camera directly in the live document instead; it stays in place across hash navigation.
  await page.evaluate((dataUrl) => {
    const devices = navigator.mediaDevices;
    // Exercise the same jsQR fallback used by browsers without BarcodeDetector.
    Object.defineProperty(window, 'BarcodeDetector', { configurable: true, value: undefined });
    Object.defineProperty(devices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        const image = new Image();
        image.src = dataUrl;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Could not create fake camera canvas');
        const paint = () => context.drawImage(image, 0, 0, canvas.width, canvas.height);
        paint();
        const stream = canvas.captureStream(12);
        const timer = window.setInterval(paint, 80);
        stream.getTracks().forEach((track) => track.addEventListener('ended', () => window.clearInterval(timer), { once: true }));
        return stream;
      },
    });
  }, qrDataUrl);
}

async function qrImage(page: Page) {
  const canvas = page.getByLabel('Scan this QR code to pair devices');
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  return canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL('image/png'));
}

async function pair(sender: Page, receiver: Page, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await sender.goto('./#/send');
  await sender.locator('input[type=file]:not([webkitdirectory])').setInputFiles(files);
  await sender.getByRole('button', { name: 'Create connection' }).click();
  const offerQr = await qrImage(sender);

  // Simulate the receiver's camera seeing the actual sender QR, then let the real scanner parse it.
  await installQrCamera(receiver, offerQr);
  await receiver.goto('./#/scan/receive');
  // Wait until the camera reads the sender QR and the app navigates to Receive.
  await expect(receiver).toHaveURL(/#\/receive$/, { timeout: 20_000 });
  await expect(receiver.locator('.codebox canvas[aria-label="Scan this QR code to pair devices"]')).toBeVisible({ timeout: 20_000 });
  const replyQr = await qrImage(receiver);

  // Simulate the sender's camera seeing the actual receiver reply QR.
  await installQrCamera(sender, replyQr);
  await sender.goto('./#/scan/send');
  // Wait until the camera reads the reply QR and the app navigates back to Send.
  await expect(sender).toHaveURL(/#\/send$/, { timeout: 20_000 });
  await expect(receiver.getByRole('heading', { name: 'Incoming files' })).toBeVisible({ timeout: 30_000 });
}

test('two browsers: pair by scanning QR codes, receiver approves, files arrive byte-identical', async ({ browser }) => {
  const a = await open(browser, './');
  const b = await open(browser, './');
  const big = randomBytes(6 * 1024 * 1024 + 17);
  const small = Buffer.from('hello flashdrop');
  await pair(a.page, b.page, [
    { name: 'big.bin', mimeType: 'application/octet-stream', buffer: big },
    { name: 'note.txt', mimeType: 'text/plain', buffer: small },
  ]);

  // verification codes match on both screens
  const vSend = await a.page.locator('#verify-send').textContent();
  const vRecv = await b.page.locator('.verify').first().textContent();
  expect(vSend).toMatch(/^\d{3} \d{3}$/);
  expect(vRecv).toBe(vSend);

  // nothing is saved before approval
  await expect(b.page.locator('a[download]')).toHaveCount(0);
  await expect(b.page.getByText('big.bin').first()).toBeVisible();
  await b.page.getByRole('button', { name: /^Accept/ }).click();

  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 60_000 });
  await expect(a.page.getByText(/Delivered to .* and verified/)).toBeVisible({ timeout: 30_000 });

  const names = await b.page.locator('a[download]').evaluateAll((els) => els.map((e) => e.getAttribute('download')));
  expect(names).toEqual(['big.bin', 'note.txt']);
  const hashes: string[] = [];
  for (const name of names) {
    const [dl] = await Promise.all([b.page.waitForEvent('download'), b.page.locator(`a[download="${name}"]`).click()]);
    hashes.push(createHash('sha256').update(readFileSync(await dl.path())).digest('hex'));
  }
  expect(hashes).toEqual([createHash('sha256').update(big).digest('hex'), createHash('sha256').update(small).digest('hex')]);

  // history recorded metadata on both sides
  await a.page.goto('./#/history');
  await expect(a.page.getByText('big.bin').or(a.page.getByText('2 items')).first()).toBeVisible();
  await a.ctx.close();
  await b.ctx.close();
});

test('two browsers: receiver declines and nothing is saved', async ({ browser }) => {
  const a = await open(browser, './');
  const b = await open(browser, './');
  await pair(a.page, b.page, [{ name: 'secret.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }]);
  await b.page.getByRole('button', { name: 'Decline' }).click();
  await expect(a.page.getByText(/Declined/)).toBeVisible({ timeout: 15_000 });
  await expect(b.page.locator('a[download]')).toHaveCount(0);
  await a.ctx.close();
  await b.ctx.close();
});

test('two browsers: receiver pauses, then sender cancels mid-transfer; nothing is saved', async ({ browser }) => {
  const a = await open(browser, './');
  const b = await open(browser, './');
  await pair(a.page, b.page, [{ name: 'large.bin', mimeType: 'application/octet-stream', buffer: randomBytes(40 * 1024 * 1024) }]);
  await b.page.getByRole('button', { name: /^Accept/ }).click();
  await b.page.getByRole('button', { name: 'Pause' }).click(); // pausing makes the cancel deterministic
  await a.page.bringToFront();
  await expect(a.page.getByText(/Paused by/)).toBeVisible({ timeout: 30_000 });
  await a.page.getByRole('button', { name: 'Cancel transfer' }).click();
  await expect(a.page.getByText('Cancelled').first()).toBeVisible({ timeout: 15_000 });
  await b.page.bringToFront();
  await expect(b.page.getByText('Cancelled').first()).toBeVisible({ timeout: 15_000 });
  await expect(b.page.locator('a[download]')).toHaveCount(0);
  await a.ctx.close();
  await b.ctx.close();
});

test('two browsers: closing the receiver fails the sender with a clear message', async ({ browser }) => {
  const a = await open(browser, './');
  const b = await open(browser, './');
  await pair(a.page, b.page, [{ name: 'large.bin', mimeType: 'application/octet-stream', buffer: randomBytes(40 * 1024 * 1024) }]);
  await b.page.getByRole('button', { name: /^Accept/ }).click();
  await expect(a.page.getByText(/Sending to/)).toBeVisible({ timeout: 30_000 });
  await b.ctx.close();
  await expect(a.page.getByRole('alert').filter({ hasText: /lost|closed/i }).or(a.page.getByText(/lost|closed/i)).first()).toBeVisible({ timeout: 45_000 });
  await a.ctx.close();
});

test('sender QR box stays hidden while the code is prepared, then encodes a decodable FlashDrop payload', async ({ browser }) => {
  const { ctx, page } = await open(browser, './#/send');
  await page.locator('input[type=file]:not([webkitdirectory])').setInputFiles([{ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') }]);
  await page.getByRole('button', { name: 'Create connection' }).click();
  const canvas = page.getByLabel('Scan this QR code to pair devices');
  // While ICE gathering is running there must be no blank QR box and no false "expired" message.
  await expect(page.getByText('Preparing your QR code…')).toBeVisible();
  await expect(canvas).toBeHidden();
  await expect(page.getByText(/has expired/)).toHaveCount(0);
  // Once ready, the drawn QR must be readable by the same jsQR decoder the scanner uses.
  await expect(canvas).toBeVisible({ timeout: 20_000 });
  const img = await canvas.evaluate((el: HTMLCanvasElement) => {
    const d = el.getContext('2d')!.getImageData(0, 0, el.width, el.height);
    return { w: d.width, h: d.height, data: Array.from(d.data) };
  });
  const decoded = jsQR(Uint8ClampedArray.from(img.data), img.w, img.h, { inversionAttempts: 'dontInvert' });
  expect(decoded?.data.startsWith('FD1.')).toBe(true);
  await ctx.close();
});

test('scanner rejects a QR code that is not a FlashDrop code and stays on the scan screen', async ({ browser }) => {
  const { ctx, page } = await open(browser, './');
  await installQrCamera(page, await QRCode.toDataURL('https://example.com/not-flashdrop', { width: 320, margin: 2 }));
  await page.goto('./#/scan/receive');
  await expect(page.getByRole('alert')).toContainText('not a FlashDrop code', { timeout: 20_000 });
  await expect(page).toHaveURL(/#\/scan\/receive$/);
  await ctx.close();
});
