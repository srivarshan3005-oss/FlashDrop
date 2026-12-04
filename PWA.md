# PWA

- `manifest.webmanifest` (relative `start_url`/`scope`, 192/512 and maskable icons), `sw.js` generated at build time.
- The service worker precaches the app shell (HTML, JS, CSS, font, icons) with a version hash, serves cache-first, and cleans old caches. Matching uses `ignoreVary` because hosting adds `Vary` headers that otherwise cause misses.
- Updates: a new worker waits, the app shows an **Update** toast, and reloads after the user accepts (and only when no transfer is running).
- Offline: after one online visit the app loads offline (verified in Chromium). Transfers between two devices on the same network can work without internet when STUN is off. Anything needing another network needs internet.
- Install: Chrome/Edge show an Install button; Safari on iOS uses Add to Home Screen. Install support in other browsers varies and was not tested.
- Not a native app. No native projects are included.
