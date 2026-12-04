# Installation

## Use the app
Open the GitHub Pages URL in Chrome, Edge, Firefox or Safari. To install: Chrome/Edge show an Install button (also on FlashDrop's Home page); on iPhone/iPad use Share, then Add to Home Screen. After the first load the app opens offline.

## Develop on Windows 11
1. Install Node.js 22 LTS (free): https://nodejs.org or `winget install OpenJS.NodeJS.LTS`.
2. Open PowerShell in the project folder and run:
   ```powershell
   .\scripts\check-environment.ps1
   .\scripts\setup.ps1
   .\scripts\run.ps1        # dev server at http://localhost:5173/FlashDrop/
   ```
3. `.\scripts\test.ps1` runs all checks; `.\scripts\build.ps1` makes the production build in `dist/`.

If scripts are blocked: `Set-ExecutionPolicy -Scope Process Bypass`.

No Docker or paid software is needed. The PowerShell scripts were written but **not executed on Windows during development** (they were authored in a Linux environment); report any problems as issues.
