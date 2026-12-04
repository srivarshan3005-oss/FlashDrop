# Progress and handoff

Always `git fetch`, read `git log`, and read this file before continuing. Update it with every meaningful commit.

## Done and verified (see TESTING.md for what each test layer means)
- Core engine, signaling codes, sinks, stores: unit tests + mocked integration + real WebRTC in Node (werift).
- Full UI (home, send, receive, pair, scan, transfer, history + details, settings, privacy, help, about), themes, mobile layout.
- Real two-browser (Chromium) transfers through the UI, paired only by scanning QR codes (simulated camera): byte-identical multi-file, decline, pause→cancel, peer-close failure.
- QR-only pairing: no text-code entry, paste, or copy path remains in the UI or app code. The six-digit verification code is only compared by eye.
- Fixed e2e failures: the QR box was visible but blank while ICE gathering ran (up to 6 s), so tests read an empty canvas; the box is now hidden until the QR is drawn. The fake camera is installed with `page.evaluate` (hash navigation never ran the earlier init script).
- Fixed QR-wait race in `tests/e2e/app.spec.ts`: the QR is hidden until ICE gathering finishes (up to 6 s with default STUN) but the assertion used Playwright's default 5 s timeout, so it fails whenever gathering takes longer than 5 s (reproduced deterministically with a simulated 5.5 s gather: fails before, passes after; the original CI log was not available, and gathering is instant in the offline authoring sandbox, so the failure does not appear there without the simulation). The wait now derives from the exported `ICE_GATHER_TIMEOUT_MS`, the test decodes the QR with jsQR, and a regression test covers slow gathering. QR scanning remains the only pairing method.
- Open decision: public STUN is on by default and the v3 settings migration turns it on for existing installs even if they had saved it off. Consider preserving a saved "off".
- axe (WCAG 2.1 AA) on 9 screens in light and dark: zero violations.
- PWA shell offline verified in Chromium.

## Written but NOT verified in the authoring environment
- GitHub Actions: the CI run on commit 866297a failed only at the Playwright step (typecheck, lint, audit, unit tests and build passed), so the deploy job was skipped. The cause was in the e2e harness and the QR box (see below); re-check the first CI run after the fix is pushed. Enable Pages source "GitHub Actions".
- Lighthouse CI thresholds (`lighthouserc.json`) never run.
- PowerShell scripts never run on Windows.
- CodeQL / Dependabot configured, never run.
- No real phone/tablet, Safari, Firefox, cross-network (STUN/NAT) or large-file (>100 MB) tests.
- File System Access sinks (disk streaming) tested only against a fake API, not a real browser dialog.

## Known limitations / ideas
- No resume after disconnect; no TURN (impossible on Pages).
- Folder receive in non-Chromium browsers is flattened.
- Possible next work: real-device test matrix, transfer-history "send again" shortcuts, i18n, bigger-file soak test, screenshots for README (only from the real app).
