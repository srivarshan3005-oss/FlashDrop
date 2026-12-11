# Current archive verification addendum — 2026-12-11

This addendum records checks performed against the uploaded `FlashDrop-REVIEWED-UPDATED.zip` after the UI was changed to disable six-digit-only pairing. It supersedes no historical test results; those belong to earlier source snapshots.

| Command / check | Result | Classification |
|---|---|---|
| ZIP CRC check (`ZipFile.testzip`) | Passed; 545 entries, 209 files | Archive integrity check |
| SHA-256 of input archive | `d7e9584aeed538a5e567745124871726483f8c57272c020e738af3762b888dd6` | Cryptographic file hash |
| `node --experimental-strip-types --test worker/test/codes.test.mjs` | 13 passed, 0 failed | Real Node `node:test`; tests code-book logic only |
| `npm ci --no-audit --no-fund` | Timed out after 120 seconds; dependencies incomplete | Blocked install |
| `node tools/offline-harness/run.mjs tests/unit/*.test.ts` | Blocked: configured `/opt/npm-tools/node_modules/esbuild` is absent | Harness could not start; no test result |
| `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npm run test:e2e`, `npm run test:worker` | Not run successfully; required dependencies unavailable | Blocked / not verified |
| Android, Tauri, iOS builds | Not run; Android SDK/Gradle wrapper and Rust/Xcode toolchains unavailable | Not verified |

Source changes in this addendum's release: six-digit sender code generation was removed from the UI; six-digit receiver entry was removed; `joinWithPairingCode` now rejects all attempts; Playwright specs were changed to assert the disabled state. Those Playwright assertions are written but **not executed** because the Playwright package/browser runner was unavailable.

No claim is made that the full project is complete, production-ready, or verified on Windows, Android, iOS, Linux, macOS, physical devices, or real networks.

---

# Test report

## Latest revision: what was actually run (offline, no network)

**Environment:** Linux sandbox, Node v22.23.5, 1 CPU, TypeScript 6.0.3, esbuild 0.28.2, Chromium headless shell present but no Playwright test runner. The npm registry was unreachable, so dependencies could **not** be installed. **No result below is from real Vitest, Vite, ESLint, Playwright, workerd, Windows or a physical device.**

| Check | Command | Result |
|---|---|---|
| Clean install | `npm ci` | **BLOCKED** (no registry) |
| Full app typecheck | `npm run typecheck` | **BLOCKED** (needs vite/vitest/qrcode packages). Substitute below. |
| Source-only strict typecheck | `tsc -p` over `src` (TypeScript 6.0.3, ambient stubs for `@noble/hashes`, `qrcode`, `jsqr`, `*.css`, `import.meta.env`) | **0 errors, 43 files**, same before and after the fixes. Tests and Worker not covered. |
| Worker typecheck / tests | `npm --prefix worker run typecheck` / `test` | **BLOCKED** (needs wrangler, workerd) |
| ESLint | `npm run lint` | **BLOCKED** |
| Unit tests (real Vitest) | `npm run test` | **BLOCKED** |
| Unit tests (offline stand-in, **not Vitest**) | `node tools/offline-harness/run.mjs tests/unit/*.test.ts` | 28 files: 21 fully passing, 2 with harness-limit failures, 5 could not load. **254 passed, 6 failed, 0 skipped** (29 files; the 6 failures are the same stand-in limits). |
| Production build | `npm run build` | **BLOCKED** (vite) |
| Dependency audit | `npm audit` | **BLOCKED** (network) |
| Playwright E2E | `npm run test:e2e` | **BLOCKED**; new `share.spec.ts` and `recovery.spec.ts` are written and type-checked against stubbed Playwright types only |
| Mutation tests | `node tools/mutation/run.mjs` | **32 mutants, 32 killed, 0 survived, 0 invalid** (22 transfer/recovery/share, 8 code book, 2 client code handling) |
| Worker code book (real Node, not a stand-in) | `cd worker && npm run test:codes` | **13 tests, 13 passed, 0 failed, 0 skipped** |
| Worker integration (workerd) incl. 5 new code tests | `npm run test:worker` | **BLOCKED** (needs wrangler/workerd) |
| Bounded memory (mocked channel, Node) | `tests/unit/bounded-memory.test.ts` | 96 MiB file, extra memory 7 to 26 MiB over 3 runs, send buffer 1088 KiB (high-water 1 MiB plus one chunk); passes |
| PowerShell scripts | none | **Not run** (no PowerShell here, no Windows). `verify-windows.ps1` was only read and brace-balance checked. |

