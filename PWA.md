# PWA

- `manifest.webmanifest` (relative `start_url`/`scope`, 192/512 and maskable icons), `sw.js` generated at build time.
- The service worker precaches the app shell (HTML, JS, CSS, font, icons) with a version hash, serves cache-first, and cleans old caches. Matching uses `ignoreVary` because hosting adds `Vary` headers that otherwise cause misses.
- Updates: a new worker waits, the app shows an **Update** toast, and reloads after the user accepts (and only when no transfer is running).
- Offline: after one online visit the app loads offline (verified in Chromium). Transfers between two devices on the same network can work without internet when STUN is off. Anything needing another network needs internet.
- Install: user-initiated only. The app captures `beforeinstallprompt`, suppresses the automatic banner and shows an "Install FlashDrop" button on Home that calls `prompt()` when pressed (`src/app/install.ts`). It shows "installed" when already installed or standalone, Add-to-Home-Screen guidance on iOS/iPadOS Safari, and nothing in browsers that offer no install (for example Firefox and desktop Safari). Chrome's console line about `preventDefault()` is the expected note for a deferred prompt. Tested with a simulated event in Chromium; a real browser install was not tested.
- Not a native app. No native projects are included.
