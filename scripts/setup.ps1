param([switch]$Worker)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
Set-Location (Get-ProjectRoot)

$global:LASTEXITCODE = 0
& "$PSScriptRoot\check-environment.ps1"
$envCode = [int]$global:LASTEXITCODE
if ($envCode -ne 0) {
  Write-Host 'Environment check failed. Install the required tools, reopen PowerShell, and retry.' -ForegroundColor Red
  exit 1
}

$npm = Get-NpmCommand
if (-not $npm) { Write-Host 'npm was not found on PATH.' -ForegroundColor Red; exit 1 }

$install = 'install'
if (Test-Path 'package-lock.json') { $install = 'ci' }
if ((Invoke-Native $npm @($install, '--no-audit', '--no-fund')) -ne 0) {
  Write-Host "npm $install failed. Check your internet connection and try again." -ForegroundColor Red
  exit 1
}

if ($Worker) {
  if (-not (Test-Path 'worker\package.json')) {
    Write-Host 'Worker package.json was not found.' -ForegroundColor Red
    exit 1
  }
  $wInstall = 'install'
  if (Test-Path 'worker\package-lock.json') { $wInstall = 'ci' }
  if ((Invoke-Native $npm @('--prefix', 'worker', $wInstall, '--no-audit', '--no-fund')) -ne 0) {
    Write-Host 'Worker dependency installation failed.' -ForegroundColor Red
    exit 1
  }
  Write-Host 'Worker dependencies installed. Hosted signaling is optional.' -ForegroundColor Green
}

Write-Host 'Setup complete. Run .\scripts\run.ps1 for the local app.' -ForegroundColor Green
exit 0
