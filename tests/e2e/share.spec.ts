/**
 * Screen-sharing browser tests (Chromium, two contexts, loopback, no server: Local mode).
 * Capture uses Chromium's automatic tab-capture flags, so no human picks anything; this is a SIMULATED permission, not a
 * physical screen or a real user prompt. NOT RUN in the environment where it was written (no Playwright available);
 * see docs/IMPLEMENTATION-STATUS.md. Not covered: real windows/screens, Android, other browsers, real networks.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';

test.use({
  launchOptions: {
    executablePath: process.env.FD_CHROMIUM || undefined,
    args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--use-fake-ui-for-media-stream', '--auto-accept-this-tab-capture', ...(process.env.FD_CHROMIUM_ARGS ?? '').split(' ').filter(Boolean)],
  },
});

async function open(browser: Browser, name: string, init?: () => void) {
  const ctx = await browser.newContext();
  await ctx.addInitScript((n) => {
    localStorage.setItem('flashdrop.settings.v3', JSON.stringify({ deviceName: n, theme: 'light', useStun: false, chunkKiB: 64, historyDays: 30 }));
    // Record every captured stream so tests can check that tracks really end.
    const md = navigator.mediaDevices;
    const orig = md.getDisplayMedia?.bind(md);
    (window as unknown as { __streams: MediaStream[] }).__streams = [];
    if (orig) md.getDisplayMedia = async (c) => { const s = await orig(c); (window as unknown as { __streams: MediaStream[] }).__streams.push(s); return s; };
  }, name);
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  await page.goto('./#/share');
  return { ctx, page };
}
const tracksEnded = (p: Page) => p.evaluate(() => (window as unknown as { __streams: MediaStream[] }).__streams.every((s) => s.getTracks().every((t) => t.readyState === 'ended')));
const liveTracks = (p: Page) => p.evaluate(() => (window as unknown as { __streams: MediaStream[] }).__streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length);

async function connect(a: Page, b: Page) {
  await a.locator('#share-start').click();
  await expect(a.locator('#share-status')).toContainText(/Ready/, { timeout: 15_000 });
  await a.locator('#show-code:visible').click();
  const offer = await a.locator('textarea[aria-label="Local code"]').inputValue();
  expect(offer.startsWith('FDL1.')).toBe(true);
  await b.locator('#watch-offer').fill(offer);
  await b.locator('#watch-go').click();
  await b.locator('#show-code:visible').click();
  const answer = await b.locator('textarea[aria-label="Local code"]:visible').inputValue();
  await a.locator('#share-reply').fill(answer);
  await a.locator('#share-connect').click();
}

test('capture never starts by itself, and starts only after the click', async ({ browser }) => {
  const a = await open(browser, 'Sharer');
  expect(await a.page.evaluate(() => (window as unknown as { __streams: unknown[] }).__streams.length)).toBe(0);
  await expect(a.page.locator('#share-stop')).toBeHidden();
  await a.ctx.close();
});

test('share, view, Stop: sharing state shows, viewer sees video, Stop ends every track and resets the UI', async ({ browser }) => {
  const a = await open(browser, 'Sharer');
  const b = await open(browser, 'Viewer');
  await connect(a.page, b.page);
  await expect(a.page.locator('#share-status')).toContainText(/Sharing/, { timeout: 30_000 });
  await expect(a.page.locator('#share-stop')).toBeVisible();
  await expect(a.page).toHaveTitle(/Sharing your screen/);
  await expect(b.page.locator('#watch-video')).toBeVisible({ timeout: 30_000 });
  expect(await liveTracks(a.page)).toBeGreaterThan(0);

  await a.page.locator('#share-stop').click();
  await expect(a.page.locator('#share-status')).toContainText(/stopped/i);
  await expect(a.page.locator('#share-stop')).toBeHidden();
  await expect(a.page.locator('#share-start')).toBeEnabled();
  expect(await tracksEnded(a.page)).toBe(true);
  await expect(b.page.locator('#watch-status')).toContainText(/stopped sharing|disconnected/i, { timeout: 15_000 });
  await expect(b.page.locator('#watch-video')).toBeHidden();
  await a.ctx.close(); await b.ctx.close();
});

test('the browser ending the capture (its own Stop bar) ends sharing and releases the tracks', async ({ browser }) => {
  const a = await open(browser, 'Sharer');
  const b = await open(browser, 'Viewer');
  await connect(a.page, b.page);
  await expect(a.page.locator('#share-status')).toContainText(/Sharing/, { timeout: 30_000 });
  await a.page.evaluate(() => (window as unknown as { __streams: MediaStream[] }).__streams[0].getVideoTracks()[0].dispatchEvent(new Event('ended')));
  await expect(a.page.locator('#share-status')).toContainText(/closed|stopped/i);
  await expect(a.page.locator('#share-stop')).toBeHidden();
  expect(await tracksEnded(a.page)).toBe(true);
  await a.ctx.close(); await b.ctx.close();
});

test('closing the viewer stops the sharer', async ({ browser }) => {
  const a = await open(browser, 'Sharer');
  const b = await open(browser, 'Viewer');
  await connect(a.page, b.page);
  await expect(a.page.locator('#share-status')).toContainText(/Sharing/, { timeout: 30_000 });
  await b.ctx.close();
  await expect(a.page.locator('#share-status')).toContainText(/disconnected|ended|stopped/i, { timeout: 30_000 });
  expect(await tracksEnded(a.page)).toBe(true);
  await a.ctx.close();
});

test('navigating away from the Share screen ends capture', async ({ browser }) => {
  const a = await open(browser, 'Sharer');
  const b = await open(browser, 'Viewer');
  await connect(a.page, b.page);
  await expect(a.page.locator('#share-status')).toContainText(/Sharing/, { timeout: 30_000 });
  await a.page.evaluate(() => { location.hash = '#/'; });
  await expect.poll(() => tracksEnded(a.page)).toBe(true);
  await a.ctx.close(); await b.ctx.close();
});

test('permission denied: nothing is captured, no code is shown, the button works again', async ({ browser }) => {
  const a = await open(browser, 'Sharer', () => {
    navigator.mediaDevices.getDisplayMedia = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
  });
  await a.page.locator('#share-start').click();
  await expect(a.page.locator('#share-status')).toContainText(/not allowed|Nothing was captured/i);
  await expect(a.page.locator('#share-stop')).toBeHidden();
  await expect(a.page.locator('#share-start')).toBeEnabled();
  await expect(a.page.locator('#share-reply')).toBeHidden();
  await a.ctx.close();
});

test('a browser without getDisplayMedia says so and offers no sharing, but can still watch', async ({ browser }) => {
  const a = await open(browser, 'Old browser', () => {
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: undefined, configurable: true });
  });
  await expect(a.page.locator('#share-start')).toBeDisabled();
  await expect(a.page.locator('#share-status')).toContainText(/cannot share its screen/i);
  await expect(a.page.locator('#watch-offer')).toBeVisible();
  await a.ctx.close();
});
