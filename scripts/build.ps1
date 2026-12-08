$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
Set-Location (Get-ProjectRoot)
$npm = Get-NpmCommand
if (-not $npm) { Write-Host 'npm was not found on PATH.' -ForegroundColor Red; exit 1 }
if ((Invoke-Native $npm @('run', 'build')) -ne 0) { Write-Host 'Build failed' -ForegroundColor Red; exit 1 }
Write-Host 'Built to dist\ (served under /FlashDrop/). Preview: npm run preview' -ForegroundColor Green
exit 0
