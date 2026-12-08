# Implementation status

Implementation is complete; every item below exists in the code and is reachable from the app. Open items are verification gaps, listed in [TEST-REPORT.md](TEST-REPORT.md) and [PROGRESS.md](PROGRESS.md), not unfinished work.

| Area | Where | Notes |
|---|---|---|
| Three modes: Online, Global Direct (never relays), Local (two codes, no service) | `src/core/rtc.ts`, `pairing.ts`, `local.ts`, `signal-link.ts` | [NETWORKING.md](../NETWORKING.md), [GLOBAL-DIRECT-MODE.md](../GLOBAL-DIRECT-MODE.md) |
| Several receivers: lobby, per-receiver approval, independent transfers | `worker/src/index.ts` (`LobbyRoom`), `src/core/lobby.ts`, `src/app/hub.ts` | |
| Transfer engine: chunking, backpressure, adaptive tuner, read-ahead, bandwidth limit, SHA-256, disk streaming where supported | `src/core/transfer.ts`, `tuner.ts`, `sink.ts` | [TRANSFER-PERFORMANCE.md](../TRANSFER-PERFORMANCE.md) |
| UI: six layouts, theme editor, fonts, floating windows, command palette | `src/ui/*` | |
| PWA: offline shell, user-initiated install | `src/app/install.ts`, service worker plugin in `vite.config.ts` | [PWA.md](../PWA.md) |
| 31 added features | see [FEATURES.md](../FEATURES.md) | classification, evidence and limits per feature |
| Windows scripts | `scripts/*.ps1` | repaired; run only under PowerShell 7 on Linux, not on Windows |
