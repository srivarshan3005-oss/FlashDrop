# FlashDrop features

## The 31 new features

**Provenance.** The originally approved 31-feature list could not be recovered. These 31 were chosen by an earlier implementer, so this is an inferred list, not the approved one, and no requirement here was invented later. Layouts, themes, fonts, floating windows and screen redesigns are UI work and are not counted.

**Baseline or addition.** "Addition (inferred)" means the feature is not part of the baseline described in the project requirements. "Uncertain" (features 1 and 2) means the requirements describe Local and Global Direct as modes that already existed and had to be preserved, so they may belong to the baseline rather than to the 31; this cannot be settled without the original list. The count stays at 31 rather than inventing a replacement.

**Status.** All 31 are implemented and reachable from the UI. None is a placeholder or decorative control. Evidence levels, strongest first: real Chromium end-to-end test, real WebRTC in Node (werift), unit test with browser APIs stubbed. Nothing was tested on physical devices, real networks, Firefox, WebKit or Windows. See `docs/TEST-REPORT.md`.

| # | Feature | Class | Status | Evidence | Limitations |
|---|---|---|---|---|---|
| 1 | **Global Direct mode** | Uncertain | Implemented | `modes.real.test.ts` (werift), `modules.test.ts`; Chromium e2e: verified direct path, relay A/B proof, no TURN request when direct is blocked, forced-relay switch refused | Direct connectivity depends on NATs and firewalls and is never guaranteed. Loopback only; no real separate networks. |
| 2 | **Local (no-internet) mode** | Uncertain | Implemented | `modes.real.test.ts`, `modules.test.ts`; Chromium e2e (two codes, no signaling, byte-identical file) | Needs a shared LAN without client isolation. Tested on loopback only. |
| 3 | **Network readiness check** | Addition (inferred) | Implemented | `diagnostics.test.ts` (logic) | The candidate gathering needs a real browser and network; only the logic is tested. |
| 4 | **Connection diagnostics** | Addition (inferred) | Implemented | `diagnostics.test.ts`, `ui.smoke.test.ts`; Diagnostics screen renders in the Chromium layout matrix | Reflects what the browser reports. |
| 5 | **One-click retry** | Addition (inferred) | Implemented | `features.test.ts` (unit); Chromium e2e: after the receiver disappears the sender gets "Try again" and a fresh QR for the same files | Pairs again from scratch; it does not resume a partial file. |
| 6 | **Latency meter** | Addition (inferred) | Implemented | `extras.test.ts`, `modules.test.ts` | Data-channel round trip, not network ping. |
| 7 | **Multi-receiver lobby (one QR, many devices)** | Addition (inferred) | Implemented | Worker integration tests on workerd; `modes.real.test.ts` hub; Chromium e2e: 1 QR, 2 real browsers, both byte-identical | Not tested with 3 to 8 real devices or against the deployed Worker (which must run this version). |
| 8 | **Per-receiver join approval** | Addition (inferred) | Implemented | Worker tests, hub test, e2e (nothing transfers before approval) | - |
| 9 | **Concurrent per-receiver transfers** | Addition (inferred) | Implemented | Hub test (3 receivers, one removed); e2e with 2 receivers | Simulated receivers share one machine. |
| 10 | **Aggregate throughput dashboard** | Addition (inferred) | Implemented | Hub stats test; **Chromium e2e (`features.spec.ts`)**: counts start at 0 with no invented speed, end at Delivered 2 / Failed 0 / Receiving now 0, peak combined speed measured, graph rendered | Speeds measured on loopback. |
| 11 | **Fair scheduling and memory budget** | Addition (inferred) | Implemented | `tuner.test.ts`, hub test (cap of 2 with 3 receivers) | Memory behaviour not profiled in a real browser with many large files. |
| 12 | **Per-receiver pause, resume, remove** | Addition (inferred) | Implemented | Remove: hub test; pause/resume: existing Sender tests | Per-receiver pause/resume has no browser test. |
| 13 | **Adaptive chunk and buffer tuner** | Addition (inferred) | Implemented | `tuner.test.ts`, `maxmessage.test.ts`, benchmark | Tuning quality on real networks is unmeasured. |
| 14 | **Read-ahead from disk** | Addition (inferred) | Implemented | `extras.test.ts`, every transfer test | - |
| 15 | **Bandwidth limiter** | Addition (inferred) | Implemented | `tuner.test.ts`, `extras.test.ts` (real pacing) | - |
| 16 | **Live speed graph** | Addition (inferred) | Implemented | `extras.test.ts`; visible in the e2e dashboard test | - |
| 17 | **Loopback benchmark tool** | Addition (inferred) | Implemented | CLI benchmark (`npm run bench`); the Tools screen renders in the layout matrix | The in-app benchmark button was not run in a real browser. Results are loopback only and are labelled so. |
| 18 | **Per-file SHA-256 report** | Addition (inferred) | Implemented | `extras.test.ts`; e2e downloads are hashed against the sender | - |
| 19 | **File hash verifier tool** | Addition (inferred) | Implemented | `modules.test.ts`, `ui.smoke.test.ts` | - |
| 20 | **Storage space hint** | Addition (inferred) | Implemented | `features.test.ts` (estimate, shortfall, never negative, unsupported and failing APIs) | Browser storage estimates are approximate; the real API was not exercised. |
| 21 | **Duplicate selection detection** | Addition (inferred) | Implemented | `modules.test.ts` | - |
| 22 | **File preview** | Addition (inferred) | Implemented | `features.test.ts`: raster images and text only; HTML shown as inert text; SVG, executables and archives refused; truncation; object URL revoked | Unit level with a DOM simulator; not browser-tested. |
| 23 | **Paste-to-send** | Addition (inferred) | Implemented | `modules.test.ts` (naming); **Chromium e2e (`features.spec.ts`)**: a real paste event adds files, a screenshot gets a timestamped name, a real name is kept, text-only paste is left alone, and the pasted file transfers byte-identical | A synthetic clipboard event was used; the OS clipboard was not. |
| 24 | **Text snippet messages** | Addition (inferred) | Implemented | `extras.test.ts`, `modules.test.ts` | - |
| 25 | **Transfer queue** | Addition (inferred) | Implemented | `features.test.ts`; **Chromium e2e**: a second batch queued during the first is offered automatically, approved by the receiver and arrives byte-identical | The Send screen keeps the current selection, so clear it before queuing only the new files. |
| 26 | **Command palette and keyboard shortcuts** | Addition (inferred) | Implemented | `ui.smoke.test.ts`, Chromium e2e (Ctrl+K, window keys) | - |
| 27 | **Screen wake lock** | Addition (inferred) | Implemented | `features.test.ts` (requested only while transferring and enabled, released after, tolerates refusal) | The browser API is stubbed; support varies by browser. |
| 28 | **Completion notifications, sound, title and badge progress** | Addition (inferred) | Implemented | `features.test.ts` (once per transfer, only when enabled, granted and the tab is hidden; tone only when on; title and badge cleared) | Browser APIs stubbed; notification and badge support varies, and iOS Safari support is limited. |
| 29 | **Invite sharing** | Addition (inferred) | Implemented | `features.test.ts` (copy, Web Share only where available, cancelled share is not an error, failed copy explained, read-only code reveal, local codes not shareable) | Web Share and clipboard are stubbed; the real share sheet was not opened. |
| 30 | **History export** | Addition (inferred) | Implemented | `modules.test.ts` (formula-safe CSV, JSON) | - |
| 31 | **Theme import and export** | Addition (inferred) | Implemented | `appearance.test.ts`, `ui.smoke.test.ts`; Theme screen in the layout matrix | - |

Features with real-browser evidence added in this release: 5, 10, 23, 25. Features whose only evidence is unit tests with stubbed browser APIs: 20, 22, 27, 28, 29. Features that still lack a real-browser test: 3, 12, 17.

## Pre-existing features that were preserved

One-scan online pairing, automatic return signaling, optional TURN relay in Online mode, chunked transfer with backpressure, pause/resume/cancel, SHA-256 verification, file-system streaming on Chromium, offline PWA, history, settings. Their existing tests still pass.

## UI redesign (not counted above)

Six genuine layouts (Luxury Glass, Minimal Studio, Aurora Dark, Crystal Light, Professional Workspace, Futuristic Technology) that rearrange the shell (side rail, top bar, bottom dock, right inspector) without losing page state; light and dark; custom accent, text, background, surface and panel colours with a contrast check; six gradient presets; six free self-hosted fonts with separate heading and body choice; border, shadow, radius and text-size controls; motion control that respects the OS setting; draggable, resizable, minimisable floating windows (Live transfers, Diagnostics) with keyboard control.
