# Roadmap (long-term; nothing here is a claim of implementation)

The long-term vision is a very large catalogue of *meaningful* features (target: 1,000+ categories). That is a direction, not a count to reach with filler: no placeholder controls are added, and an entry may be marked "Implemented" only with test evidence. Order of work: (1) verify the transfer foundation on real devices, (2) fix what that finds, (3) add features one at a time.

Status words: **Implemented** (in source), **Unit-tested**, **Browser-tested** (Playwright, ran and passed), **Hardware-tested**, **Written, not run** (test exists, was never executed), **Planned**. Offline = works with no server. See [docs/IMPLEMENTATION-STATUS.md](docs/IMPLEMENTATION-STATUS.md) for what is true today.

| Area | Feature | Purpose | Depends on | Offline | Privacy impact | Status | Test evidence |
|---|---|---|---|---|---|---|---|
| Core transfer | Chunked, backpressured, SHA-256-verified transfer | Reliable file delivery | WebRTC data channel | Yes (Local) | Data goes device to device | Implemented | Unit-tested (mocked channel); browser tests existed for an earlier revision; no hardware |
| Core transfer | Resume an interrupted *send* | Continue without re-reading | Resume protocol, sender state | Yes | Local progress only | Planned | None |
| Core transfer | Folder sync (manual, one-way) | Repeat transfers of changed files only | Hashing, resume | Yes | Local | Planned | None |
| Pairing and networking | Local, Global Direct, Online, multi-receiver lobby | Pair in each network situation | Optional signaling Worker (not Local) | Local only | Signaling sees codes/SDP, never files | Implemented | Unit-tested; browser-tested (earlier revision); Worker suite needs workerd (not run here) |
| Pairing and networking | Six-digit pairing codes | Join a lobby without a camera | Optional Worker | No (needs Worker) | Service delivers the key pin (see PAIRING-CODES.md) | Implemented | Code book 13/13 real; E2E written, not run |
| Pairing and networking | Relay byte accounting | Show relay use to avoid surprise cost | Relay stats | n/a | Local counters | Planned | None |
| Recovery and storage | Resumable receiving (OPFS) | Continue after restart | OPFS writes | Yes | Unencrypted partial data in browser storage, retained 24 h | Implemented | Unit-tested (fake OPFS); E2E written, not run |
| Recovery and storage | Encrypted at-rest partial data | Protect partials on shared computers | Key management | Yes | Positive | Planned | None |
| Security and privacy | Application-layer end-to-end encryption | Protection if signaling/relay is untrusted | Key exchange via pairing | Yes | Needs review | Planned | None |
| Security and privacy | Strict protocol and record validation, hostile-peer limits | Resist malformed/hostile input | none | Yes | Positive | Implemented | Unit-tested, fuzzed, 22 mutants killed (stand-in harness) |
| User experience | Six layouts, theme editor, history, tools | Usability | none | Yes | Local storage | Implemented | Browser-tested (earlier revision) |
| User experience | Translations | Other languages | String extraction | Yes | none | Planned | None |
| PWA and platform | Installable offline PWA | Use without network after first load | Service worker | Yes | none | Implemented | Browser-tested (earlier revision) |
| Native Android companion | Offline-bundled app, save to Downloads (share-sheet and background transfer are NOT in it) | Features a web page cannot do | Kotlin WebView shell | Yes | Camera only, no storage permission | **Unbuilt source** (`native/android`) | None: never built |
| Native Windows companion | Start-menu app in WebView2 (background receive and remote control are NOT in it) | Same | Tauri shell | Yes | No native commands exposed | **Unbuilt source** (`native/windows`) | None: never built |
| Advanced collaboration | View-only screen sharing | Show a screen on the same network | getDisplayMedia | Yes (Local) | Viewer sees the chosen surface | Implemented | Unit-tested (fake capture); E2E written, not run |
| Advanced collaboration | Remote control of the OS | Control a shared machine | Native companion only; impossible in a web page | n/a | High risk | **Not implemented** | None |
| Accessibility | Keyboard, focus, axe checks | Usable by everyone | none | Yes | none | Implemented in part | axe checks in earlier browser tests; no screen-reader testing |
| Administration and diagnostics | Diagnostics page, loopback benchmark | Explain connection paths and local engine speed | none | Yes | Local | Implemented | Unit-tested; loopback numbers are not network speed |
