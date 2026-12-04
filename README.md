# FlashDrop

Privacy-first peer-to-peer file transfer in the browser. No account, no upload, no server that sees your files.

**Live app:** https://srivarshan3005-oss.github.io/FlashDrop/ (served by GitHub Pages once the workflow has run; see [DEPLOYMENT.md](DEPLOYMENT.md))

FlashDrop is a Progressive Web App (not a native app). Two devices connect with WebRTC after scanning each other’s QR codes, then files stream directly between them.

## What works

- Send files, multiple files, and folders (where the browser allows choosing/dropping folders; tested in Chromium only)
- Receiver must approve every transfer; decline and cancel at any time; pause and resume
- Chunked streaming with backpressure, per-file SHA-256 verification, measured progress and speed
- QR-only pairing (generate and scan), with a verification code both people compare
- Light/dark themes, keyboard accessible, installable, app shell works offline
- Local-only history (names, sizes, times; never contents) with retention control

## What it cannot do (by design or by platform)

- **No automatic discovery and no typed codes.** GitHub Pages is static hosting: it cannot run a signaling server or TURN relay, so devices pair only by scanning each other’s QR codes. The six-digit verification code shown after connecting is compared by eye and is never typed in.
- **Not every network pair can connect.** Without a TURN relay, strict NATs/firewalls (common on mobile data and corporate Wi-Fi) will block direct connections. Same Wi-Fi or a hotspot is the reliable path. Public STUN is enabled by default to improve cross-network connectivity; users can disable it in Settings. A TURN relay is not included, so restrictive networks may still fail.
- **No resume after a dropped connection.** Retry means pairing again.
- **Large files:** Chrome/Edge on computers stream to disk. Other browsers hold the file in memory (capped, see About page).
- FlashDrop is not independently audited. See [SECURITY.md](SECURITY.md).

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173/FlashDrop/
npm run check      # typecheck + lint + unit tests
npm run build && npm run test:e2e
```

Windows 11: see [INSTALLATION.md](INSTALLATION.md). Docs index: [ARCHITECTURE](ARCHITECTURE.md), [SECURITY](SECURITY.md), [PRIVACY](PRIVACY.md), [WEBRTC](WEBRTC.md), [PAIRING](PAIRING.md), [PWA](PWA.md), [TESTING](TESTING.md), [DEPLOYMENT](DEPLOYMENT.md), [TROUBLESHOOTING](TROUBLESHOOTING.md), [CONTRIBUTING](CONTRIBUTING.md), [DEVELOPMENT](DEVELOPMENT.md), [docs/PROGRESS.md](docs/PROGRESS.md).

MIT licensed.