**The 6 stand-in failures are limits of the stand-in, not product failures:** `extras.test.ts` needs a DOM (`document is not defined`); `gathered-sdp.test.ts` (5 tests) needs Vitest fake timers. **Not loadable:** `csp` (needs `vite`), `features` and `ui.smoke` (need `qrcode` and a DOM), `modes.real` and `pairing.real` (need `werift`). Those 13 files' worth of tests must be run with real Vitest. Counts include `it.each` expansion as the stand-in sees it and may differ slightly from Vitest's.

**Baseline before any source change** (final harness run on the unmodified snapshot): 26 files, 229 passed, 6 failed, 5 could not load, the same stand-in limits as above. After the changes: 29 files, 254 passed (+12 `hardening`, +1 `bounded-memory`, +12 `pairing-code`), the same 6 stand-in failures, no existing test changed status.

**Mocked-channel throughput** (about 50 MiB/s on this 1-CPU VM) is bound by the mock's timers and is **not** a transport benchmark. No speed improvement is claimed. No buffer sizes, chunk sizes or concurrency were changed, because no measurement showed a bottleneck.

## Everything below is from an earlier revision

> **Stale for the current source.** These results were produced on an **earlier revision** (20 unit files, 193 tests, 53 Playwright tests), before the recovery and screen-sharing work. They have not been re-run on the current source and must not be quoted for it. See [IMPLEMENTATION-STATUS.md](IMPLEMENTATION-STATUS.md) for the authoritative status.

Final release verification. Every result in the Results table was produced by re-running the check on this source in one Linux sandbox (Node 22.23.5, npm 10.9.9, a single CPU core); earlier reports were not accepted as proof. Statements that come from earlier work and were not re-run are marked as such. Nothing here was run on Windows or on a physical device.

## Environment

