#!/bin/bash
# Danavam Universal Installer
# Works on Linux, macOS, and Windows (via Git Bash/WSL)
# Auto-detects missing dependencies and installs them

set -e

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m' # No Color

print_banner() {
    echo -e "${CYAN}${BOLD}"
    echo "╔═════════════════════════════════════════════════════════╗"
    echo "║               Danavam Universal Installer                 ║"
    echo "║              One Danavam. Infinite Execution.             ║"
    echo "╚═════════════════════════════════════════════════════════╝"
    echo -e "${NC}"
}

print_step() {
    echo -e "${BLUE}[STEP]${NC} $1"
}

print_success() {
    echo -e "${GREEN}✅${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}⚠️${NC} $1"
}

print_error() {
    echo -e "${RED}❌${NC} $1"
}

check_command() {
    command -v "$1" >/dev/null 2>&1
}

get_os() {
    case "$(uname -s)" in
        Linux*)     echo "linux" ;;
        Darwin*)    echo "macos" ;;
        CYGWIN*|MINGW*|MSYS*) echo "windows" ;;
        *)          echo "unknown" ;;
    esac
}

install_node_linux() {
    print_step "Installing Node.js on Linux..."
    
    if check_command apt-get; then
        # Ubuntu/Debian
        curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash -
        sudo apt-get install -y nodejs
    elif check_command dnf; then
        # Fedora/RHEL
        curl -fsSL https://rpm.nodesource.com/setup_lts.x | sudo bash -
        sudo dnf install -y nodejs
    elif check_command pacman; then
        # Arch
        sudo pacman -S --noconfirm nodejs npm
    elif check_command zypper; then
        # openSUSE
        sudo zypper install -y nodejs
    else
        print_error "Unsupported Linux distribution. Please install Node.js manually."
        exit 1
    fi
}

install_node_macos() {
    print_step "Installing Node.js on macOS..."
    
    if check_command brew; then
        brew install node
    else
        print_warning "Homebrew not found. Installing Homebrew first..."
        /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
        brew install node
    fi
}

install_node_windows() {
    print_step "Installing Node.js on Windows..."
    
    if check_command choco; then
        choco install nodejs -y
    elif check_command scoop; then
        scoop install nodejs
    elif check_command winget; then
        winget install OpenJS.NodeJS
    else
        print_error "No package manager found (choco, scoop, or winget)."
        print_warning "Please install Node.js manually from https://nodejs.org"
        exit 1
    fi
}

ensure_node() {
    print_step "Checking Node.js installation..."
    
    if check_command node; then
        NODE_VERSION=$(node --version)
        print_success "Node.js found: $NODE_VERSION"
        
        # danavam needs Node.js 22.13 or newer
        MAJOR_VERSION=$(echo $NODE_VERSION | sed 's/v//' | cut -d. -f1)
        MINOR_VERSION=$(echo $NODE_VERSION | sed 's/v//' | cut -d. -f2)
        if [ "$MAJOR_VERSION" -lt 22 ] || { [ "$MAJOR_VERSION" -eq 22 ] && [ "$MINOR_VERSION" -lt 13 ]; }; then
            print_warning "Node.js $NODE_VERSION is too old. danavam needs 22.13 or newer."
            install_node
        fi
    else
        print_warning "Node.js not found. Installing..."
        install_node
    fi
}

install_node() {
    OS=$(get_os)
    case $OS in
        linux)   install_node_linux ;;
        macos)   install_node_macos ;;
        windows) install_node_windows ;;
        *)       print_error "Unsupported OS: $OS"; exit 1 ;;
    esac
    
    # Verify installation
    if check_command node; then
        print_success "Node.js installed: $(node --version)"
    else
        print_error "Node.js installation failed"
        exit 1
    fi
}

ensure_npm() {
    print_step "Checking npm..."
    
    if check_command npm; then
        print_success "npm found: $(npm --version)"
    else
        print_error "npm not found. This shouldn't happen with modern Node.js."
        exit 1
    fi
}

install_danavam() {
    print_step "Installing danavam globally..."
    
    npm install -g danavam
    
    if check_command danavam; then
        print_success "danavam installed: $(danavam --version)"
    else
        print_error "danavam installation failed"
        exit 1
    fi
}

run_setup() {
    print_step "Running interactive setup..."
    echo -e "${YELLOW}danavam setup will ask for your provider and API key, download the"
    echo -e "browser engine, start the local proxy and run a self-test.${NC}"
    echo ""
    if [ -t 0 ] || [ -e /dev/tty ]; then
        danavam setup < /dev/tty
    else
        print_warning "No terminal available. Run this yourself: danavam setup"
    fi
}

main() {
    print_banner
    
    echo -e "${BOLD}This installer will:${NC}"
    echo "  1. Check/install Node.js (if missing)"
    echo "  2. Install danavam globally"
    echo "  3. Run danavam setup (API key, browser engine, proxy, self-test)"
    echo ""
    
    # Check for root/sudo (not needed but good to know)
    if [ "$EUID" -eq 0 ]; then
        print_warning "Running as root. This is fine but not required."
    fi
    
    # Step 1: Ensure Node.js
    ensure_node
    
    # Step 2: Ensure npm
    ensure_npm
    
    # Step 3: Install danavam
    install_danavam
    
    # Step 4: Run setup
    run_setup
    
    # Done!
    echo ""
    echo -e "${GREEN}${BOLD}╔═════════════════════════════════════════════════════════╗${NC}"
    echo -e "${GREEN}${BOLD}║  🎉  Installation Complete!                              ║${NC}"
    echo -e "${GREEN}${BOLD}╚═════════════════════════════════════════════════════════╝${NC}"
    echo ""
    echo -e "${BOLD}Next steps:${NC}"
    echo -e "  1. ${CYAN}danavam ask \"open example.com and tell me the heading\"${NC}"
    echo -e "  2. ${CYAN}claude danavam${NC}  (Claude Code through Danavam)"
    echo ""
    echo -e "${BOLD}Useful commands:${NC}"
    echo "  ${CYAN}danavam status${NC}     - Check current config"
    echo "  ${CYAN}danavam selftest${NC}   - Live-test every feature"
    echo "  ${CYAN}danavam team build${NC} - Create AI teams"
    echo "  ${CYAN}danavam doctor${NC}     - Health check"
    echo ""
    echo -e "${BOLD}Happy coding! 🚀${NC}"
}

# Run main
main "$@"