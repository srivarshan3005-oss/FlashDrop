<#
.SYNOPSIS
  Build FlashDrop and safely publish it to the existing public GitHub repository.
.DESCRIPTION
  Compatible with Windows PowerShell 5.1 and PowerShell 7.
  Clones the existing main branch first, overlays this source snapshot without touching .git,
  then commits and pushes normally. It never force-pushes and never creates a second repository.
  GitHub Pages hosting and Actions are used at no charge for this public repository.
.PARAMETER GitHubUser
  GitHub username. Defaults to the project owner's repository.
.PARAMETER RepoName
  Existing public repository name. Defaults to FlashDrop.
.PARAMETER SkipChecks
  Skip local npm build checks. GitHub Actions still runs the Pages build.
.EXAMPLE
  .\scripts\publish.ps1
#>
param(
  [string]$GitHubUser = 'srivarshan3005-oss',
  [string]$RepoName = 'FlashDrop',
  [switch]$SkipChecks
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$projectRoot = Get-ProjectRoot
Set-Location $projectRoot

function Fail([string]$Message) {
  Write-Host $Message -ForegroundColor Red
  exit 1
}
function Git-Out([string]$WorkingDirectory, [string[]]$GitArgs) {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $output = & git -C $WorkingDirectory @GitArgs 2>$null
    return (($output | Out-String).Trim())
  } finally {
    $ErrorActionPreference = $old
  }
}

if ($GitHubUser -notmatch '^[A-Za-z0-9-]+$' -or $RepoName -notmatch '^[A-Za-z0-9_.-]+$') {
  Fail 'Invalid GitHub username or repository name.'
}
$gitCommand = Get-ToolCommand 'git'
if (-not $gitCommand) {
  Fail 'Git is not installed. Install it with: winget install Git.Git ; then close and reopen PowerShell.'
}
$git = $gitCommand.Source
$npm = Get-NpmCommand

if (-not $SkipChecks) {
  $global:LASTEXITCODE = 0
  & "$PSScriptRoot\check-environment.ps1"
  if ([int]$global:LASTEXITCODE -ne 0) { Fail 'Fix the environment check failures above first.' }
  if (-not $npm) { Fail 'npm was not found on PATH.' }

  if (-not (Test-Path 'node_modules')) {
    $install = 'install'
    if (Test-Path 'package-lock.json') { $install = 'ci' }
    if ((Invoke-Native $npm @($install, '--no-audit', '--no-fund')) -ne 0) {
      Fail "npm $install failed. Check internet access and retry."
    }
  }
  if ((Invoke-Native $npm @('run', 'build')) -ne 0) {
    Fail 'Local production build failed. No GitHub changes were pushed.'
  }
  Write-Host 'Local production build passed.' -ForegroundColor Green
}

$remoteUrl = "https://github.com/$GitHubUser/$RepoName.git"
$publishRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("FlashDrop-publish-" + [guid]::NewGuid().ToString('N'))

Write-Host "Cloning the existing $GitHubUser/$RepoName main branch..." -ForegroundColor Cyan
if ((Invoke-Native $git @('clone', '--branch', 'main', '--single-branch', $remoteUrl, $publishRoot)) -ne 0) {
  Fail "Could not clone $remoteUrl. Confirm the repository exists and GitHub access is available."
}

