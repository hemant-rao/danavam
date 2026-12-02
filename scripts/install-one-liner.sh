#!/bin/bash
# Danavam One-Line Installer
# Usage: DANAVAM_REPO=owner/danavam curl -fsSL https://raw.githubusercontent.com/$DANAVAM_REPO/main/scripts/install-one-liner.sh | bash

set -e

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

# Download and run the full installer
DANAVAM_REPO="${DANAVAM_REPO:-hemant-rao/danavam}"
curl -fsSL "https://raw.githubusercontent.com/${DANAVAM_REPO}/main/scripts/install.sh" | bash