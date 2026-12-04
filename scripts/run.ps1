$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
if (-not (Test-Path node_modules)) { Write-Host "Run .\scripts\setup.ps1 first" -ForegroundColor Red; exit 1 }
Write-Host "Open http://localhost:5173/FlashDrop/"
npm run dev
