# Publish FlashDrop for free (Windows PowerShell 5.1)

This project is configured for the existing public repository `srivarshan3005-oss/FlashDrop`.

- Public source: https://github.com/srivarshan3005-oss/FlashDrop
- Public app URL: https://srivarshan3005-oss.github.io/FlashDrop/
- Hosting: GitHub Pages + GitHub Actions for a public repository.
- Paid services, custom domains, API keys and a hosted signaling Worker are **not required** to publish the static app or use Local mode.

## 1. Extract and open the project

Extract the ZIP. In PowerShell, enter the inner `FlashDrop` folder (the one containing `package.json` and `scripts`):

```powershell
cd "C:\path\to\extracted\FlashDrop"
```

If your extracted folder has a different name, adjust the path.

## 2. Install prerequisites (one time)

Node.js 22.12 or newer and Git are required. Windows PowerShell 5.1 is supported.

```powershell
winget install OpenJS.NodeJS.LTS
winget install Git.Git
```

Close and reopen PowerShell after installation. If Node.js 22.12+ and Git are already installed, skip these commands. Node.js 26 is also supported by the project's Node version check.

## 3. Install dependencies and run locally

```powershell
.\scripts\check-environment.ps1
.\scripts\setup.ps1
.\scripts\run.ps1
```

Open:

http://localhost:5173/FlashDrop/

If port 5173 is already occupied:

```powershell
.\scripts\run.ps1 -Port 5174
```

Then open `http://localhost:5174/FlashDrop/`.

Local mode is designed for devices on the same local network and does not need a hosted service. The static website itself can be published without a signaling Worker. Cross-network Online mode needs an optional signaling Worker; without it, do not expect QR-based internet transfers to connect.

## 4. Push the project to your existing GitHub repository

The included script defaults to your repository. It:
- Builds the app locally first.
- Clones the existing `main` branch so Git history is preserved.
- Overlays the project without local `.git`, dependencies, build output or secret files, preserving unrelated repository files.
- Commits changes and pushes normally.
- Never force-pushes and does not create a new repository.

Run:

```powershell
.\scripts\publish.ps1
```

If scripts are blocked, run `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass` in that PowerShell window. On the first push, Git Credential Manager may open a browser for GitHub sign-in. Complete sign-in there; never paste a password or token into chat.

To override the owner only if needed:

```powershell
.\scripts\publish.ps1 -GitHubUser YOUR_GITHUB_USERNAME
```

## 5. Enable GitHub Pages once

Open:

https://github.com/srivarshan3005-oss/FlashDrop/settings/pages

Under **Build and deployment**, set **Source** to **GitHub Actions**.

Then open:

https://github.com/srivarshan3005-oss/FlashDrop/actions

Wait for **Publish FlashDrop to GitHub Pages (free)** to finish successfully. The public app URL is:

https://srivarshan3005-oss.github.io/FlashDrop/

## What works without any paid service?

- Public static website and PWA shell: GitHub Pages.
- Build and deploy automation: GitHub Actions.
- Local mode: no hosted signaling service.
- QR/Online mode across different networks: requires an optional signaling service. This ZIP does not silently pretend that the service exists or that cross-network transfers work without it.

The `tests.yml` workflow runs lint and unit tests separately. It does not block the Pages build/deploy workflow. The older comprehensive browser workflow is manual-only.
