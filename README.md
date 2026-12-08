# FlashDrop

Privacy-first peer-to-peer file transfer in the browser. No account, no upload, no file storage.

**Live app:** https://srivarshan3005-oss.github.io/FlashDrop/

## How it works for the user

1. **Sender** (e.g. a Windows laptop): choose files → *Create QR code*. One QR code appears.
2. **Receiver** (e.g. an Android phone): *Receive* → scan that QR code **once** → see who is sending, the file names, sizes and total → **Accept** or **Reject**.
3. Everything else is automatic: the devices finish connecting through a small signaling service, then the files go **directly** from device to device (or through an encrypted relay if the operator enabled one and no direct route exists). Each file is verified with SHA-256.

No second scan, no codes to type, and the sender never opens a camera. The two devices do **not** need the same Wi-Fi.

## Architecture in one paragraph

Static PWA on GitHub Pages + a tiny Cloudflare Worker (Durable Objects, free plan) that relays connection metadata only + WebRTC data channel for the files. See [ARCHITECTURE.md](ARCHITECTURE.md), [PAIRING.md](PAIRING.md), [worker/README.md](worker/README.md).

## Honest status and limits

- **Signaling needs the Worker deployed** and `VITE_SIGNALING_URL` set ([DEPLOYMENT.md](DEPLOYMENT.md)). Without it the app says so; it does not pretend.
- **Cross-network connectivity is not guaranteed.** Direct connections can fail on mobile data (CGNAT), symmetric NAT and strict networks. A TURN relay can fix many of these; it is optional, off by default, and not unlimited (Cloudflare's documented free allowance is 1,000 GB/month, then $0.05/GB). See [docs/NETWORK-COMPATIBILITY.md](docs/NETWORK-COMPATIBILITY.md).
- **Not yet tested on real phones or real separate networks.** Automated tests use two real browsers on loopback plus a local TURN server. See [docs/TEST-REPORT.md](docs/TEST-REPORT.md) for exactly what was and was not run.
- The free Cloudflare plan has daily limits and can change; the Worker has its own daily cap to stay inside it.
- No resume after a dropped connection. Large files: Chrome/Edge on computers stream to disk; other browsers hold the file in memory (capped). Not independently audited ([SECURITY.md](SECURITY.md)).

## Quick start (development)

```powershell
.\scripts\check-environment.ps1
.\scripts\setup.ps1          # installs the app and the Worker
.\scripts\run.ps1            # http://localhost:5173/FlashDrop/  (Local mode needs nothing else)
# Online / Global Direct / several receivers need a signaling Worker, locally:
#   terminal 1: npm --prefix worker run dev      (http://127.0.0.1:8787)
#   terminal 2: $env:VITE_SIGNALING_URL = 'http://127.0.0.1:8787'; .\scripts\run.ps1
```
Without PowerShell: `npm ci`, `npm ci --prefix worker`, `npm run dev`. Details: [INSTALLATION.md](INSTALLATION.md).

Checks: `.\scripts\test.ps1 -Worker -E2E`, or `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:worker`, `npx playwright install chromium`, `npm run test:e2e`.

Docs: [ARCHITECTURE](ARCHITECTURE.md) · [PAIRING](PAIRING.md) · [WEBRTC](WEBRTC.md) · [SECURITY](SECURITY.md) · [PRIVACY](PRIVACY.md) · [DEPLOYMENT](DEPLOYMENT.md) · [TESTING](TESTING.md) · [TROUBLESHOOTING](TROUBLESHOOTING.md) · [Network report](docs/NETWORK-COMPATIBILITY.md) · [Test report](docs/TEST-REPORT.md) · [INSTALLATION](INSTALLATION.md) · [CONTRIBUTING](CONTRIBUTING.md) · [DEVELOPMENT](DEVELOPMENT.md) · [PWA](PWA.md)

MIT licensed.


## Version 0.3 additions (see [FEATURES.md](FEATURES.md))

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
