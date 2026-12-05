# Test report

Code under test: commit `68a6c7c` on branch `feature/one-scan-signaling` (a docs-only commit follows it). Environment: Linux sandbox, Node 22, Chromium from an npm package (`@sparticuz/chromium`) because the standard Playwright browser download was blocked there. Results below were produced by actually running the commands.

## Baseline before any change (previous `main`, commit 36a8378)

| Check | Result |
|---|---|
| `npm ci` | passed, 0 vulnerabilities |
| `npm run typecheck` | passed |
| `npm run lint` | passed |
| `npm test` | passed (68 unit tests) |
| `npm run build` | passed |
| `npx playwright install chromium` | **failed in the sandbox** (download blocked); worked around with `FD_CHROMIUM` |
| `npm run test:e2e` | 17 of 17 passed (old two-scan flow) |

## After the change

| Check | Result |
|---|---|
| `npm run typecheck`, `npm --prefix worker run typecheck` | passed |
| `npm run lint` | passed |
| `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities (production dependencies) |
| `npm test` (Vitest, incl. real WebRTC via werift) | **92 of 92 passed** |
| `npm --prefix worker test` (real `workerd`) | **21 of 21 passed** |
| `npm run build` | passed; CSP verified for e2e, production and unconfigured builds |
| `npm run test:e2e` (Playwright, real Chromium × 2, real Worker, local TURN) | **30 of 30 passed** (run in three chunks because of the sandbox's 5-minute command limit) |

## Requested test list → evidence

| # | Requirement | Evidence | Layer |
|---|---|---|---|
| 1 | Sender creates exactly one QR | e2e "ONE scan", app.spec pairing test | real browser |
| 2 | Receiver scans exactly once | e2e asserts the camera started once | real browser (simulated camera) |
| 3 | Receiver shows correct details | e2e "ONE scan" (names, count, total, expiry) | real browser |
| 4 / 5 | Accept works / Reject works | e2e "ONE scan", "Reject" | real browser |
| 6 / 7 | Answer returned and applied automatically | e2e, unit pairing (accept→answer order) | real browser, werift |
| 8 | ICE candidates exchanged | unit pairing; real-browser debugging showed trickle frames | werift, browser |
| 9 | Data channel opens | all transfer tests | real browser |
| 10 / 11 | Single and multiple files | e2e "ONE scan" (2 files) | real browser |
| 12 | Large file | e2e 48 MiB byte-identical | real browser (memory sink) |
| 13 | Backpressure | transfer unit tests (existing), 48 MiB e2e | mock + browser |
| 14 | SHA-256 matches | e2e compares SHA-256 of downloaded vs sent bytes | real browser |
| 15 | Cancellation | e2e pause→cancel (both sides); sender cancel before accept | real browser |
| 16 | Expired sessions fail safely | Worker test (alarm closes sockets, session deleted); unit test (expiry on both sides) | workerd, werift. **Not** an e2e test (cannot wait 5 minutes) |
| 17 | Malformed QR rejected | e2e: 5 bad payloads; unit link/protocol tests | real browser |
| 18 | Signaling disconnection handled | e2e socket drop + recovery; unreachable service; daily/rate-limit messages; unit replay test | real browser |
| 19 | TURN fallback | e2e forced-relay transfer through a local TURN server; browser stats confirm the selected route is `relay`; Worker tests for credential issuance, caps, secret handling | **local TURN (node-turn) and a stand-in for Cloudflare's API, not Cloudflare's service** |
| 20 | Retry and cleanup | unit/e2e: session deleted after end; QR dead after reject; Try again after failure | mixed |
| 21 | Mobile camera behaviour | e2e with a 390×800 mobile-emulated receiver and a simulated camera; camera-denied message; camera-app deep link | **emulation only, no real phone camera** |
| 22 | Sender never needs a second scan | e2e: no scan link on the sender, sender camera never started, one QR element | real browser |

## Defects found by testing and fixed during this work

1. **Candidate validation rejected every Chrome ICE candidate** (hyphenated attributes such as `network-id`). Found only by real-browser e2e; fixed and covered by a table of real-world candidate shapes.
2. **ICE candidates could be relayed before the SDP** (werift emits them during `setLocalDescription`). Now gated; the order is asserted.
3. **The page CSP (`connect-src 'self'`) would have blocked all signaling in production.** The configured signaling origin is now injected at build time and checked in CI.
4. Test harness issues (hidden-node assertions, reload dropping the fake camera, werift reusing one certificate per process) were corrected in the tests, not in the app.

## NOT performed

- **No physical-device test.** Windows Chrome ↔ Android Chrome was not tested at all.
- **No real separate-network test** (broadband + mobile data, Wi-Fi + other Wi-Fi, restrictive mobile network). Real NAT/CGNAT behaviour is unknown.
- **No test against Cloudflare's real TURN service**, and no test of the deployed Worker on Cloudflare's network.
- **No GitHub Actions run, no Pages deployment** of this branch (no repository credentials in this environment). Nothing was pushed.
- Safari, Firefox and iOS were not tested.
- ICE restart after a real network change was not exercised (implemented; the Peer code path is not covered by an automated network-change test).
- The e2e sandbox lacked the standard Playwright browser download; CI uses the standard install.

Physical-device results table (to be filled by the repository owner, see [TESTING.md](../TESTING.md#physical-device-checklist)):

| Test | Result | Date | Notes |
|---|---|---|---|
| Same Wi-Fi, one scan, file + SHA-256 | NOT YET PERFORMED | | |
| Windows broadband + Android mobile data | NOT YET PERFORMED | | |
| Windows Wi-Fi + Android other Wi-Fi | NOT YET PERFORMED | | |
| Restrictive mobile network | NOT YET PERFORMED | | |
| With TURN enabled | NOT YET PERFORMED | | |
