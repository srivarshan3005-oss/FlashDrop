# Progress and handoff

Always `git fetch`, read `git log`, and read this file before continuing. Update it with every meaningful commit.

## Done and verified (see TESTING.md for what each test layer means)
- Core engine, signaling codes, sinks, stores: unit tests + mocked integration + real WebRTC in Node (werift).
- Full UI (home, send, receive, pair, scan, transfer, history + details, settings, privacy, help, about), themes, mobile layout.
- Real two-browser (Chromium) transfers through the UI: byte-identical multi-file, decline, pause→cancel, peer-close failure.
- axe (WCAG 2.1 AA) on 9 screens in light and dark: zero violations.
- PWA shell offline verified in Chromium.

## Written but NOT verified in the authoring environment
- GitHub Actions workflows have never run (no GitHub access). First run may need fixes. Enable Pages source "GitHub Actions".
- Lighthouse CI thresholds (`lighthouserc.json`) never run.
- PowerShell scripts never run on Windows.
- CodeQL / Dependabot configured, never run.
- No real phone/tablet, Safari, Firefox, cross-network (STUN/NAT) or large-file (>100 MB) tests.
- File System Access sinks (disk streaming) tested only against a fake API, not a real browser dialog.

## Known limitations / ideas
- No resume after disconnect; no TURN (impossible on Pages).
- Folder receive in non-Chromium browsers is flattened.
- Possible next work: real-device test matrix, transfer-history "send again" shortcuts, i18n, bigger-file soak test, screenshots for README (only from the real app).
