# Verification update, 2026-12-11 (overrides conflicting statements below)

NOT a verified-complete release.

Fixed: TypeScript errors that broke the production build; blank page caused by CSP blocking WebAssembly (added 'wasm-unsafe-eval'); Worker six-digit routes now return 410 unless ENABLE_CODE_ROUTES=true (tests only); Worker code tests now run.

PASS: typecheck, lint, 339 unit tests, 47 Worker tests, Worker typecheck, production build.
FAIL: browser end-to-end (substitute Chromium 131). Full run stopped at its time limit: 13 passed, 10 failed, 46 not run. transfer.spec: the first 8 tests failed; the two error excerpts inspected showed the sender QR not appearing. Cause not diagnosed. Do not release until resolved.
NOT TESTED: Android, Windows, Linux, macOS and iOS builds; real devices; PWA offline.

# FlashDrop implementation status — 2026-12-11

This file is the authoritative status for this archive. It replaces older, internally contradictory status statements. A source file or test declaration is not proof that a feature builds, works on a device, or has passed acceptance testing.

## Release identity

- Project: FlashDrop, MIT-licensed, PWA-first peer-to-peer file transfer.
- Archive source lineage: `FlashDrop-REVIEWED-UPDATED.zip`, followed by the documented source and documentation changes in this release.
- Git history is not included; no branch, commit, remote push, deployment, or external account change is claimed.
- This archive is an engineering handoff, **not a fully verified or 100%-complete application**.

## Current security posture

- **QR pairing:** source implements a fresh 32-byte key in the QR URL fragment and Noise NNpsk0 application-layer encryption. The fragment key is not sent in HTTP requests. Handshake or authenticated-record failure terminates the secure channel; there is no cleartext fallback.
- **Local pairing:** uses the same Noise secure-channel implementation with a one-time key exchanged in the local pairing code. Treat that code as a secret and share it privately.
- **Six-digit pairing:** disabled in the sender/receiver UI and rejected by client entry points. Worker code-book routes and their code-book unit tests remain, but that is not an available secure pairing feature. No vetted PAKE, protocol version negotiation, or automatic PAKE binding to the WebRTC connection is implemented. Do not enable it or describe the manual key-check string as equivalent to PAKE.
- **File integrity:** source includes SHA-256 integrity checks and resume-prefix verification. Actual large-file, quota, crash, and real-browser behaviour remains unverified on this archive.
- **Screen sharing:** source is view-only, requires explicit browser capture permission, and includes stop/cleanup and a media gate. Video uses WebRTC DTLS-SRTP; the Noise data-channel wrapper does not encrypt the video stream. Real-browser interoperability is unverified. No remote operating-system control or recording feature is provided.

## Platform source and evidence

| Platform | Source present | Build in this environment | Real device / OS test | Status |
|---|---|---|---|---|
| Browser / PWA | Yes | Not verified; dependencies could not be installed | Not run on this archive | Source present; acceptance unverified |
| Android | Kotlin WebView shell, file picker, QR camera permission flow, streamed save bridge, incoming share-sheet source, foreground-service source | Not built; Android SDK/Gradle unavailable | Not run | Partial native source; transfer lifecycle and process-death recovery not complete/verified |
| Windows Tauri | Rust/Tauri shell and Windows config | Not built; Rust/Cargo and Windows unavailable | Not run | Unbuilt source |
| Linux Tauri | Linux Tauri config | Not built; Rust/Cargo and Linux unavailable | Not run | Configuration only; unbuilt |
| macOS Tauri | macOS Tauri config | Not built; Rust/Cargo and macOS unavailable | Not run | Configuration only; unbuilt |
| iOS | SwiftUI/WKWebView host source and XcodeGen project spec | Not built; Xcode/macOS unavailable | Not run | Host-shell source only; not a completed native transfer app |

The existence of source/configuration is not evidence of a successful build or a complete native application.

## Worker

Cloudflare Worker and Durable Object source are present. The code-book logic has a real Node test suite. Worker integration requires the project dependencies and local Cloudflare runtime; it was not run for this archive. The Worker is optional: local/offline mode does not require hosted signaling. No paid hosting, TURN, or cloud storage is required for local mode.

## Verification performed for this archive

| Check | Command / method | Result |
|---|---|---|
| Original and release ZIP integrity | Python `zipfile.testzip()` | Passed |
| Worker code-book tests | From `worker/`: `node --experimental-strip-types --test test/codes.test.mjs` | **13 passed, 0 failed** |
| Root dependency installation | `npm ci --ignore-scripts --no-audit --no-fund` | Timed out; partial `node_modules` is not usable |
| Worker integration | `node --test worker/test/integration.test.mjs` | Not run successfully; dependency `ws` unavailable |
| TypeScript typecheck | `npm run typecheck` | Not run successfully; install incomplete |
| ESLint, Vitest, production build, Playwright | Project scripts | Not run; install incomplete |
| Android / Tauri / iOS builds | Native toolchains | Not run; toolchains unavailable |
| Hardware / real-network acceptance | Physical devices | Not run |

The 13 Worker tests cover the code-book mechanics only. They do not prove PAKE, malicious-relay resistance, a deployed Worker, or a working six-digit pairing flow.

## Remaining work

1. Integrate a vetted, maintained, reviewed CPace/SPAKE2 PAKE only after its provenance, security review, implementation status, and interoperability can be independently verified. Add protocol versioning, downgrade resistance, binding to the actual WebRTC connection identity/fingerprints, known-answer vectors, and malicious-relay/substitution tests. Until then, keep six-digit pairing disabled.
2. Complete Android receive/send flows, SAF folder support where supported, foreground transfer lifecycle, share-out, interruption handling, and durable recovery; build and test on physical Android hardware.
3. Build and validate Windows, Linux, and macOS Tauri targets on their supported hosts; verify native dialogs, streaming saves, navigation restrictions, offline startup, QR and interoperability.
4. Complete iOS integration and transfer lifecycle, then build with Xcode and test on physical devices.
5. Install locked dependencies successfully, then run typecheck, lint, Vitest, Worker integration, production build, Playwright, and dependency/security audits. Fix every genuine failure and add regression tests.
6. Run Windows 11 PowerShell and real-network / multi-device acceptance tests, including large files, resume, quota errors, screen-share permission/stop, and offline operation.

## Release decision

This ZIP is packaged source with a passing archive-integrity check and a passing 13-test Worker code-book suite. It is **not** a completed, fully tested, production-certified, or 100%-complete FlashDrop release. Do not make those claims until the remaining work above has evidence.
