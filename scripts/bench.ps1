# Repeatable loopback benchmark: runs the real transfer engine over a werift DataChannel pair several times and reports
# the MEDIAN throughput of receiver-committed bytes (not the best run). Loopback only: it says nothing about a real network.
# Windows PowerShell 5.1 or PowerShell 7.  Usage:  .\scripts\bench.ps1 -SizesMB 10,100 -Trials 3
param([int[]]$SizesMB = @(10, 100), [ValidateRange(1, 20)][int]$Trials = 3)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
Set-Location (Get-ProjectRoot)
$npm = Get-NpmCommand
if (-not $npm) { Write-Host 'npm was not found on PATH.' -ForegroundColor Red; exit 1 }
if (-not (Test-Path 'node_modules')) { Write-Host 'Run .\scripts\setup.ps1 first.' -ForegroundColor Red; exit 1 }
$report = 'docs\benchmarks\loopback-werift.json'
$env:BENCH_SIZES = ($SizesMB -join ',')
$rates = @{}
for ($t = 1; $t -le $Trials; $t++) {
  Write-Host "Trial $t of $Trials (sizes: $($env:BENCH_SIZES) MB)"
  if ((Invoke-Native $npm @('run', 'bench')) -ne 0) { Write-Host 'Benchmark failed' -ForegroundColor Red; exit 1 }
  $rows = (Get-Content $report -Raw | ConvertFrom-Json).rows
  foreach ($r in $rows) {
    if ($SizesMB -notcontains [int]$r.sizeMB) { continue }
    if (-not $r.verified) { Write-Host "Integrity check FAILED for $($r.sizeMB) MB (adaptive=$($r.adaptive))" -ForegroundColor Red; exit 1 }
    $key = "$($r.sizeMB) MB, adaptive=$($r.adaptive)"
    if (-not $rates.ContainsKey($key)) { $rates[$key] = @() }
    $rates[$key] += [double]$r.avgMBps
  }
}
Write-Host ''
foreach ($k in ($rates.Keys | Sort-Object)) {
  $v = @($rates[$k] | Sort-Object)
  $mid = [math]::Floor($v.Count / 2)
  $median = if ($v.Count % 2) { $v[$mid] } else { ($v[$mid - 1] + $v[$mid]) / 2 }
  '{0}: median {1:N1} MB/s, min {2:N1}, max {3:N1} over {4} trials (verified)' -f $k, $median, $v[0], $v[-1], $v.Count | Write-Host
}
exit 0