| Item | Value |
|---|---|
| OS | Linux sandbox (not Windows) |
| Node / npm | 22.23.5 / 10.9.9 (the project requires Node 22.12 or newer) |
| Browser for e2e | Chromium 158 headless build from the npm package `@sparticuz/chromium` (Playwright's own download was blocked). It is not stock Chrome. The final 53-test pass used the launch flags `--no-sandbox --no-zygote --disable-setuid-sandbox --disable-gpu --disable-software-rasterizer` (CPU rasterisation; the sandbox has no GPU). |
| Worker runtime | real `workerd` through Wrangler, Durable Objects |
| Network | loopback only; a local TURN server (`node-turn`) |
| PowerShell | not available in the final verification sandbox; see the Windows scripts row |

## Results

| Check | Result |
|---|---|
| `npm run typecheck` (app) and `npm --prefix worker run typecheck` | PASS |
| `npm run lint` | PASS |
| `npm test` (Vitest, 20 files; real WebRTC via werift, happy-dom UI tests) | PASS, 193 of 193 |
| `npm run test:worker` (real workerd, Durable Objects) | PASS, 28 of 28, in each of 3 consecutive runs (none failed, including the oversized-request test) |
| `npm run build` | PASS (CSS 27.86 kB and JS 323.49 kB, no source maps) |
| `npm audit` (all dependencies), `npm audit --omit=dev`, `npm --prefix worker audit` | PASS, 0 vulnerabilities each |
| Playwright e2e, all 53 tests on the final source | PASS, 53 of 53 (shards of 7, 7, 7, 7, 7, 6, 6, 6; no flaky or skipped tests). Run as 8 sequential shards (`--fully-parallel --shard=N/8`, each test exactly once) on fresh servers, because the sandbox limits a single command to 5 minutes; **not** as one uninterrupted run. The final pass ran after the last source and test edit. The six-layouts test (`modes.spec.ts`) also passed as one complete uninterrupted test (about 52 s) with its limit raised to 600 s; its assertions are unchanged (defect 12). |
| CSP checks | PASS: `tests/unit/csp.test.ts` (production policy without `unsafe-inline`/`unsafe-eval`/nonce, real `.css` file; dev policy with a random nonce only; source scan for inline-style patterns) and e2e violation listeners on every screen in all six layouts |
| Windows scripts under PowerShell 7.7 on Linux, path containing spaces | NOT RE-RUN in this verification. An earlier session reported these scripts passing under PowerShell 7.7 on Linux (path with spaces, broken `npm`, port in use, stale `$LASTEXITCODE`); that is not re-confirmed here |
| Windows 11 and Windows PowerShell 5.1 | NOT TESTED |
| Fresh extraction of the final ZIP | Done after the archive was built: ZIP integrity, required files, lockfiles, file-for-file comparison with the tested source, clean `npm ci`, and the final checks on the extracted copy. The numbers, file count, size and SHA-256 are in the release message, because an archive cannot contain its own checksum. |

Playwright specs: `app` 9, `transfer` 21, `modes` 8, `rendering` 11, `features` 2, `dev-rendering` 1, `offline` 1.

### What the browser tests prove (Chromium, separate contexts, loopback)

One-scan pairing; byte-identical transfers (including 48 MiB); cancel, pause and disconnect handling; Online relay fallback with a local TURN server; Global Direct with a verified direct path and no TURN request when direct paths are blocked, including with the forced-relay switch; Local mode with two codes; one lobby QR with two receivers approved individually; the throughput dashboard; paste-to-send; the transfer queue; one-click retry; offline shell; every screen in all six layouts at 1280 px and 390 px with no horizontal overflow, no CSP violation and a styled page; runtime theme changes; accessibility (axe, WCAG 2 A/AA, light and dark); install behaviour with a simulated `beforeinstallprompt`; manifest and icons; the Vite dev server rendering styled with a clean console.

## Defects found by verification and fixed in this release

1. **Unstyled page in `npm run dev`.** Reproduced in Chromium 158 with the reported error. Vite injects CSS as `<style>` elements, which `style-src 'self'` blocks. Fixed with a random per-start nonce in the dev server only; production is unchanged.
2. **PowerShell environment check returned a false failure.** Cause: piping `node --version` into `Select-Object -First 1` stops the command early and leaves `$LASTEXITCODE` at -1. Scripts rewritten with explicit exit codes; a second bug in the rewrite (the helper returned command output as well as the exit code, so `setup.ps1` always failed) was found by running it and fixed.
3. **PWA install flow** rebuilt as `src/app/install.ts` (user-initiated, installed state, iOS guidance, no button where unsupported).
4. **Dark-theme navigation contrast** failed intermittently in axe in an earlier session. The current-page link now changes instantly (`transition: none` on `aria-current` links). That did not remove the cause; see defect 11, where the real cause was found and proven.
5. **Worker request bodies** were fully buffered before the size check; now a bounded read (declared and streamed), with a test.
6. **The long-failing "receiver closes mid-transfer" browser test** was a test-budget defect: its 60 s limit was shorter than setup plus detection. The sender shows "The connection to the other device was lost." about 29 s after the receiver disappears. The test now allows 150 s, asserts the exact message and a detection time under 50 s, and checks that retry is offered.
7. **Dependency findings** (4, dev-only `node-turn` chain) cleared with overrides scoped to `node-turn` (`js-yaml` 5.5.1, `log4js` 6.9.1). `node-turn`'s library code loads neither; the 7 relay, TURN and Global Direct browser tests passed with the overrides, and the final suite passed.
8. Test-only issues found while writing new tests (QR read before it was drawn; a toast container removed by test cleanup; lint globals) were fixed in the tests.

9. **Intermittent failure of the oversized streamed-request Worker test.** Cause: when the Worker answers 413 and stops reading, the local dev proxy in front of it (miniflare's `entry.worker.js`) sometimes loses the race with a client that is still sending. Some `fetch()` streamed requests got HTTP 500 "Network connection lost" or a reset socket instead of the 413 (reproduced in an earlier session). The Worker's size limit was working. The Worker source was not changed. The test now sends valid-JSON claims over the 2000-byte limit with `node:http`, which writes the small body at once, and checks four things: a declared-length 413, a streamed 413, a streamed body that never ends (the Worker answers 413 without waiting for the end), and that none of those requests created a claim while a normal claim afterwards succeeds. The 413 body must be exactly `{"error":"too-large"}`. The Worker suite passed 28 of 28 in each of 3 consecutive runs in this verification. An earlier session reported 1,500 repeats of each of the first two shapes giving 413 every time, and that disabling the streamed-size check makes the test fail; those figures were not re-run here.
10. **Local mode: "No local network address was found" when the device was slow or busy.** Found when the e2e test "Local mode: two codes" timed out once (it passed when rerun alone, after other tests, and when its shard was rerun). Cause: `Peer.gatheredSdp()` waited a fixed 4 s and then used whatever candidates existed; some browsers never report ICE gathering as complete, and a loaded device can produce its first candidate later. Fix in `src/core/rtc.ts`: if no candidate exists after the normal wait and gathering has not completed, keep waiting up to 11 s more; there is no extra delay when a candidate exists or gathering completed. New `tests/unit/gathered-sdp.test.ts` (5 tests, passing in this verification). The Local-mode e2e test passed in both complete shard-2 runs on this source. The earlier session's CPU-hog reproduction figures were a small sample and were not re-run here.

11. **Dark-theme axe test raced the theme change (found in this verification).** With fast rendering, `accessibility (axe) – dark theme` failed every time (6 of 6) with `color-contrast` on 11 sidebar links on the home screen; under the slower software renderer it had passed, which hid the race. Evidence: right after `selectOption('dark')` the page was still in light colours with 0.15 s colour transitions running, and axe run 1.5 s later reported no violations. Cause: the app applies a settings change on the next animation frame (`notify()` in `src/app/session.ts`, at most 120 ms) and then fades colours over 150 ms, so for a few hundred milliseconds the page legitimately shows in-between colours. This is a test race, not an app defect, but it would have failed on a fast machine. Fix, in `tests/e2e/app.spec.ts` only: after choosing the theme, wait until `html[data-theme]` has the chosen value and all CSS transitions have finished. The axe assertion is unchanged. The light and dark tests then passed 12 of 12 repeats and in the final pass.
12. **Six-layouts test exceeded its 240 s limit (found in this verification).** It failed three times with "Test ended" at exactly 240 s, so it was diagnosed instead of assumed to be a timeout. Per-route timing showed one layout dominating: with the `aurora` layout each axe scan took 18 to 25 s versus about 1.5 s for other layouts. A direct measurement on the same page gave 3 frames per second with the animation running and 61 with it off. Cause: `aurora` runs an infinite `drift` animation on `background-position` over a full-viewport layer of three large radial gradients; that property cannot be GPU-composited, so every frame is a full repaint, and the sandbox has no GPU (software rendering on one core). With CPU rasterisation the page ran at 33 frames per second. This is an environment cost, not a hang or an assertion failure, and the animation is unchanged in the app. The assertions in the test are unchanged; only `test.setTimeout(240_000)` became `test.setTimeout(600_000)`, with a comment. The complete test then passed in about 52 s on clean servers and in the final pass.

## Not tested

- Windows 11 and Windows PowerShell 5.1 (the scripts were only run under PowerShell 7.7 on Linux). Nothing in this release was run on Windows.
- The browser suite was not run in one uninterrupted pass (8 sequential shards), and it ran on a single CPU core with a non-stock Chromium and CPU rasterisation. Two timing-sensitive test problems were found in this verification (defects 11 and 12) and one earlier (defect 10); other timing-sensitive tests may behave differently on other machines, including machines with a real GPU. Earlier shard runs in this session used different launch flags (software GL) and sometimes reused leftover servers; they are not counted. Only the final pass is.
- The Worker tests run against the local `workerd`/miniflare dev proxy. Behaviour of very large streamed request bodies through Cloudflare's production edge was not tested.
- Firefox, Safari/WebKit, Android and iOS browsers, real phone cameras.
- Physical devices, real NATs and carrier-grade NAT, two real separate networks, guest-Wi-Fi isolation, mobile data.
- Three to eight real receivers; the deployed Cloudflare Worker (it must be redeployed with this version for several receivers); Cloudflare's real TURN service; GitHub Pages and CI.
- A real browser install of the PWA; the real OS clipboard, share sheet, notifications, badge and wake lock (stubbed in unit tests); the in-app benchmark button.
- Local mode on a real LAN. 5 GB and 10 GB transfers. ICE restart on a real network change.
- The benchmark (`npm run bench`) was not rerun in this release; the figures in [TRANSFER-PERFORMANCE.md](../TRANSFER-PERFORMANCE.md) come from the earlier release. The 1,000 GB in 5 seconds target and 100,000 km connectivity are not achieved, measured or promised.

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

Physical-device results table (to be filled by the repository owner, see [TESTING.md](../TESTING.md#physical-device-checklist)):

| Test | Result | Date | Notes |
|---|---|---|---|
| Same Wi-Fi, one scan, file + SHA-256 | NOT YET PERFORMED | | |
| Windows broadband + Android mobile data | NOT YET PERFORMED | | |
| Windows Wi-Fi + Android other Wi-Fi | NOT YET PERFORMED | | |
| Restrictive mobile network | NOT YET PERFORMED | | |
| With TURN enabled | NOT YET PERFORMED | | |
