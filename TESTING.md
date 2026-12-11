# Testing

| Layer | Command | What it proves | What it does not |
|---|---|---|---|
| Typecheck, lint | `npm run typecheck`, `npm run lint`, `npm --prefix worker run typecheck` | Types and style | Behaviour |
| Unit + real WebRTC in Node (werift) | `npm test` | Protocol validation, link parsing, fingerprint pinning, the whole pairing state machine (one scan, consent before answer, reject, expiry, replay, tamper, reconnect replay, relay credentials) and the transfer engine over real ICE/DTLS/SCTP. Signaling is an in-memory **test double** that enforces the Worker's rules | Real browsers; the real Worker |
| Worker integration | `npm --prefix worker test` | The real Worker and Durable Objects in `workerd`: auth, replay, direction rules, validation, expiry, rate/daily limits, TURN issuance against a stand-in for Cloudflare's API | Cloudflare's production edge; real Cloudflare TURN |
| Browser e2e | `npm run test:e2e` | Two real Chromium browsers + the real Worker + a real TURN server (node-turn): one QR, one scan, review, Accept/Reject, byte-identical transfers (6 MB, 48 MiB), cancel, disconnects, signaling drop and recovery, replay, deep link, bad QR codes, camera denied, relay fallback, accessibility, offline shell | Real phones, real cameras, real separate networks, NAT/CGNAT |

The fake camera in e2e shows the exact QR drawn on the sender's screen to the app's real scanner. Android Chrome's real camera, focus, and permission UX are untested.

Local e2e needs Chromium: `npx playwright install chromium`. In restricted environments set `FD_CHROMIUM` to a Chromium binary and `FD_CHROMIUM_ARGS` for extra flags.

## Physical-device checklist

Windows 11 Chrome = sender; Android Chrome = receiver. Record each result honestly in [docs/TEST-REPORT.md](docs/TEST-REPORT.md).

1. Same Wi-Fi: sender creates QR; phone scans **once**; review shows correct names/sizes; Accept; file arrives; open it and compare SHA-256 (`Get-FileHash file.ext -Algorithm SHA256` on the PC; compare with the sent file).
2. Reject on the phone: sender shows "declined"; nothing saved.
3. **Separate networks A:** PC on home broadband/Wi-Fi, phone on mobile data, no hotspot.
4. **Separate networks B:** PC on Wi-Fi, phone on a different Wi-Fi.
5. Restrictive mobile network if available.
6. With TURN enabled (after deployment): repeat 3 and note whether the status says "through a relay server".
7. Large file (several hundred MB) PC → phone: note whether the phone browser holds it in memory (it will refuse files above its memory cap).
8. Cancel from each side mid-transfer; close the phone tab mid-transfer.
9. Scan the QR with the phone's normal camera app: it should open FlashDrop at the review screen.


## Test status

The current, dated results (what ran, what failed, what was not run) are in [docs/TEST-REPORT.md](docs/TEST-REPORT.md). This file does not repeat numbers, so they cannot go stale.

### Running the browser tests

- `npm run test:e2e` builds the app in e2e mode and starts a real Worker (workerd), a test TURN server and the preview server. Specs: `app`, `offline`, `transfer`, `modes`, `recovery` and `share` (written, not yet run), `rendering` (production CSS, CSP, six layouts, install), `dev-rendering` (Vite dev server on port 5174, started with `--bypass-lock` so it does not clash with your own dev server) and `features`.
- Each test has a 120 s budget; the slow ones (receiver disappears, queue) set 150 s.
- A running `vite` or `vite preview` on the same port makes Vite 8 refuse to start a second one. Stop old servers first.
- Where Playwright's browser download is blocked, install a Chromium binary another way (for example the npm package `@sparticuz/chromium`), then set `FD_CHROMIUM` to the unpacked binary and `FD_CHROMIUM_ARGS="--no-sandbox --disable-gpu"`. That binary is a headless build, not stock Chrome.
- The dev-server CSS regression is also covered without a browser by `tests/unit/csp.test.ts` (production and dev policy, no `unsafe-inline`/`unsafe-eval`).

### Everything in one go on Windows

`.\scripts\verify-windows.ps1` (add `-E2E` for browser tests) runs install, typechecks, lint, unit and Worker tests, build and audits, and writes `verify-output\report.txt` with every exit code and test count. It reports BLOCKED or FAIL honestly and was **not executed by its author** (no Windows available). `tools/` holds offline stand-ins used when the registry was unreachable; see `tools/README.md`.

### Not covered by any automated test

Windows 11 and Windows PowerShell 5.1; Firefox and WebKit; Android and iOS browsers; real cameras; real separate networks, NATs or carrier networks; the deployed Worker; three to eight real receivers; real OS clipboard, share sheet, notifications and wake lock (those browser APIs are stubbed in unit tests).
