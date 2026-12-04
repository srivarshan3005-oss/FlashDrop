# Testing

| Layer | Command | What it is |
|---|---|---|
| Unit | `npm test` | sanitising, protocol validation, codes, store, formatting, sinks (fake File System API) |
| Integration, **mocked** | `npm test` (`transfer.mock.test.ts`) | Sender/Receiver over an in-memory channel: integrity, multi-file, backpressure, reject, cancel, corruption, disconnect, hostile peer |
| Integration, **real WebRTC (Node)** | `npm test` (`webrtc.real.test.ts`) | Real ICE/DTLS/SCTP via `werift` between two peers using FlashDrop's own codes and engine |
| **Real browsers** | `npm run build && npm run test:e2e` | Playwright + Chromium: every screen, themes, mobile layout, axe accessibility (light/dark), offline, and two separate browser contexts transferring real files through the UI |

Mocked tests prove protocol logic, not network behavior. Browser tests run on one machine over loopback, so they do **not** prove cross-NAT or cross-device performance. Real-device and cross-network testing must be done by hand.

Running Playwright where browsers cannot be downloaded: set `FD_CHROMIUM` to a Chromium binary and `FD_CHROMIUM_ARGS` to launch flags (e.g. `--no-sandbox`). CI uses `npx playwright install --with-deps chromium`.

Lighthouse CI runs in GitHub Actions (`lighthouserc.json`).
