# Checks that the tools FlashDrop development needs are installed.
# Exit code: 0 = every REQUIRED tool is present and new enough, 1 = at least one required check failed.
# git is optional for running the app, so a missing git is only a warning.
#
# Why the old version failed on some machines: it piped a native command into `Select-Object -First 1`, which
# stops the command early and leaves $LASTEXITCODE at -1. Output is now captured completely and the script ends
# with an explicit exit code, so the result never depends on a leftover $LASTEXITCODE.
$ErrorActionPreference = 'Continue'
. "$PSScriptRoot\common.ps1"

function Get-ToolVersion([string]$name) {
  $cmd = Get-ToolCommand $name   # npm.cmd, never npm.ps1 (blocked by the default execution policy)
  if (-not $cmd) { return @{ Status = 'missing' } }
  $text = ''
  try {
    $global:LASTEXITCODE = 0
    $text = (@(& $cmd.Source --version 2>&1) | ForEach-Object { "$_" }) -join "`n"
  } catch {
    return @{ Status = 'unreadable'; Raw = $_.Exception.Message }
  }
  $m = [regex]::Match($text, '\d+(\.\d+){1,3}')
  if (-not $m.Success) { return @{ Status = 'unreadable'; Raw = $text } }
  return @{ Status = 'ok'; Version = [version]$m.Value }
}

function Test-Tool([string]$name, [version]$min, [bool]$required) {
  $r = Get-ToolVersion $name
  if ($r.Status -eq 'missing') {
    $colour = if ($required) { 'Red' } else { 'Yellow' }
    Write-Host "MISSING: $name" -ForegroundColor $colour
    return $false
  }
  if ($r.Status -ne 'ok') {
    Write-Host "Could not read the version of $name ($($r.Raw))" -ForegroundColor Red
    return $false
  }
  if ($r.Version -lt $min) {
    Write-Host "$name $($r.Version) is too old (need $min or newer)" -ForegroundColor Red
    return $false
  }
  Write-Host "OK: $name $($r.Version)" -ForegroundColor Green
  return $true
}

$failed = $false
if (-not (Test-Tool 'node' ([version]'22.12') $true)) { $failed = $true; Write-Host 'Install Node.js LTS (22.12 or newer): winget install OpenJS.NodeJS.LTS' }
if (-not (Test-Tool 'npm' ([version]'9.0') $true)) { $failed = $true }
if (-not (Test-Tool 'git' ([version]'2.0') $false)) { Write-Host 'git is optional for running, required for contributing: winget install Git.Git' -ForegroundColor Yellow }

if ($failed) { exit 1 }
exit 0
