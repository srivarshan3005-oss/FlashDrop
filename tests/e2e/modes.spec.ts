/**
 * Real-browser tests (Chromium, separate contexts, real RTCPeerConnection over loopback, the real Worker on workerd)
 * for the v0.3 modes and UI: Global Direct, Local codes, one lobby QR with several receivers, and the six layouts.
 * Not covered: real separate networks, NAT, phones.
 */
import AxeBuilder from '@axe-core/playwright';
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

test('Global Direct: a .d link, verified direct path, no relay, file arrives byte-identical', async ({ browser }) => {
  const a = await open(browser, 'Sender A');
  const b = await open(browser, 'Receiver B');
  const data = randomBytes(300_000);
  await pick(a.page, data);
  await a.page.locator('#mode-global').click();
  await expect(a.page.locator('#mode-note')).toContainText(/no relay/i);
  await a.page.getByRole('button', { name: 'Create QR code' }).click();
  expect(await readVisibleQrPayload(a.page)).toMatch(/#\/join\/[\w-]{43}\.[\w-]{22}\.[\w-]{43}\.d$/);
  await scan(b.page, a.page, 'Scan this QR code to pair devices');
  await expect(b.page.getByText(/Global Direct: this transfer only goes device to device/)).toBeVisible({ timeout: 20_000 });
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(a.page.getByText(/over a verified direct connection/)).toBeVisible({ timeout: 30_000 });
  await expect(a.page.getByText(/Delivered to .* and verified/)).toBeVisible({ timeout: 30_000 });
  await expect(a.page.getByText('Direct device-to-device path').first()).toBeVisible();
  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 30_000 });
  expect(await downloaded(b.page, 'm.bin')).toBe(sha(data));
  await a.ctx.close(); await b.ctx.close();
});

test('Local mode: two codes, no signaling, direct connection, file arrives byte-identical', async ({ browser }) => {
  const a = await open(browser, 'Local sender');
  const b = await open(browser, 'Local receiver');
  const data = randomBytes(200_000);
  await pick(a.page, data);
  await a.page.locator('#mode-local').click();
  await a.page.getByRole('button', { name: /Create local code/ }).click();
  await a.page.locator('#local-step #show-code').click();
  const offer = await a.page.locator('#local-step textarea[aria-label="Local code"]').inputValue();
  expect(offer.startsWith('FDL1.')).toBe(true);

  await go(b.page, '#/receive');
  await b.page.locator('summary', { hasText: 'Camera not working' }).click();
  await b.page.locator('#local-start').click();
  await b.page.locator('#local-offer').fill(offer);
  await b.page.locator('#local-answer').click();
  await b.page.locator('#recv-local #show-code').click();
  const answer = await b.page.locator('#recv-local textarea[aria-label="Local code"]').inputValue();
  expect(answer.startsWith('FDL1.')).toBe(true);

  await a.page.locator('#local-reply').fill(answer);
  await a.page.locator('#local-connect').click();
  await expect(b.page.getByRole('heading', { name: 'Incoming files' })).toBeVisible({ timeout: 30_000 });
  await b.page.locator('#accept-more').click();
  await expect(a.page.getByText(/Delivered to .* and verified/)).toBeVisible({ timeout: 30_000 });
  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 30_000 });
  expect(await downloaded(b.page, 'm.bin')).toBe(sha(data));
  await a.ctx.close(); await b.ctx.close();
});

