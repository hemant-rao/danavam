<# 
.SYNOPSIS
    Danavam One-Line Installer for Windows
.DESCRIPTION
    Downloads and runs the full installer
#>

# Download and run the full installer
$repo = if ($env:DANAVAM_REPO) { $env:DANAVAM_REPO } else { 'hemant-rao/danavam' }
irm "https://raw.githubusercontent.com/$repo/main/scripts/install.ps1" | iex