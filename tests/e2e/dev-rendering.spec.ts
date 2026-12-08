import { expect, test } from '@playwright/test';

/**
 * Regression for the Windows report: `npm run dev` showed a completely unstyled page because Chrome blocked Vite's injected
 * <style> elements under style-src 'self'. The dev server (port 5174 here) must now render fully styled with a clean console,
 * while keeping a policy without 'unsafe-inline'.
 */
test.use({ baseURL: 'http://localhost:5174/FlashDrop/' });

test('dev server renders styled with zero CSP violations and no unsafe-inline', async ({ page }) => {
  const violations: string[] = [];
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) violations.push(m.text()); });
  await page.goto('./');
  await expect(page.locator('h1').first()).toBeVisible();
  await page.waitForTimeout(500);
  const m = await page.evaluate(() => ({ font: getComputedStyle(document.body).fontFamily, bg: getComputedStyle(document.body).backgroundColor, sheets: document.styleSheets.length, csp: (window as unknown as { __csp: string[] }).__csp }));
  expect(m.font).not.toMatch(/Times/i);
  expect(m.bg).not.toBe('rgba(0, 0, 0, 0)');
  expect(m.sheets).toBeGreaterThan(0);
  expect(m.csp).toEqual([]);
  expect(violations).toEqual([]);
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(csp).not.toMatch(/unsafe-inline|unsafe-eval/);
  expect(csp).toMatch(/style-src 'self' 'nonce-/);
  for (const r of ['send', 'receive', 'theme', 'settings']) {
    await page.goto(`./#/${r}`);
    await expect(page.locator('h1').first()).toBeVisible();
  }
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
});