test('Several receivers: one lobby QR, each device approved individually, both files byte-identical', async ({ browser }) => {
  const a = await open(browser, 'Multi sender');
  const r1 = await open(browser, 'Receiver One');
  const r2 = await open(browser, 'Receiver Two');
  const data = randomBytes(400_000);
  await pick(a.page, data);
  await a.page.locator('#opt-multi').check();
  await a.page.getByRole('button', { name: /Open lobby/ }).click();
  expect(await readVisibleQrPayload(a.page, LOBBY_LABEL)).toMatch(/#\/lobby\/[\w-]{43}\.[\w-]{22}\.[\w-]{43}$/);
  await scan(r1.page, a.page, LOBBY_LABEL);
  await scan(r2.page, a.page, LOBBY_LABEL);
  await expect(r1.page.locator('#lobby-status')).toContainText(/approve/i, { timeout: 20_000 });
  await expect(a.page.locator('#hub-slots').getByText('Receiver One')).toBeVisible({ timeout: 20_000 });
  await expect(a.page.locator('#hub-slots').getByText('Receiver Two')).toBeVisible({ timeout: 20_000 });
  // nothing happens until the sender approves each device
  await expect(r1.page.getByRole('heading', { name: 'Incoming files' })).toHaveCount(0);
  await a.page.getByRole('button', { name: 'Approve' }).first().click();
  await a.page.getByRole('button', { name: 'Approve' }).first().click();
  for (const r of [r1, r2]) {
    await expect(r.page.getByRole('heading', { name: 'Incoming files' })).toBeVisible({ timeout: 40_000 });
    await r.page.getByRole('button', { name: 'Accept', exact: true }).click();
  }
  await expect(a.page.locator('#hub-slots').getByText('Delivered and verified')).toHaveCount(2, { timeout: 60_000 });
  for (const r of [r1, r2]) {
    await expect(r.page.getByText('Received and verified')).toBeVisible({ timeout: 30_000 });
    expect(await downloaded(r.page, 'm.bin')).toBe(sha(data));
  }
  await a.ctx.close(); await r1.ctx.close(); await r2.ctx.close();
});

const LAYOUTS = ['glass', 'minimal', 'aurora', 'crystal', 'workspace', 'tech'];
test('six layouts: switch without losing state, no horizontal overflow on desktop and phone, no axe violations', async ({ browser }) => {
  // 600 s: the aurora layout's infinite background-position animation repaints a full-viewport gradient every frame; on
  // software-rendered CI runners (no GPU) that alone costs minutes across the 7 axe scans. Assertions are unchanged.
  test.setTimeout(600_000);
  for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 800 }]) {
    const { ctx, page } = await open(browser, 'Layout tester', vp);
    await go(page, '#/send');
    await page.locator('input[type=file]:not([webkitdirectory])').setInputFiles({ name: 'keep.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
    for (const id of LAYOUTS) {
      await go(page, '#/theme');
      await page.locator(`#layout-${id}`).click();
      await expect(page.locator('html')).toHaveAttribute('data-layout', id);
      for (const r of ['', 'send', 'receive', 'settings', 'theme', 'tools', 'diagnostics']) {
        await go(page, `#/${r}`);
        await expect(page.locator('h1').first()).toBeVisible();
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${id} #/${r} at ${vp.width}px`).toBeLessThanOrEqual(1);
        if (vp.width === 1280 || r === '') {
          await page.waitForTimeout(450); // let colour transitions finish; axe must sample settled colours
          const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
          expect(res.violations.map((v) => `${id} ${r}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target}`)).toEqual([]);
        }
      }
    }
    await go(page, '#/send');
    await expect(page.getByText('keep.txt')).toBeVisible(); // the selection survived every layout switch
    await ctx.close();
  }
});

test('floating windows and command palette work from the keyboard', async ({ browser }) => {
  const { ctx, page } = await open(browser, 'Keys', { width: 1280, height: 800 });
  await page.keyboard.press('Alt+w');
  const win = page.locator('#win-live');
  await expect(win).toBeVisible();
  const bar = win.locator('.fwin-bar');
  const x0 = (await win.boundingBox())!.x;
  await bar.focus();
  await page.keyboard.press('ArrowLeft');
  expect((await win.boundingBox())!.x).toBeLessThan(x0);
  await page.keyboard.press('Escape');
  await expect(win).toHaveClass(/min/);
  await page.keyboard.press('Control+k');
  await page.locator('.palette input').fill('settings');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/settings$/);
  await ctx.close();
});

/**
 * A/B proof that Global Direct never falls back to a relay. Both browsers have a TURN relay available (the e2e TURN
 * stack) and we sabotage every non-relay candidate. Online mode then connects THROUGH the relay; Global Direct must
 * fail honestly, never ask for TURN credentials, and transfer nothing.
 */
async function sabotaged(browser: Browser, name: string, frames: string[]) {
  const c = await open(browser, name);
  await c.ctx.addInitScript(() => {
    const orig = RTCPeerConnection.prototype.addIceCandidate;
    RTCPeerConnection.prototype.addIceCandidate = function (this: RTCPeerConnection, cand?: RTCIceCandidateInit | null) {
      if (cand && typeof cand.candidate === 'string' && !/ typ relay/.test(cand.candidate)) return Promise.resolve();
      return (orig as (c?: RTCIceCandidateInit) => Promise<void>).call(this, cand ?? undefined);
    } as typeof orig;
  });
  await c.page.routeWebSocket(/\/v1\/sessions\//, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => { frames.push(String(m)); server.send(m); });
    server.onMessage((m) => { frames.push(String(m)); ws.send(m); });
  });
  await c.page.goto('./');
  return c;
}
const turnCalls = async () => ((await (await fetch('http://127.0.0.1:8898/calls')).json()) as unknown[]).length;

