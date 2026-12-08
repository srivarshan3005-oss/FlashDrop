# Installation

## Use the app
Open the GitHub Pages URL in Chrome, Edge, Firefox or Safari. To install: Chrome/Edge show an Install button (also on FlashDrop's Home page); on iPhone/iPad use Share, then Add to Home Screen. After the first load the app opens offline.

## Run the whole thing locally (app + signaling Worker)

```powershell
npm ci
npm ci --prefix worker
npm --prefix worker run dev                                   # terminal 1: http://127.0.0.1:8787
"VITE_SIGNALING_URL=http://127.0.0.1:8787" | Out-File -Encoding ascii .env.local
npm run dev                                                   # terminal 2: http://localhost:5173/FlashDrop/
```

Open the app in two browser windows: one for Send, one for Receive (use *Receive*, or paste the QR link from the sender into the second window's address bar to simulate the phone's camera app). Cross-network and real-phone behaviour cannot be tested locally.


## Windows 11: exact steps

1. Open **PowerShell** (not as administrator) in the project folder. Folder names with spaces are fine.
2. Install Node.js **22.12 or newer** (22 LTS or later): `winget install OpenJS.NodeJS.LTS`, then close and reopen PowerShell. Check with `node --version`. Git is optional for running the app.
3. If scripts are blocked, allow them for this window only: `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass`
4. Check the tools: `.\scripts\check-environment.ps1`. It exits 0 only when every required tool is present and new enough, and 1 otherwise; `setup.ps1` reads that result.
5. Install everything (app and Worker): `.\scripts\setup.ps1`
6. Start the app: `.\scripts\run.ps1` (add `-Port 5174` to use another port), then open http://localhost:5173/FlashDrop/. It refuses to start if the port is taken. Stop it with **Ctrl+C**; answer **Y** if Windows asks to terminate the batch job.
7. Local mode works as is. For Online, Global Direct and several receivers you need a signaling Worker: in a second PowerShell window run `npm --prefix worker run dev` (127.0.0.1:8787) and start the app with `$env:VITE_SIGNALING_URL = 'http://127.0.0.1:8787'` set first, or deploy the Worker (see [DEPLOYMENT.md](DEPLOYMENT.md)).
8. Checks: `.\scripts\test.ps1` (typecheck, lint, unit tests). Add `-Worker` for the Worker integration tests, `-Bench` for the loopback benchmark, `-E2E` for browser tests (first run `npx playwright install chromium`).
9. Production build: `.\scripts\build.ps1` (output in `dist\`).

### What has and has not been verified for these scripts

The scripts were repaired in this release: the old checker piped `node --version` into `Select-Object -First 1`, which stops the command early and leaves `$LASTEXITCODE` at -1, so `setup.ps1` reported a false failure. Output is now captured completely, every script ends with an explicit exit code, and `npm.cmd` is used. They were run under **PowerShell 7.7 on Linux** (success, missing Node, too-old Node, a stale `$LASTEXITCODE`, and a port already in use). They have **not** been run on Windows 11 or Windows PowerShell 5.1. They avoid PowerShell 7-only syntax, but that is by reading, not by running. Please report any problem.
