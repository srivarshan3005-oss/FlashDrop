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

# True when something is already listening on the TCP port, on ANY address (IPv4, IPv6, loopback or all interfaces).
# Reads the operating system's list of listeners instead of trying to bind, so a server bound only to ::1 (Vite's default
# for "localhost" on current Node) is detected too. Falls back to a bind test if the list cannot be read.
function Test-PortInUse {
  param([Parameter(Mandatory)][int]$Port)
  try {
    $listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    foreach ($l in $listeners) { if ($l.Port -eq $Port) { return $true } }
    return $false
  } catch {
    foreach ($addr in @([System.Net.IPAddress]::Loopback, [System.Net.IPAddress]::Any)) {
      $t = $null
      try { $t = New-Object System.Net.Sockets.TcpListener($addr, $Port); $t.Start() }
      catch { return $true }
      finally { if ($t) { $t.Stop() } }
    }
    return $false
  }
}

# Resolves a command to something that can be run without script-execution permission: on Windows prefer the .cmd shim
# (npm.cmd, npx.cmd) over npm.ps1, which a default Windows client policy blocks.
function Get-ToolCommand {
  param([Parameter(Mandatory)][string]$Name)
  $c = Get-Command ($Name + '.cmd') -CommandType Application -ErrorAction SilentlyContinue
  if (-not $c) { $c = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue }
  if ($c) { return @($c)[0] }
  return $null
}
