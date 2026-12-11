# Installation (Windows PowerShell 5.1)

## Use the public app
After the GitHub Pages workflow succeeds, open:
https://srivarshan3005-oss.github.io/FlashDrop/

The static app is hosted for free. After the first load, its PWA shell can open offline. Local mode uses the manual offer/reply codes and does not require a hosted signaling Worker.

## Run locally

Open PowerShell in the project folder (the folder containing `package.json`):

```powershell
.\scripts\check-environment.ps1
.\scripts\setup.ps1
.\scripts\run.ps1
```

Open http://localhost:5173/FlashDrop/. If that port is occupied, use `.\scripts\run.ps1 -Port 5174`.

## Requirements

- Windows 11 with Windows PowerShell 5.1 or PowerShell 7.
- Node.js 22.12 or newer. Node.js 26 is supported by the version check.
- Git is needed only for publishing.
- No administrator rights, paid service, API key, custom domain or hosted Worker is required for local mode or static Pages publishing.

Install missing tools once:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Git.Git
```

Close and reopen PowerShell after installation. If PowerShell blocks local scripts, allow scripts only in the current window:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
```

## Optional signaling Worker development

Only install Worker dependencies if you are developing or testing the optional signaling service:

```powershell
.\scripts\setup.ps1 -Worker
npm --prefix worker run dev
```

For a local app connected to that local Worker, open another PowerShell window:

```powershell
$env:VITE_SIGNALING_URL = 'http://127.0.0.1:8787'
.\scripts\run.ps1 -Port 5174
```

The hosted static site can be published without this Worker. Without a configured Worker, Online / Global Direct QR sessions and multi-receiver lobbies cannot be started. Local mode remains available.

## Tests and build

```powershell
.\scripts\test.ps1
.\scripts\build.ps1
```

Optional suites:

```powershell
.\scripts\setup.ps1 -Worker
.\scripts\test.ps1 -Worker
npx playwright install chromium
.\scripts\test.ps1 -E2E
```

Worker integration and browser tests require their dependencies and browser binaries. Do not interpret a missing toolchain as a passing test.

## Script compatibility evidence

The scripts are written for Windows PowerShell 5.1 and PowerShell 7. They have not been executed on Windows 11 / Windows PowerShell 5.1 in this environment. The publishing script must be run on the user's Windows machine to verify the local Git credential prompt and actual push.
