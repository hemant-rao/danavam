<#
.SYNOPSIS
    Danavam installer for Windows (PowerShell 5.1+).
.DESCRIPTION
    1. Makes sure Node.js 22.13+ is installed (winget, choco or scoop).
    2. Installs danavam globally with npm.
    3. Runs "danavam setup" (API key, browser engine, proxy, self-test).
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File install.ps1
#>

$ErrorActionPreference = 'Stop'
$MinMajor = 22
$MinMinor = 13

function Write-Step([string]$Text)    { Write-Host "[STEP] $Text" -ForegroundColor Cyan }
function Write-Ok([string]$Text)      { Write-Host "  OK   $Text" -ForegroundColor Green }
function Write-Warn([string]$Text)    { Write-Host "  !    $Text" -ForegroundColor Yellow }
function Write-Fail([string]$Text)    { Write-Host "  X    $Text" -ForegroundColor Red }
function Test-Command([string]$Name) { return [bool](Get-Command $Name -ErrorAction SilentlyContinue) }

function Update-SessionPath {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = "$machine;$user"
}

function Test-NodeVersion {
    if (-not (Test-Command 'node')) { return $false }
    $version = (node --version) -replace '^v', ''
    $parts = $version.Split('.')
    $major = [int]$parts[0]
    $minor = [int]$parts[1]
    return ($major -gt $MinMajor) -or ($major -eq $MinMajor -and $minor -ge $MinMinor)
}

function Install-Node {
    Write-Step 'Installing Node.js LTS...'
    if (Test-Command 'winget') {
        winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
    } elseif (Test-Command 'choco') {
        choco install nodejs-lts -y
    } elseif (Test-Command 'scoop') {
        scoop install nodejs-lts
    } else {
        Write-Fail 'No package manager found (winget, choco or scoop).'
        Write-Warn 'Install Node.js 22.13 or newer from https://nodejs.org and run this script again.'
        exit 1
    }
    Update-SessionPath
}

Write-Host ''
Write-Host '  Danavam installer - connect AI coding tools to any provider' -ForegroundColor Cyan
Write-Host '  ---------------------------------------------------------' -ForegroundColor Cyan
Write-Host ''

# 1. Node.js
Write-Step "Checking Node.js (needs $MinMajor.$MinMinor or newer)..."
if (Test-NodeVersion) {
    Write-Ok "Node.js $(node --version)"
} else {
    if (Test-Command 'node') { Write-Warn "Node.js $(node --version) is too old." } else { Write-Warn 'Node.js is not installed.' }
    Install-Node
    if (-not (Test-NodeVersion)) {
        Write-Fail 'Node.js is still missing or too old. Open a new terminal and run this script again.'
        exit 1
    }
    Write-Ok "Node.js $(node --version)"
}

# 2. danavam
Write-Step 'Installing danavam from npm...'
npm install -g danavam
if ($LASTEXITCODE -ne 0) {
    Write-Fail 'npm install failed. See the npm output above.'
    exit 1
}
Update-SessionPath
if (-not (Test-Command 'danavam')) {
    Write-Fail 'danavam was installed but is not on PATH. Open a new terminal and run: danavam setup'
    exit 1
}
Write-Ok "danavam $(danavam --version)"

# 3. Setup
Write-Step 'Running danavam setup...'
Write-Host '  It asks for your provider and API key, downloads the browser engine,'
Write-Host '  starts the local proxy and runs a self-test.'
Write-Host ''
danavam setup

Write-Host ''
Write-Host 'Next steps:' -ForegroundColor Green
Write-Host '  danavam ask "open example.com and tell me the heading"'
Write-Host '  claude danavam          (Claude Code through Danavam)'
Write-Host '  danavam doctor          (health check)    danavam --help  (all commands)'
