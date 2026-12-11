# Real test report (Linux sandbox, Node 22.23.5, 2026-12-11)

Base: FlashDrop-final-candidate-3.zip (SHA-256 8d0abc40...106deb, verified).

## Executed here (real tools, no stand-ins)
| Check | Result |
|---|---|
| `npm ci` | OK |
| `tsc --noEmit` | Was failing (2 errors, tests/unit/pairing-code.test.ts: SenderHub needs 2 args). Fixed; now clean |
| `eslint .` | Was failing (22 errors: Node globals in tools/**/*.mjs). Config fixed; now clean |
| Vitest (real) | 29 files, 319 tests passed (pairing-code file re-run after fix: 12/12) |
| `vite build` | OK |
| `npm audit` | 0 vulnerabilities |
| Worker typecheck | OK |
| Worker integration (`node --test`) | 33/33 passed |
| Worker codes tests | 13/13 passed |

## NOT executed (blockers, nothing claimed)
- `verify-windows.ps1 -E2E`: needs real Windows 11 + PowerShell. Run it on your PC.
- Playwright E2E: browser download (cdn.playwright.dev) blocked by sandbox egress policy.
- Android APK/Gradle/instrumented tests: dl.google.com and repo.maven.apache.org blocked; no Android SDK.
- Tauri/Windows build: no Rust toolchain (static.rust-lang.org blocked), not Windows.
- Linux/macOS/iOS native apps: not started (no toolchains; would be empty scaffolds otherwise).
- PAKE / automatic MITM protection: not implemented. The 64-bit key comparison remains the only
  protection and requires users to compare it manually. No automatic MITM protection is claimed.

## Second session (same sandbox limits; network to Rust, Google, Maven, Gradle and Playwright CDN re-checked: still blocked)
- Re-run of unchanged tests: none (no code changed).
- Added: Tauri Linux/macOS platform configs (JSON validated only), docs/NATIVE-DESKTOP-LINUX-MACOS-IOS.md, docs/PAIRING-PAKE-ASSESSMENT.md.
- Still not executed: Windows verify script, Playwright E2E, Android build/tests, Tauri builds, any device or large-file device test.
- The original 31-feature list: searched the archive (below); not present.

## Third session: implementation
Web (tested): `src/app/native.ts` + `tests/unit/native.test.ts` (3 tests). Native (written, NOT compiled or run): Android service/deep links/JUnit tests,
Tauri navigation guard/single-instance/Rust tests, iOS Swift sources.

## Fourth session (web side executed here; native side only written)
- Added: end-to-end encryption (secure-channel.ts, 9 unit tests, 4 real-WebRTC integration tests), native file picker adapter (8 tests).
- Updated 3 tests to the new key-bearing link format (assertions kept; one regex now expects `.k<key>`, two now read fp/key through parseJoinLink).
- Found and fixed by those tests: a deadlock where a cleartext-allowed responder waited forever for a silent peer (now `plainWaitMs`).
- Full suite after changes: see the run recorded in the delivery message.
