param([switch]$E2E)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
npm run check
if ($LASTEXITCODE -ne 0) { Write-Host "Checks failed" -ForegroundColor Red; exit 1 }
if ($E2E) {
  npm run build
  if ($LASTEXITCODE -ne 0) { exit 1 }
  npm run test:e2e
  if ($LASTEXITCODE -ne 0) { Write-Host "Browser tests failed (browser installed? npx playwright install chromium)" -ForegroundColor Red; exit 1 }
}
Write-Host "All requested checks passed" -ForegroundColor Green
