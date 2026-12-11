<#
.SYNOPSIS
  Runs every FlashDrop check on THIS machine and writes an honest report (verify-output\report.txt and report.json).
.DESCRIPTION
  Compatible with Windows PowerShell 5.1 and PowerShell 7. Needs no administrator rights and changes no system settings.
  It never edits project files. It installs dependencies with `npm ci` (lockfile-exact) into the project and worker folders.
  A step is reported PASS only when its command exited with code 0. Steps that could not run are reported BLOCKED, never PASS.
  Paths containing spaces are supported.
.PARAMETER E2E
  Also install Chromium for Playwright and run the browser tests (downloads a browser; needs internet; uses disk space).
.PARAMETER Bench
  Also run the loopback benchmark. Loopback numbers measure this computer only, never a network.
.PARAMETER SkipInstall
  Do not run `npm ci` (use the node_modules that are already there).
.PARAMETER SkipAudit
  Do not run `npm audit` (it needs internet access).
.EXAMPLE
  .\scripts\verify-windows.ps1
.EXAMPLE
  .\scripts\verify-windows.ps1 -E2E
.NOTES
  Exit code 0 = every step that was requested passed. 1 = at least one step failed or was blocked.
#>
param([switch]$E2E, [switch]$Bench, [switch]$SkipInstall, [switch]$SkipAudit)
$ErrorActionPreference = 'Continue'
. "$PSScriptRoot\common.ps1"
$root = Get-ProjectRoot
Set-Location $root
$out = Join-Path $root 'verify-output'
New-Item -ItemType Directory -Force -Path $out | Out-Null
$npm = Get-NpmCommand
$results = New-Object System.Collections.ArrayList

function Quote-Arg([string]$a) {
  if ($a -match '[\s"]') { return '"' + ($a -replace '"', '\"') + '"' }
  return $a
}

# Runs one command with output captured to a log file, returns the exit code (or -1 if it could not start).
function Invoke-Captured([string]$File, [string[]]$Arguments, [string]$WorkDir, [string]$LogPath) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $File
  $psi.Arguments = (($Arguments | ForEach-Object { Quote-Arg $_ }) -join ' ')
  $psi.WorkingDirectory = $WorkDir
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true
  try {
    $p = New-Object System.Diagnostics.Process
    $p.StartInfo = $psi
    [void]$p.Start()
    $so = $p.StandardOutput.ReadToEndAsync()
    $se = $p.StandardError.ReadToEndAsync()
    $p.WaitForExit()
    [System.IO.File]::WriteAllText($LogPath, ($so.Result + "`r`n--- stderr ---`r`n" + $se.Result))
    return [int]$p.ExitCode
  } catch {
    [System.IO.File]::WriteAllText($LogPath, "Could not start: $($_.Exception.Message)")
    return -1
  }
}

function Get-Counts([string]$LogPath) {
  if (-not (Test-Path $LogPath)) { return '' }
  $t = [System.IO.File]::ReadAllText($LogPath)
  $parts = @()
  # Vitest: "Tests  1 failed | 269 passed (270)"
  $m = [regex]::Match($t, 'Tests\s+(?:(\d+) failed \| )?(?:(\d+) passed)?(?: \| (\d+) skipped)?\s*\((\d+)\)')
  if ($m.Success) { $parts += ('vitest: total ' + $m.Groups[4].Value + ', passed ' + $m.Groups[2].Value + ', failed ' + $m.Groups[1].Value + ', skipped ' + $m.Groups[3].Value) }
  # node:test: "# pass 12" "# fail 0" "# skipped 0"
  $mp = [regex]::Match($t, '(?m)^# pass (\d+)'); $mf = [regex]::Match($t, '(?m)^# fail (\d+)'); $ms = [regex]::Match($t, '(?m)^# skipped (\d+)')
  if ($mp.Success) { $parts += ('node:test: passed ' + $mp.Groups[1].Value + ', failed ' + $mf.Groups[1].Value + ', skipped ' + $ms.Groups[1].Value) }
  # Playwright: "  12 passed (1.2m)" / "  1 failed" / "  2 skipped"
  $pp = [regex]::Match($t, '(?m)^\s+(\d+) passed'); $pf = [regex]::Match($t, '(?m)^\s+(\d+) failed'); $psk = [regex]::Match($t, '(?m)^\s+(\d+) skipped')
  if ($pp.Success -or $pf.Success) { $parts += ('playwright: passed ' + $pp.Groups[1].Value + ', failed ' + $pf.Groups[1].Value + ', skipped ' + $psk.Groups[1].Value) }
  return ($parts -join '; ')
}

function Step([string]$Name, [string]$Command, [string]$File, [string[]]$Arguments, [string]$WorkDir, [bool]$ExpectCounts = $false) {
  $safe = ($Name -replace '[^A-Za-z0-9]+', '-').Trim('-').ToLower()
  $log = Join-Path $out ($safe + '.log')
  Write-Host ('>> ' + $Name + '   [' + $Command + ']') -ForegroundColor Cyan
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  if (-not $File) { $code = -1; [System.IO.File]::WriteAllText($log, 'npm was not found on PATH.') }
  else { $code = Invoke-Captured $File $Arguments $WorkDir $log }
  $sw.Stop()
  $status = 'PASS'
  if ($code -eq -1) { $status = 'BLOCKED' } elseif ($code -ne 0) { $status = 'FAIL' }
  $counts = Get-Counts $log
  if ($status -eq 'PASS' -and $ExpectCounts -and -not $counts) { $counts = '(passed, but no test count could be read from the log: check it)' }
  $colour = 'Green'; if ($status -ne 'PASS') { $colour = 'Red' }
  Write-Host ('   ' + $status + ' (exit ' + $code + ', ' + [int]$sw.Elapsed.TotalSeconds + ' s) ' + $counts) -ForegroundColor $colour
  [void]$results.Add([pscustomobject]@{ Step = $Name; Command = $Command; Status = $status; ExitCode = $code; Seconds = [int]$sw.Elapsed.TotalSeconds; Counts = $counts; Log = $log })
}

