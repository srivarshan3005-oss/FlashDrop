$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
Set-Location (Get-ProjectRoot)

# The checker ends with an explicit exit code; reset first so a stale value can never be read.
$global:LASTEXITCODE = 0
& "$PSScriptRoot\check-environment.ps1"
$envCode = [int]$global:LASTEXITCODE
if ($envCode -ne 0) { Write-Host 'Environment check failed. Fix the items above and run setup again.' -ForegroundColor Red; exit 1 }

$npm = Get-NpmCommand
if (-not $npm) { Write-Host 'npm was not found on PATH.' -ForegroundColor Red; exit 1 }

# Exact versions from package-lock.json when it exists; otherwise a normal install.
$install = if (Test-Path 'package-lock.json') { 'ci' } else { 'install' }
if ((Invoke-Native $npm @($install)) -ne 0) { Write-Host "npm $install failed" -ForegroundColor Red; exit 1 }

# The Worker has its own dependencies (needed for Worker tests and end-to-end tests).
$wInstall = if (Test-Path 'worker\package-lock.json') { 'ci' } else { 'install' }
if ((Invoke-Native $npm @('--prefix', 'worker', $wInstall)) -ne 0) { Write-Host 'Worker dependency install failed' -ForegroundColor Red; exit 1 }

Write-Host 'Optional: install the browser for end-to-end tests with: npx playwright install chromium'
Write-Host 'Setup complete. Run .\scripts\run.ps1' -ForegroundColor Green
exit 0
