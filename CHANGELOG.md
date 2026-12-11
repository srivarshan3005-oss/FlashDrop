## Unreleased — security and packaging corrections (2026-12-11)
### Changed
- Disabled six-digit-only lobby pairing in the sender and receiver UI until a vetted PAKE with protocol versioning and WebRTC fingerprint/channel binding can be integrated. The client join entry point now fails closed; Worker code-book source is retained but is not exposed as a pairing feature.
- Replaced the old active six-digit end-to-end Playwright scenario with explicit disabled-state assertions. These browser assertions are written but were not run in this environment.
- Added the icon assets referenced by the Tauri Windows, Linux and macOS bundle configurations, generated from the existing project icon. Native builds remain unverified.
- Corrected stale documentation about six-digit pairing and application-layer encryption.

# Changelog

## Unreleased
### Fixed (each with a regression test in `tests/unit/hardening.test.ts`)
- Sender ignores `file-result` for file ids that are not in the offer (they used to count toward completion and grow a map).
- Receiver counts control text in its queue and fails the transfer when a peer keeps sending far past a pause request (32 MiB).
- A storage failure while opening a file now gives the same readable message as write failures.
- Read-ahead reads no longer risk an unhandled rejection when a transfer stops.
- Screen sharing: Stop or leaving the page while the browser picker is open no longer lets the capture go live afterwards; `pagehide` ends sharing.
- In-app Help and the sender retry notice no longer say partial transfers cannot resume.
### Added
- `native/android` and `native/windows`: real source for thin native shells; **never built or run** (see `native/README.md`).
- Key check strengthened to 64 bits and bound to the lobby id (32-bit form could be ground in the code's lifetime).
### Fixed (Windows scripts, by review; not yet run on Windows)
- `check-environment.ps1` resolved `npm` through `Get-Command`, which can return `npm.ps1` (blocked by the default execution policy); it now uses `npm.cmd`.
- `Test-PortInUse` bound ports, which missed IPv6-only listeners such as Vite's default `[::1]`; it now reads the OS listener list.
- `verify-windows.ps1` gates on the environment check and flags tests that passed with no readable count.
- Six-digit codes now come with a **key check** shown on both screens (`3F9A-0C21`) so people can detect a substituted device key; it is a human comparison, not automatic.
- **Six-digit pairing** for multi-receiver lobbies: Worker `CodeDirectory` (migration v3, not deployed), `/v1/codes` and `/v1/codes/redeem`, client API, sender button and receiver input, `docs/PAIRING-CODES.md`. Expiry 5 min, single use, per-client and global brute-force limits, sender approval still required.
- Tests: `worker/test/codes.test.mjs` (13, real Node), `tests/unit/pairing-code.test.ts` (9), 5 workerd and 2 Playwright tests (written, not run), 10 more mutants.
- `docs/TRACEABILITY.md` (requirement matrix; original brief missing, decisions listed) and `docs/NATIVE-APPS.md` (status: not started, blocked).
- Tests: `hardening` (12), `bounded-memory` (1); Playwright specs `recovery.spec.ts` and `share.spec.ts` (written, not run).
- `scripts/verify-windows.ps1` (one script, one report; not yet run on Windows).
- `tools/offline-harness` and `tools/mutation` (22 hand-written mutants; all detected in the latest run).
- `docs/IMPLEMENTATION-STATUS.md` as the authoritative status; `docs/DEVICE-TEST-PLAN.md`; `ROADMAP.md` by area.
### Documentation
- README, SECURITY, PROGRESS, RECOVERY, SCREEN-SHARING, SECURITY-AUDIT, COMPATIBILITY, TESTING and TEST-REPORT synchronised; the old test report is marked as describing an earlier revision.
- **The real test suite was not run** (no network). See `docs/TEST-REPORT.md`.

## 0.2.0 (as in `package.json`)
See [README.md](README.md) and [docs/TEST-REPORT.md](docs/TEST-REPORT.md) for the earlier release notes.

### Review fixes (2026-12-11)
- Worker origin allowlist now treats an absent `ALLOWED_ORIGINS` setting as an empty allowlist and fails closed with `403 origin-not-allowed` instead of throwing a runtime `500`. This does not make an unconfigured Worker usable; operators must still set the exact allowed origin(s).
