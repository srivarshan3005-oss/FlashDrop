# Development

- Stack: Vite 8, TypeScript (strict), Vitest, Playwright, ESLint. Runtime dependencies: `@noble/hashes` (SHA-256), `qrcode`, `jsqr`, a bundled font. No framework.
- `src/core/` has no DOM dependencies except WebRTC/Blob APIs and is unit-tested in Node. `src/app/session.ts` holds app state. `src/ui/` builds DOM with the `h()` helper. **Never use `innerHTML`**; ESLint forbids it.
- Routing is hash based (`#/send`) so GitHub Pages never sees nested paths.
- Base path is `/FlashDrop/` (`vite.config.ts`). The service worker (`sw.js`) is generated at build time with the exact asset list.
- Local browser tests: see [TESTING.md](TESTING.md).
- Status and open verification gaps: [docs/PROGRESS.md](docs/PROGRESS.md).


## v0.3 commands (Windows 11, PowerShell)

`scripts\setup.ps1` (install), `scripts\run.ps1` (dev), `scripts\test.ps1` (checks; add `-Worker`, `-Bench`, `-E2E`), `scripts\build.ps1`. Benchmarks: `npm run bench`. The scripts were repaired and exercised under PowerShell 7 on Linux only; they have not been run on Windows (see [INSTALLATION.md](INSTALLATION.md)).

## Content-Security-Policy and styles

The policy in `index.html` is strict (`style-src 'self'`, no `unsafe-inline`). Production CSS is a real file. `vite dev` injects CSS as `<style>` elements, so `vite.config.ts` gives the dev server a random per-start nonce (`html.cspNonce` plus the `devStyleNonce` plugin, `apply: 'serve'`). Set styles from code with `element.style.x = ...` or `setProperty` (allowed), never with `setAttribute('style', ...)`, `style="..."` markup or `<style>` elements; `tests/unit/csp.test.ts` fails if either rule is broken.
