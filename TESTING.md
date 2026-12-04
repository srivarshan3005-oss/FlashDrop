# Testing

| Layer | Command | What it is |
|---|---|---|
| Unit | `npm test` | sanitising, protocol validation, codes, store, formatting, sinks (fake File System API) |
| Integration, **mocked** | `npm test` (`transfer.mock.test.ts`) | Sender/Receiver over an in-memory channel: integrity, multi-file, backpressure, reject, cancel, corruption, disconnect, hostile peer |
| Integration, **real WebRTC (Node)** | `npm test` (`webrtc.real.test.ts`) | Real ICE/DTLS/SCTP via `werift` between two peers using FlashDrop's own codes and engine |
| **Real browsers** | `npm run build && npm run test:e2e` | Playwright + Chromium: every screen, themes, mobile layout, axe accessibility (light/dark), offline, QR-only pairing, and two separate browser contexts transferring real files through the UI |

Browser pairing tests use a **simulated camera**: the test reads the QR actually drawn by one browser and installs it, into the live page, as the other browser's `getUserMedia` stream, so the app's real scanner (jsQR) decodes it. The stub is installed with `page.evaluate` rather than `addInitScript`, because scan screens are reached by hash navigation, which keeps the same document and the in-memory pairing session (an init script would never run, and a reload would lose the session). This proves the scanning pipeline, not a physical phone camera.

The sender QR does not exist until ICE gathering finishes, which the app allows to take up to `ICE_GATHER_TIMEOUT_MS` (6 s) because public STUN is on by default. Tests therefore wait for the QR with `QR_READY_TIMEOUT_MS` (derived from that constant, in `tests/e2e/qr.ts`), never with sleeps and never with Playwright's default 5 s, and they decode the drawn QR with jsQR rather than only checking that the canvas is visible. A regression test holds ICE gathering open for 5.5 s with `simulateSlowIceGathering`, so the slow-STUN case is exercised deterministically on any network instead of only on CI runners where STUN happens to be slow.

Mocked tests prove protocol logic, not network behavior. Browser tests run on one machine over loopback, so they do **not** prove cross-NAT or cross-device performance. Real-device and cross-network testing must be done by hand.

Running Playwright where browsers cannot be downloaded: set `FD_CHROMIUM` to a Chromium binary and `FD_CHROMIUM_ARGS` to launch flags (e.g. `--no-sandbox`). CI uses `npx playwright install --with-deps chromium`.

Lighthouse CI runs in GitHub Actions (`lighthouserc.json`).
