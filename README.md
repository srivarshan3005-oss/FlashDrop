# FlashDrop

Privacy-first peer-to-peer file transfer in the browser. No account, no upload, no file storage.

**Public app URL (after a successful Pages deployment):** https://srivarshan3005-oss.github.io/FlashDrop/

> **Security note:** six-digit-only lobby pairing is currently disabled in the interface and fails closed in the client until an audited PAKE with connection binding is integrated. Use the QR link for authenticated application-layer encryption. The Worker code-book endpoints remain in source but are not exposed as a usable pairing flow.
>
> **Verify on Windows:** `.\scripts\verify-windows.ps1` (add `-E2E` for browser tests) runs every check and writes `verify-output\report.txt`. It has not been run by its author.
>
> **Authoritative status:** [docs/IMPLEMENTATION-STATUS.md](docs/IMPLEMENTATION-STATUS.md) says what is implemented, unit-tested, browser-tested, hardware-tested or unverified, and which features need no server, optional signaling or optional relay. If another document disagrees with it, that document is stale. This source snapshot has no Git history and was not pushed, merged or deployed.

## How it works for the user

**Online mode:** the sender creates one QR code; the receiver scans it once, reviews the transfer and accepts or rejects. A signaling Worker exchanges connection metadata; file bytes travel over the peer-to-peer WebRTC channel.

**Local mode:** the sender and receiver exchange short-lived offer/reply codes manually. It needs no hosted service and works only when the devices can reach each other on the same local network. Each completed file is verified with SHA-256.

The no-Worker GitHub Pages deployment supports the static app and Local mode; QR-based Online / Global Direct and multi-receiver lobbies need the optional Worker.

## Architecture in one paragraph

Static PWA on GitHub Pages + an optional Cloudflare Worker (Durable Objects) for QR-based Online / Global Direct signaling + WebRTC data channel for the files. Local mode exchanges connection codes directly and does not need the Worker. See [ARCHITECTURE.md](ARCHITECTURE.md), [PAIRING.md](PAIRING.md), [worker/README.md](worker/README.md).

## Honest status and limits

- **Signaling needs the Worker deployed** and `VITE_SIGNALING_URL` set ([DEPLOYMENT.md](DEPLOYMENT.md)). Without it the app says so; it does not pretend.
- **Cross-network connectivity is not guaranteed.** Direct connections can fail on mobile data (CGNAT), symmetric NAT and strict networks. A TURN relay can fix many of these; it is optional, off by default, and not unlimited (Cloudflare's documented free allowance is 1,000 GB/month, then $0.05/GB). See [docs/NETWORK-COMPATIBILITY.md](docs/NETWORK-COMPATIBILITY.md).
- **Not yet tested on real phones or real separate networks.** Automated tests use two real browsers on loopback plus a local TURN server. See [docs/TEST-REPORT.md](docs/TEST-REPORT.md) for exactly what was and was not run.
- The free Cloudflare plan has daily limits and can change; the Worker has its own daily cap to stay inside it.
- A dropped connection never survives: a new connection is always made. Interrupted *receives* can continue from stored data in browsers that use private storage (see [docs/RECOVERY.md](docs/RECOVERY.md)); desktop Chrome/Edge streaming straight to disk does not resume unless you choose "On everywhere". Resumable receiving is implemented and tested with a fake private-storage layer only; the browser test is written but has **not** been run, and it has **not** been tried on a real browser or device. Large files: Chrome/Edge on computers stream to disk; other browsers hold the file in memory (capped). Not independently audited ([SECURITY.md](SECURITY.md)).

## Quick start (Windows PowerShell 5.1)

```powershell
.\scripts\check-environment.ps1
.\scripts\setup.ps1
.\scripts\run.ps1            # http://localhost:5173/FlashDrop/
```

Local mode needs no hosted service. Worker dependencies are optional and can be installed with ` .\scripts\setup.ps1 -Worker ` when developing the signaling Worker. Online mode across different networks requires an optional signaling Worker; a public GitHub Pages deployment without that Worker still serves the static app and Local mode. See [PUBLISH.md](PUBLISH.md) for the free GitHub Pages publish process. Details: [INSTALLATION.md](INSTALLATION.md).

Checks: `.\scripts\test.ps1 -Worker -E2E`, or `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:worker`, `npx playwright install chromium`, `npm run test:e2e`.

Docs: [ARCHITECTURE](ARCHITECTURE.md) · [PAIRING](PAIRING.md) · [WEBRTC](WEBRTC.md) · [SECURITY](SECURITY.md) · [PRIVACY](PRIVACY.md) · [DEPLOYMENT](DEPLOYMENT.md) · [TESTING](TESTING.md) · [TROUBLESHOOTING](TROUBLESHOOTING.md) · [Network report](docs/NETWORK-COMPATIBILITY.md) · [Test report](docs/TEST-REPORT.md) · [INSTALLATION](INSTALLATION.md) · [CONTRIBUTING](CONTRIBUTING.md) · [DEVELOPMENT](DEVELOPMENT.md) · [PWA](PWA.md) · [Status](docs/IMPLEMENTATION-STATUS.md) · [Device test plan](docs/DEVICE-TEST-PLAN.md) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md)

