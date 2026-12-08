import { expect, test, type Page } from '@playwright/test';

/**
 * Regression tests for the "completely unstyled page" defect: the page's strict Content-Security-Policy
 * (style-src 'self') blocked stylesheets that Vite injects as <style> elements in development.
 * These run against the production build served at /FlashDrop/ (see dev-rendering.spec.ts for the dev server).
 */
const LAYOUTS = ['glass', 'minimal', 'aurora', 'crystal', 'workspace', 'tech'] as const;
const ROUTES = ['', 'send', 'receive', 'pair', 'scan', 'transfer', 'history', 'settings', 'tools', 'diagnostics', 'theme', 'privacy', 'help', 'about'];

/** Records CSP violations (securitypolicyviolation events + console reports), page errors and failed requests. */
async function watch(page: Page) {
  const problems: string[] = [];
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy/i.test(m.text())) problems.push(`csp: ${m.text()}`); });
  page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()}`));
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`http ${r.status()}: ${r.url()}`); });
  return { problems, csp: () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp) };
}

async function styled(page: Page) {
  return page.evaluate(() => {
    const cs = getComputedStyle(document.body);
    return { font: cs.fontFamily, bg: cs.backgroundColor, sheets: document.styleSheets.length, layout: document.documentElement.dataset.layout ?? '' };
  });
}

test('the stylesheet is a real file that loads, and the page is visibly styled', async ({ page }) => {
  const sheets: number[] = [];
  page.on('response', (r) => { if (r.url().endsWith('.css')) sheets.push(r.status()); });
  const w = await watch(page);
  await page.goto('./');
  await page.waitForLoadState('networkidle');
  expect(sheets).toEqual([200]);
  const s = await styled(page);
  expect(s.sheets).toBeGreaterThan(0);
  expect(s.font).not.toMatch(/Times/i);
  expect(s.bg).not.toBe('rgba(0, 0, 0, 0)');
  // links are styled (the unstyled page showed default blue underlined links)
  expect(await page.locator('a.choice').first().evaluate((a) => getComputedStyle(a).textDecorationLine)).toBe('none');
  expect(await page.locator('.btn').first().evaluate((b) => getComputedStyle(b).borderTopLeftRadius)).not.toBe('0px');
  expect(await w.csp()).toEqual([]);
  expect(w.problems).toEqual([]);
});

test('production CSP has no unsafe-inline, unsafe-eval or nonce', async ({ page }) => {
  await page.goto('./');
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(csp).toContain("style-src 'self'");
  expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|nonce-/);
  expect(await page.locator('style').count()).toBe(0);
});

for (const layout of LAYOUTS) {
  test(`layout "${layout}": every screen is styled, no CSP violations, no horizontal scroll (desktop and phone)`, async ({ browser }) => {
    for (const vp of [{ width: 1280, height: 800, mobile: false }, { width: 390, height: 800, mobile: true }]) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.mobile, hasTouch: vp.mobile });
      await ctx.addInitScript((l) => { try { localStorage.setItem('flashdrop.appearance.v1', JSON.stringify({ layout: l })); } catch { /* storage unavailable */ } }, layout);
      const page = await ctx.newPage();
      const w = await watch(page);
      for (const r of ROUTES) {
        await page.goto(`./#/${r}`);
        await expect(page.locator('h1').first()).toBeVisible();
        const s = await styled(page);
        expect(s.layout, `${layout}/${r}`).toBe(layout);
        expect(s.sheets).toBeGreaterThan(0);
        expect(s.font).not.toMatch(/Times/i);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${layout}/${r} ${vp.width}px`).toBeLessThanOrEqual(1);
      }
      expect(await w.csp()).toEqual([]);
      expect(w.problems.filter((p) => !/getUserMedia|signaling/i.test(p))).toEqual([]);
      await ctx.close();
    }
  });
}

test('changing theme, layout and colours at runtime causes no CSP violation (CSSOM style updates are allowed)', async ({ page }) => {
  const w = await watch(page);
  await page.goto('./#/theme');
  for (const name of ['Luxury Glass', 'Minimal Studio', 'Aurora Dark', 'Crystal Light', 'Professional Workspace', 'Futuristic Technology']) {
    await page.getByRole('button', { name: new RegExp(name) }).first().click();
    await expect(page.locator('html')).toHaveAttribute('data-layout', /.+/);
  }
  await page.goto('./#/settings');
  await page.locator('#set-theme').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await w.csp()).toEqual([]);
  expect(w.problems).toEqual([]);
});

test('install: no install button without a browser prompt; user click is what calls prompt()', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('#install-btn')).toBeHidden();
  // Simulate Chromium's beforeinstallprompt. The app must suppress the automatic banner and wait for a click.
  const state = await page.evaluate(async () => {
    const ev = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
    (window as unknown as { __prompted: number }).__prompted = 0;
    ev.prompt = async () => { (window as unknown as { __prompted: number }).__prompted++; };
    ev.userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(ev);
    await new Promise((r) => setTimeout(r, 50));
    return { prevented: ev.defaultPrevented, prompted: (window as unknown as { __prompted: number }).__prompted };
  });
  expect(state).toEqual({ prevented: true, prompted: 0 });
  await expect(page.locator('#install-btn')).toBeVisible();
  await page.locator('#install-btn').click();
  expect(await page.evaluate(() => (window as unknown as { __prompted: number }).__prompted)).toBe(1);
  await expect(page.locator('#install-btn')).toBeHidden(); // single-use event: no broken second button
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  await expect(page.locator('#install-note')).toHaveText(/installed on this device/i);
});

test('manifest and icons are valid under the /FlashDrop/ base', async ({ page, request }) => {
  await page.goto('./');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  const res = await request.get(new URL(href!, page.url()).toString());
  expect(res.status()).toBe(200);
  const m = await res.json();
  expect(m.display).toBe('standalone');
  for (const icon of m.icons) {
    const r = await request.get(new URL(icon.src, new URL(href!, page.url())).toString());
    expect(r.status(), icon.src).toBe(200);
  }
});