# ---- environment (recorded, never assumed)
$os = ''; try { $os = (Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).Caption + ' ' + [System.Environment]::OSVersion.Version } catch { $os = [System.Environment]::OSVersion.VersionString }
$nodeV = ''; $npmV = ''
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) { $nodeV = ((& $nodeCmd.Source --version 2>&1) | Out-String).Trim() }
if ($npm) { $npmV = ((& $npm --version 2>&1) | Out-String).Trim() }
$info = [ordered]@{
  When = (Get-Date).ToString('s'); OS = $os; PowerShell = $PSVersionTable.PSVersion.ToString(); PSEdition = $PSVersionTable.PSEdition
  Node = $nodeV; Npm = $npmV; ProjectPath = $root; Online = 'unknown (steps that need the internet fail with BLOCKED/FAIL if it is missing)'
}
Write-Host 'FlashDrop verification' -ForegroundColor Cyan
$info.GetEnumerator() | ForEach-Object { Write-Host ('  ' + $_.Key + ': ' + $_.Value) }

# ---- steps
# Gate: the tool versions must be right, or every later failure is noise. Runs the same script people run by hand.
$global:LASTEXITCODE = 0
$envLog = Join-Path $out 'environment-check.log'
$envOut = & "$PSScriptRoot\check-environment.ps1" 6>&1 2>&1 | Out-String
$envCode = [int]$global:LASTEXITCODE
[System.IO.File]::WriteAllText($envLog, $envOut)
$envStatus = 'PASS'; if ($envCode -ne 0) { $envStatus = 'FAIL' }
[void]$results.Add([pscustomobject]@{ Step = 'Environment check'; Command = 'scripts\check-environment.ps1'; Status = $envStatus; ExitCode = $envCode; Seconds = 0; Counts = ''; Log = $envLog })
Write-Host ('>> Environment check: ' + $envStatus) -ForegroundColor Cyan
$wd = Join-Path $root 'worker'
if (-not $SkipInstall) {
  Step 'Install app dependencies' 'npm ci' $npm @('ci') $root
  Step 'Install worker dependencies' 'npm --prefix worker ci' $npm @('ci') $wd
}
Step 'App typecheck' 'npm run typecheck' $npm @('run', 'typecheck') $root
Step 'Worker typecheck' 'npm --prefix worker run typecheck' $npm @('run', 'typecheck') $wd
Step 'Lint' 'npm run lint' $npm @('run', 'lint') $root
Step 'Unit tests' 'npm run test' $npm @('run', 'test') $root $true
Step 'Worker tests' 'npm run test:worker' $npm @('run', 'test:worker') $root $true
Step 'Worker six-digit code logic' 'npm --prefix worker run test:codes' $npm @('run', 'test:codes') $wd $true
Step 'Production build' 'npm run build' $npm @('run', 'build') $root
if (-not $SkipAudit) {
  Step 'Audit app dependencies' 'npm audit --audit-level=high' $npm @('audit', '--audit-level=high') $root
  Step 'Audit worker dependencies' 'npm audit --audit-level=high (worker)' $npm @('audit', '--audit-level=high') $wd
}
if ($E2E) {
  Step 'Install Playwright Chromium' 'npx playwright install chromium' $npm @('exec', '--', 'playwright', 'install', 'chromium') $root
  Step 'Browser tests' 'npm run test:e2e' $npm @('run', 'test:e2e') $root $true
}
if ($Bench) { Step 'Loopback benchmark' 'npm run bench' $npm @('run', 'bench') $root }

# ---- report
$failed = @($results | Where-Object { $_.Status -ne 'PASS' })
$lines = @('FlashDrop verification report', '')
$info.GetEnumerator() | ForEach-Object { $lines += ($_.Key + ': ' + $_.Value) }
$lines += ''
foreach ($r in $results) { $lines += ('{0,-8} exit {1,-3} {2,4}s  {3}  [{4}]  {5}' -f $r.Status, $r.ExitCode, $r.Seconds, $r.Step, $r.Command, $r.Counts) }
$lines += ''
if (-not $E2E) { $lines += 'Browser tests were NOT requested (use -E2E). They are not counted as passed.' }
$lines += 'Physical-device transfers, real-network speed and Android behaviour are NOT covered by this script (see docs/DEVICE-TEST-PLAN.md).'
$lines += ('Result: ' + (@($results).Count - $failed.Count) + ' of ' + @($results).Count + ' requested steps passed.')
[System.IO.File]::WriteAllLines((Join-Path $out 'report.txt'), $lines)
($results | ConvertTo-Json -Depth 3) | Set-Content -Path (Join-Path $out 'report.json') -Encoding UTF8
Write-Host ''
$lines | Select-Object -Skip 2 | ForEach-Object { Write-Host $_ }
Write-Host ('Report: ' + (Join-Path $out 'report.txt'))
if ($failed.Count -gt 0) { exit 1 }
exit 0
