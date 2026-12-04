# Development

- Stack: Vite 8, TypeScript (strict), Vitest, Playwright, ESLint. Runtime dependencies: `@noble/hashes` (SHA-256), `qrcode`, `jsqr`, a bundled font. No framework.
- `src/core/` has no DOM dependencies except WebRTC/Blob APIs and is unit-tested in Node. `src/app/session.ts` holds app state. `src/ui/` builds DOM with the `h()` helper. **Never use `innerHTML`**; ESLint forbids it.
- Routing is hash based (`#/send`) so GitHub Pages never sees nested paths.
- Base path is `/FlashDrop/` (`vite.config.ts`). The service worker (`sw.js`) is generated at build time with the exact asset list.
- Local browser tests: see [TESTING.md](TESTING.md).
- Handoff state for another session: [docs/PROGRESS.md](docs/PROGRESS.md). Always `git fetch` and read recent commits first.
