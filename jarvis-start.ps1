<#
.SYNOPSIS
    Start Jarvis Studio (voice + chat + real system tools).

.DESCRIPTION
    Jarvis Studio runs on Danavam's own engine. It does not need Python,
    OpenJarvis or the Danavam proxy:
      1. Danavam's free-model waterfall for thinking and research
      2. SmartExecutor for shell, file, browser and research tools
      3. A local web UI with voice input, spoken replies and approvals
      4. Opens http://127.0.0.1:8084 in your browser

.NOTES
    Requires Node.js 22+ and a provider key saved with `danavam setup`.
#>

param(
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$projectDir = $PSScriptRoot
$port = 8084

Write-Host ""
Write-Host "  J.A.R.V.I.S.  -  Danavam Studio" -ForegroundColor Cyan
Write-Host "  ----------------------------------------------" -ForegroundColor Cyan
Write-Host ""

# Check Node.js
$nodeVersion = node --version 2>$null
if (-not $nodeVersion) {
    Write-Error "Node.js not found. Please install Node.js 22 or newer."
    exit 1
}
Write-Host "  [OK] Node.js: $nodeVersion" -ForegroundColor Green

# Warn when no provider key has been saved yet.
$keyFiles = @(
    "$env:USERPROFILE\.claude\nvidia-key.txt",
    "$env:USERPROFILE\.claude\groq-key.txt",
    "$env:USERPROFILE\.claude\openrouter-key.txt",
    "$env:USERPROFILE\.claude\openai-key.txt",
    "$env:USERPROFILE\.claude\anthropic-key.txt",
    "$env:USERPROFILE\.danavam\claude-settings.json"
)
$hasKey = $false
foreach ($file in $keyFiles) { if (Test-Path $file) { $hasKey = $true; break } }
if (-not $hasKey) {
    Write-Warning "  No saved provider key found. Run 'danavam setup' first."
} else {
    Write-Host "  [OK] Provider key found" -ForegroundColor Green
}

Write-Host ""
Write-Host "Starting Jarvis Studio on port $port..." -ForegroundColor Yellow
Write-Host ""

# Jarvis Studio opens the browser itself; --no-open only when asked.
$studioArgs = @("bin/cli.js", "jarvis", "studio", "--port", "$port")
if ($NoBrowser) { $studioArgs += "--no-open" }

Push-Location $projectDir
try {
    & node @studioArgs
} finally {
    Pop-Location
}
