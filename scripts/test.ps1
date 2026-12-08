param([switch]$E2E, [switch]$Worker, [switch]$Bench)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
Set-Location (Get-ProjectRoot)
$npm = Get-NpmCommand
if (-not $npm) { Write-Host 'npm was not found on PATH.' -ForegroundColor Red; exit 1 }
if ((Invoke-Native $npm @('run', 'check')) -ne 0) { Write-Host 'Checks failed' -ForegroundColor Red; exit 1 }
if ($E2E) {
  if ((Invoke-Native $npm @('run', 'build')) -ne 0) { Write-Host 'Build failed' -ForegroundColor Red; exit 1 }
  if ((Invoke-Native $npm @('run', 'test:e2e')) -ne 0) { Write-Host 'Browser tests failed (browser installed? npx playwright install chromium)' -ForegroundColor Red; exit 1 }
}
if ($Worker) {
  if (-not (Test-Path 'worker\node_modules')) { Write-Host 'Run .\scripts\setup.ps1 first (installs the Worker dependencies)' -ForegroundColor Red; exit 1 }
  if ((Invoke-Native $npm @('run', 'test:worker')) -ne 0) { Write-Host 'Worker tests failed' -ForegroundColor Red; exit 1 }
}
if ($Bench) {
  if ((Invoke-Native $npm @('run', 'bench')) -ne 0) { Write-Host 'Benchmark failed' -ForegroundColor Red; exit 1 }
}
Write-Host 'All requested checks passed' -ForegroundColor Green
exit 0
