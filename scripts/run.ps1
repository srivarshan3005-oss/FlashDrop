param([int]$Port = 5173)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
Set-Location (Get-ProjectRoot)
if (-not (Test-Path 'node_modules')) { Write-Host 'Run .\scripts\setup.ps1 first' -ForegroundColor Red; exit 1 }
$npm = Get-NpmCommand
if (-not $npm) { Write-Host 'npm was not found on PATH. Run .\scripts\check-environment.ps1' -ForegroundColor Red; exit 1 }
if (Test-PortInUse $Port) {
  Write-Host "Port $Port is already in use. Close the other program or choose another port: .\scripts\run.ps1 -Port 5174" -ForegroundColor Red
  exit 1
}
Write-Host "Open http://localhost:$Port/FlashDrop/  (Ctrl+C stops the server; answer Y if Windows asks to terminate the batch job)"
Write-Host 'Local mode works without any service. Online, Global Direct and several receivers need VITE_SIGNALING_URL (see DEPLOYMENT.md) or a local Worker: npm --prefix worker run dev' -ForegroundColor Yellow
$code = Invoke-Native $npm @('run', 'dev', '--', '--port', "$Port", '--strictPort')
if ($code -ne 0) { Write-Host "The dev server stopped with exit code $code" -ForegroundColor Red; exit $code }
exit 0
