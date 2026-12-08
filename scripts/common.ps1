# Shared helpers, dot-sourced by the other scripts:  . "$PSScriptRoot\common.ps1"
# Compatible with Windows PowerShell 5.1 and PowerShell 7. No administrator rights needed.

function Get-ProjectRoot { return (Resolve-Path (Join-Path $PSScriptRoot '..')).Path }

# npm is a .cmd shim on Windows; calling npm.cmd explicitly avoids execution-policy problems with npm.ps1.
function Get-NpmCommand {
  $c = Get-Command 'npm.cmd' -ErrorAction SilentlyContinue
  if (-not $c) { $c = Get-Command 'npm' -ErrorAction SilentlyContinue }
  if ($c) { return $c.Source }
  return $null
}

# Runs a native command, shows its output, and returns ONLY its real exit code (an int). The code is read straight after the command
# and never taken from an earlier command, so a stale $LASTEXITCODE cannot cause a false result.
function Invoke-Native {
  param([Parameter(Mandatory)][string]$File, [string[]]$Arguments = @())
  $global:LASTEXITCODE = 0
  # Out-Host sends the command's output to the console instead of into this function's return value.
  # Without it the caller would receive every output line plus the exit code, and `-ne 0` would be true for an array.
  & $File @Arguments | Out-Host
  return [int]$global:LASTEXITCODE
}

# True when something is already listening on the TCP port (127.0.0.1 / ::1 / all interfaces).
function Test-PortInUse {
  param([Parameter(Mandatory)][int]$Port)
  foreach ($addr in @([System.Net.IPAddress]::Loopback, [System.Net.IPAddress]::Any)) {
    $l = $null
    try { $l = New-Object System.Net.Sockets.TcpListener($addr, $Port); $l.Start() }
    catch { return $true }
    finally { if ($l) { $l.Stop() } }
  }
  return $false
}
