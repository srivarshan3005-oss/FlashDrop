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
npm ci
npm ci --prefix worker
# terminal 1: signaling Worker on http://127.0.0.1:8787
npm --prefix worker run dev
# terminal 2: app (point it at the local Worker)
"VITE_SIGNALING_URL=http://127.0.0.1:8787" | Out-File -Encoding ascii .env.local
npm run dev          # http://localhost:5173/FlashDrop/
```

Checks: `npm run typecheck`, `npm run lint`, `npm test`, `npm --prefix worker test`, `npx playwright install chromium`, `npm run test:e2e`.

Docs: [ARCHITECTURE](ARCHITECTURE.md) · [PAIRING](PAIRING.md) · [WEBRTC](WEBRTC.md) · [SECURITY](SECURITY.md) · [PRIVACY](PRIVACY.md) · [DEPLOYMENT](DEPLOYMENT.md) · [TESTING](TESTING.md) · [TROUBLESHOOTING](TROUBLESHOOTING.md) · [Network report](docs/NETWORK-COMPATIBILITY.md) · [Test report](docs/TEST-REPORT.md) · [INSTALLATION](INSTALLATION.md) · [CONTRIBUTING](CONTRIBUTING.md) · [DEVELOPMENT](DEVELOPMENT.md) · [PWA](PWA.md)

MIT licensed.