test('control: with direct paths sabotaged, Online mode connects through the relay', async ({ browser }) => {
  test.setTimeout(120_000);
  const frames: string[] = [];
  const a = await sabotaged(browser, 'A', frames);
  const b = await sabotaged(browser, 'B', frames);
  const data = randomBytes(300_000);
  await pick(a.page, data);
  await a.page.getByRole('button', { name: 'Create QR code' }).click();
  await readVisibleQrPayload(a.page);
  await scan(b.page, a.page, 'Scan this QR code to pair devices');
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(a.page.locator('#send-status')).toContainText('through a relay server', { timeout: 60_000 });
  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 30_000 });
  expect(frames.some((f) => f.includes('turn-req'))).toBe(true);
  await a.ctx.close(); await b.ctx.close();
});

test('Global Direct, same sabotage and a relay available: fails honestly, no TURN request, nothing transferred', async ({ browser }) => {
  test.setTimeout(150_000);
  const frames: string[] = [];
  const before = await turnCalls();
  const a = await sabotaged(browser, 'A', frames);
  const b = await sabotaged(browser, 'B', frames);
  await pick(a.page, randomBytes(300_000));
  await a.page.locator('#mode-global').click();
  await a.page.getByRole('button', { name: 'Create QR code' }).click();
  await readVisibleQrPayload(a.page);
  await scan(b.page, a.page, 'Scan this QR code to pair devices');
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  // Whichever side times out first explains; the other reports that the peer closed. Both must fail, neither may relay.
  await expect(b.page.locator('#recv-error')).toContainText(/direct connection between the two devices could not be established/i, { timeout: 100_000 });
  await expect(a.page.locator('#send-status')).toContainText(/could not be established|receiver closed the connection/i, { timeout: 30_000 });
  await expect(a.page.getByRole('button', { name: /Try again/ })).toBeVisible();
  await expect(b.page.getByText('Received and verified')).toHaveCount(0);
  await expect(a.page.getByText(/through a relay server/)).toHaveCount(0);
  expect(frames.some((f) => f.includes('turn-req'))).toBe(false); // credentials for a relay were never requested
  expect(await turnCalls()).toBe(before); // and the credential service was never called
  await a.ctx.close(); await b.ctx.close();
});

test('Global Direct with the forced-relay switch still refuses to relay (policy beats the switch)', async ({ browser }) => {
  test.setTimeout(90_000);
  const frames: string[] = [];
  const before = await turnCalls();
  const a = await open(browser, 'A');
  const b = await open(browser, 'B');
  for (const p of [a.page, b.page]) {
    await p.routeWebSocket(/\/v1\/sessions\//, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => { frames.push(String(m)); server.send(m); });
      server.onMessage((m) => { frames.push(String(m)); ws.send(m); });
    });
    await p.goto('./?relay=1');
  }
  const data = randomBytes(200_000);
  await pick(a.page, data);
  await a.page.locator('#mode-global').click();
  await a.page.getByRole('button', { name: 'Create QR code' }).click();
  await readVisibleQrPayload(a.page);
  await scan(b.page, a.page, 'Scan this QR code to pair devices');
  await b.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(b.page.getByText('Received and verified')).toBeVisible({ timeout: 60_000 });
  await expect(a.page.locator('#send-status')).toContainText('verified direct connection');
  await expect(a.page.getByText(/through a relay server/)).toHaveCount(0);
  expect(frames.some((f) => f.includes('turn-req'))).toBe(false);
  expect(await turnCalls()).toBe(before);
  await a.ctx.close(); await b.ctx.close();
});

test('Six-digit lobby pairing remains disabled until audited PAKE is available', async ({ browser }) => {
  const a = await open(browser, 'Code sender');
  const data = randomBytes(32_000);
  await pick(a.page, data);
  await a.page.locator('#opt-multi').check();
  await a.page.getByRole('button', { name: /Open lobby/ }).click();
  await expect(a.page.locator('#pair-box')).toBeVisible({ timeout: 20_000 });
  await expect(a.page.locator('#pair-note')).toContainText(/disabled until an audited PAKE/i);
  await expect(a.page.locator('#pair-code-btn')).toHaveCount(0);
  await a.ctx.close();
});

test('Six-digit receiver entry is unavailable; QR link and local mode remain available', async ({ browser }) => {
  const r = await open(browser, 'Code receiver');
  await go(r.page, '#/receive');
  await r.page.locator('summary', { hasText: 'Camera not working' }).click();
  await expect(r.page.getByText(/Six-digit pairing is disabled until an audited PAKE/i)).toBeVisible();
  await expect(r.page.locator('#pair6')).toHaveCount(0);
  await expect(r.page.locator('#pair6-go')).toHaveCount(0);
  await expect(r.page.locator('#code-input')).toBeVisible();
  await expect(r.page.locator('#local-start')).toBeVisible();
  await r.ctx.close();
});