MIT licensed.


## Additions after 0.2.0 (unreleased; `package.json` still says 0.2.0; see [FEATURES.md](FEATURES.md))

- **Three modes:** Online (as before), **Global Direct** (internet, strictly direct, no relay, no fallback), **Local** (same network, no internet, two codes).
- **Several receivers with one QR code**, each approved individually, each with its own progress. Needs the updated Worker (see [DEPLOYMENT.md](DEPLOYMENT.md)); until you deploy it, the app says so instead of failing silently.
- Adaptive speed tuning, read-ahead, bandwidth limit, live graph, latency, per-file SHA-256, text messages, queue, previews, paste-to-send, history export, command palette (Ctrl/Cmd+K).
- Redesigned UI: six layouts, theme editor, fonts, floating windows. See [FEATURES.md](FEATURES.md).
- Honest numbers: see [TRANSFER-PERFORMANCE.md](TRANSFER-PERFORMANCE.md). The 1,000 GB in 5 seconds target is **not** achieved and is not achievable on ordinary hardware or networks.
- Verified in real Chromium (Playwright) on one machine over loopback, and with real WebRTC in Node. **Not tested** on physical devices, real NATs, two separate networks, Safari or Firefox. Test on your own devices before relying on it. See [TESTING.md](TESTING.md).

## Release notes: final repair release

- **Fixed:** the unstyled page in `npm run dev` (Vite's injected styles were blocked by the strict CSP; the dev server now uses a per-start nonce, production is unchanged and has no `unsafe-inline`); the PowerShell environment check that returned a false failure; the PWA install flow (user-initiated, handles installed, iOS and unsupported browsers); a dark-theme navigation contrast flake; an unbounded request body read in the Worker.
- **Corrected:** the long-failing "receiver closes mid-transfer" browser test was a test-budget defect, not an app bug. The sender reports the loss about 30 seconds after the receiver disappears.
- **Added:** tests for retry, queue, preview, storage hint, wake lock, notifications, invite sharing, paste-to-send, the throughput dashboard, install behaviour, CSP and rendering of every screen in all six layouts. Dev dependencies now audit clean.
- **Still not verified:** Windows 11 and Windows PowerShell 5.1, Firefox, Safari, phones, real networks and NATs, the deployed Worker. See [docs/TEST-REPORT.md](docs/TEST-REPORT.md).

## Resumable receiving and screen sharing (in this source; not published, not hardware-tested)
- Interrupted receives can continue after a reload or restart: [docs/RECOVERY.md](docs/RECOVERY.md). Off by choice in Settings.
- View-only screen sharing between two devices on one network: [docs/SCREEN-SHARING.md](docs/SCREEN-SHARING.md). Screen sharing is view-only; browser-based remote control of the operating system is **not implemented** and is not possible from a web page.
- Review notes: [docs/SECURITY-AUDIT.md](docs/SECURITY-AUDIT.md). Compatibility: [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md). Both mark what was not tested on real devices.
