# Troubleshooting

| Message / symptom | Meaning | What to try |
|---|---|---|
| "This copy of FlashDrop has no signaling service configured" | The build has no `VITE_SIGNALING_URL` | Set the repository variable and redeploy ([DEPLOYMENT.md](DEPLOYMENT.md)) |
| "Could not reach the FlashDrop connection service" | Worker down, wrong URL, or no internet | Open `<worker-url>/v1/health` in a browser; check the URL and the CSP |
| "free connection service is at its daily limit" | `MAX_SESSIONS_PER_DAY` reached | Wait until the next UTC day or raise the cap (stay inside Cloudflare's free quota) |
| "Too many connections were started from this network" | Per-network rate limit | Wait a few minutes |
| "This QR code has already been scanned" | Single-use code | Sender: *Try again* to make a new QR |
| "…expired" | QR older than 5 minutes (or 10 minutes after scanning) | Make a new QR |
| "…belongs to a different app or website" | QR is for another site/deployment | Scan the QR shown by this app |
| "…did not match its QR code" | The sender's secure connection differed from its QR (possible tampering or a stale tab) | Do not continue; sender starts again |
| "The two devices could not connect directly…" | No direct route (common on mobile data/CGNAT, strict networks) | Same Wi-Fi, or enable the relay ([worker/README.md](worker/README.md)) |
| Camera does not start | Permission or non-HTTPS page | Allow the camera, or scan the QR with the phone's normal camera app |
| Mid-transfer failure | Connection lost | Create a new QR and resend (no resume) |

Local Worker not starting on Windows: run `npm ci` inside `worker`, then `npm run dev`. Make sure port 8787 is free.


## v0.3 additions

- **Global Direct "could not establish a direct connection":** expected on CGNAT, symmetric NAT, strict firewalls and some VPNs. Run Diagnostics > network readiness on both devices, change one device's network, or use Online mode if a relay is acceptable.
- **"The connection service does not support multiple receivers":** deploy the updated Worker ([DEPLOYMENT.md](DEPLOYMENT.md)).
- **Multiple receivers unavailable in this browser:** the browser cannot generate a shareable certificate; use Chrome, Edge or Firefox.
- **Local code does not connect:** same network required; guest/isolated Wi-Fi blocks it; paste the reply within three minutes.

- **PowerShell says running scripts is disabled:** run `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass` in that window first (it lasts until the window closes).
- **`setup.ps1` says Node is too old:** FlashDrop's tools need Node.js 22.12 or newer.
- **Dev server page looks like plain unstyled HTML:** fixed in this version. In `npm run dev` the stylesheet is injected by Vite; the dev page now allows it with a random per-start nonce, never `unsafe-inline`. If you see it again, open the browser console and look for a Content Security Policy message, and make sure you opened `http://localhost:5173/FlashDrop/` (the trailing path matters).
- **`run.ps1` says the port is in use, or Vite says another dev server is running:** close the other one (a previous `npm run dev`, or a leftover `vite preview`), or use `.\scripts\run.ps1 -Port 5174`.
- **No "Install FlashDrop" button:** it appears only when the browser offers installation (Chrome and Edge, over HTTPS or localhost, not already installed). On iPhone and iPad (Safari) use Share, then Add to Home Screen; the Home page says so. Firefox and desktop Safari do not offer it. Chrome's console line "Banner not shown: beforeinstallpromptevent.preventDefault() called" is expected: FlashDrop defers the prompt until you press the button.
- **The sender takes about 30 seconds to notice that the receiver closed the page:** the browser needs that long to detect a vanished peer (about 5 s to notice, 8 s grace, then one reconnect attempt). It then shows "The connection to the other device was lost." and offers to try again.
