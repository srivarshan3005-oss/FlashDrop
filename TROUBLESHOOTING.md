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
