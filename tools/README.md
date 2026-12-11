# Offline tools (verification stand-ins)

These exist because the environment used for part of the development had **no network**, so `npm ci` could not install Vitest, Vite, ESLint or Playwright. They are **not part of the app** and **not a replacement for the real suite**. Run the real suite with `npm run check` / `scripts\verify-windows.ps1`.

- `offline-harness/` runs the pure-logic Vitest files through esbuild plus a ~100-line stand-in for the Vitest API (`describe`, `it`, `expect`, `vi.fn`) and a `node:crypto` stand-in for `@noble/hashes` SHA-256. Files that need `vite`, `qrcode`, `werift` or a DOM, and tests that use fake timers, cannot run there and are reported BLOCKED or FAIL (harness limit, not a product result). Requires `esbuild` (set `ESBUILD_PATH` if it is not at `/opt/npm-tools/node_modules/esbuild`).
  `node tools/offline-harness/run.mjs tests/unit/protocol.test.ts`
- `mutation/run.mjs` is hand-written mutation testing: it disables one protection at a time in a temporary copy (six-digit code expiry, single use, lockouts and limits, ACK window, SHA-256 verification, size check, resume prefix verification, protocol validation, path sanitising, record validation, recovery cleanup, approval gating, the new hardening fixes, screen-share track stopping) and checks that a test fails. It uses the harness above; with real Vitest it would need the harness swapped out.
  `node tools/mutation/run.mjs`  (exit 1 if any mutant survives)
