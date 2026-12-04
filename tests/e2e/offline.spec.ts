import { expect, test } from '@playwright/test';

test('app shell works offline after first load (service worker)', async ({ page, context }) => {
  await page.goto('./');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); // become controlled
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Send files straight to another device.' })).toBeVisible();
  await page.goto('./#/send');
  await expect(page.getByRole('heading', { name: 'Send files' })).toBeVisible();
  const cacheCount = await page.evaluate(async () => (await globalThis.caches.keys()).filter((k: string) => k.startsWith('flashdrop-')).length);
  expect(cacheCount).toBe(1);
  await context.setOffline(false);
});