# Mirror the source into the clone while preserving its .git history and excluding local secrets/caches.
$robocopy = Get-ToolCommand 'robocopy'
if (-not $robocopy) { Fail 'robocopy.exe was not found (it is included with Windows).' }
$sourceGit = Join-Path $projectRoot '.git'
$targetGit = Join-Path $publishRoot '.git'
$copyArgs = @(
  $projectRoot, $publishRoot, '/E', '/R:2', '/W:2', '/NFL', '/NDL', '/NP',
  '/XD', $sourceGit, $targetGit, 'node_modules', 'dist', 'dist-e2e', 'coverage',
  'playwright-report', 'test-results', '.wrangler', 'verify-output', '.gradle',
  'target', 'build',
  '/XF', '.env', '.env.*', '.dev.vars', '*.zip', '*.dump', '*.backup', '*.pem',
  '*.key', '*.log', 'local.properties'
)
& $robocopy.Source @copyArgs | Out-Host
$copyCode = [int]$global:LASTEXITCODE
if ($copyCode -ge 8) { Fail "Source sync failed with robocopy exit code $copyCode. Working copy retained at $publishRoot" }
# Keep the safe sample template; real .env files remain excluded.
if (Test-Path (Join-Path $projectRoot '.env.example')) {
  Copy-Item -LiteralPath (Join-Path $projectRoot '.env.example') -Destination (Join-Path $publishRoot '.env.example') -Force
}

# Remove the old combined CI/deploy workflow: it required a Worker URL and ran browser tests before Pages deploy.
$obsoleteWorkflow = Join-Path $publishRoot '.github\workflows\ci-deploy.yml'
if (Test-Path $obsoleteWorkflow) {
  Remove-Item -LiteralPath $obsoleteWorkflow -Force
}

# Refuse to publish credential/config files even if one was already tracked in the remote repository.
$tracked = Git-Out $publishRoot @('ls-files')
foreach ($item in ($tracked -split "`r?`n")) {
  $isEnvFile = ($item -match '(^|/)\.env($|\.)') -and ($item -notmatch '(^|/)\.env\.example$')
  if ($isEnvFile -or $item -match '(^|/)\.dev\.vars$|\.(pem|key|dump|backup)$') {
    Fail "Sensitive-looking file is tracked in the publish clone: $item. Remove it before publishing."
  }
}

# Set a local-only commit identity if this machine has no global identity configured.
if (-not (Git-Out $publishRoot @('config', 'user.name'))) {
  [void](Invoke-Native $git @('-C', $publishRoot, 'config', 'user.name', $GitHubUser))
}
if (-not (Git-Out $publishRoot @('config', 'user.email'))) {
  [void](Invoke-Native $git @('-C', $publishRoot, 'config', 'user.email', "$GitHubUser@users.noreply.github.com"))
}

if ((Invoke-Native $git @('-C', $publishRoot, 'add', '-A')) -ne 0) {
  Fail "git add failed. Working copy retained at $publishRoot"
}
$status = Git-Out $publishRoot @('status', '--porcelain')
if ($status) {
  if ((Invoke-Native $git @('-C', $publishRoot, 'commit', '-m', 'Prepare free GitHub Pages release')) -ne 0) {
    Fail "Git commit failed. Working copy retained at $publishRoot"
  }
  Write-Host 'Created a commit with the updated project.' -ForegroundColor Green
} else {
  Write-Host 'Remote main already matches this source snapshot.' -ForegroundColor Yellow
}

Write-Host "Pushing normally to $remoteUrl ..." -ForegroundColor Cyan
if ((Invoke-Native $git @('-C', $publishRoot, 'push', 'origin', 'main')) -ne 0) {
  Fail "Push failed. No force-push was attempted. Sign in with the Git Credential Manager browser prompt, then retry. Working copy retained at $publishRoot"
}

Write-Host ''
Write-Host 'PUSH SUCCEEDED.' -ForegroundColor Green
Write-Host "Repository: https://github.com/$GitHubUser/$RepoName"
Write-Host "Public website: https://$GitHubUser.github.io/$RepoName/"
Write-Host "Actions: https://github.com/$GitHubUser/$RepoName/actions"
Write-Host ''
Write-Host 'If Pages is not deployed, open Settings > Pages and set Build and deployment Source to GitHub Actions.'
Write-Host 'The public static app and Local mode do not require a paid service or hosted Worker.'
Write-Host 'Cross-network Online mode requires an optional signaling Worker; it is not included in this zero-service deployment.'
Remove-Item -LiteralPath $publishRoot -Recurse -Force -ErrorAction SilentlyContinue
exit 0
