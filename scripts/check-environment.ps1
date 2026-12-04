# Checks that the tools FlashDrop development needs are installed.
$ErrorActionPreference = 'Stop'
$ok = $true
function Test-Tool($name, $minMajor) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if (-not $cmd) { Write-Host "MISSING: $name" -ForegroundColor Red; return $false }
  $v = (& $name --version) -replace '[^\d\.]', ''
  $major = [int]($v.Split('.')[0])
  if ($major -lt $minMajor) { Write-Host "$name $v is too old (need $minMajor+)" -ForegroundColor Red; return $false }
  Write-Host "OK: $name $v" -ForegroundColor Green; return $true
}
if (-not (Test-Tool 'node' 20)) { $ok = $false; Write-Host "Install Node.js LTS: winget install OpenJS.NodeJS.LTS" }
if (-not (Test-Tool 'npm' 9)) { $ok = $false }
if (-not (Test-Tool 'git' 2)) { Write-Host "git is optional for running, required for contributing: winget install Git.Git" -ForegroundColor Yellow }
if (-not $ok) { exit 1 }
