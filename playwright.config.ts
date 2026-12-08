import { defineConfig, devices } from '@playwright/test';

// Locally (no Playwright browser download available) set FD_CHROMIUM to a Chromium binary and
// FD_CHROMIUM_ARGS to extra launch flags. In CI the standard Playwright Chromium is used.
const extra = (process.env.FD_CHROMIUM_ARGS ?? '').split(' ').filter(Boolean);

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4173/FlashDrop/',
    ...devices['Desktop Chrome'],
    launchOptions: {
      executablePath: process.env.FD_CHROMIUM || undefined,
      // Let two local browser contexts resolve each other's host candidates (no mDNS obfuscation).
      args: ['--disable-features=WebRtcHideLocalIpsWithMdns', ...extra],
    },
  },
  webServer: [
    // Test-only TURN server + stand-in for Cloudflare's credential API (see tests/e2e/turn-stack.mjs).
    { command: 'node tests/e2e/turn-stack.mjs', url: 'http://127.0.0.1:8898/health', reuseExistingServer: !process.env.CI, timeout: 30_000 },
    // Real signaling Worker (workerd via wrangler dev) with Durable Objects, started locally for the tests.
    { command: 'npm --prefix worker run dev:test', url: 'http://127.0.0.1:8787/v1/health', reuseExistingServer: !process.env.CI, timeout: 90_000 },
    // Vite development server, for the dev-mode rendering regression test (dev-rendering.spec.ts).
    { command: 'npx vite --port 5174 --strictPort --bypass-lock', url: 'http://localhost:5174/FlashDrop/', reuseExistingServer: !process.env.CI, timeout: 60_000 },
    // The app, built in e2e mode so it talks to that Worker.
    { command: 'npm run build:e2e && npm run preview:e2e', url: 'http://localhost:4173/FlashDrop/', reuseExistingServer: !process.env.CI, timeout: 120_000 },
  ],
});
