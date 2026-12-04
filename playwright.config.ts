import { defineConfig, devices } from '@playwright/test';

// Locally (no Playwright browser download available) set FD_CHROMIUM to a Chromium binary and
// FD_CHROMIUM_ARGS to extra launch flags. In CI the standard Playwright Chromium is used.
const extra = (process.env.FD_CHROMIUM_ARGS ?? '').split(' ').filter(Boolean);

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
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
  webServer: { command: 'npm run preview', url: 'http://localhost:4173/FlashDrop/', reuseExistingServer: !process.env.CI, timeout: 60_000 },
});
