$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
& "$PSScriptRoot\check-environment.ps1"
npm install
if ($LASTEXITCODE -ne 0) { Write-Host "npm install failed" -ForegroundColor Red; exit 1 }
Write-Host "Optional: install the browser for end-to-end tests with: npx playwright install chromium"
Write-Host "Setup complete. Run .\scripts\run.ps1" -ForegroundColor Green
