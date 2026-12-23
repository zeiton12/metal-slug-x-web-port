#!/usr/bin/env bash
# Metal Slug X - Web Port installer for Linux servers (Debian/Ubuntu/RHEL family).
# Usage: sudo bash install.sh [--port 8080] [--host 0.0.0.0] [--no-service]
set -euo pipefail

NPM_PACKAGE="metal-slug-x-web-port"
REPO_SLUG="zeiton12/metal-slug-x-web-port"
PORT="${MSX_PORT:-8080}"
HOST="${MSX_HOST:-0.0.0.0}"
NO_SERVICE="${MSX_NO_SERVICE:-0}"
NO_SERVICE="${NO_SERVICE/true/1}"

say() { printf '[msx-install] %s\n' "$*"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --port=*) PORT="${1#*=}"; shift ;;
    --host) HOST="$2"; shift 2 ;;
    --host=*) HOST="${1#*=}"; shift ;;
    --no-service) NO_SERVICE=1; shift ;;
    -h|--help)
      echo "Usage: sudo bash install.sh [--port 8080] [--host 0.0.0.0] [--no-service]"
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

need_root() {
  if [ "$(id -u)" -ne 0 ]; then
    echo "Run as root: sudo bash $0" >&2
    exit 1
  fi
}

ensure_node() {
  local need=1
  if command -v node >/dev/null 2>&1; then
    local major
    major="$(node -p 'process.versions.node.split(".")[0]')"
    if [ "$major" -ge 18 ]; then
      need=0
      say "Using Node.js $(node -v)"
    else
      say "Node.js $(node -v) is older than 18"
    fi
  fi
  if [ "$need" -eq 0 ]; then return; fi
  need_root
  if command -v apt-get >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -y
    apt-get install -y ca-certificates curl gnupg
    curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
    apt-get install -y nodejs
  elif command -v dnf >/dev/null 2>&1; then
    curl -fsSL https://rpm.nodesource.com/setup_20.x | bash -
    dnf install -y nodejs
  elif command -v yum >/dev/null 2>&1; then
    curl -fsSL https://rpm.nodesource.com/setup_20.x | bash -
    yum install -y nodejs
  else
    echo "Node.js 18+ is required. Install it, then rerun this script." >&2
    exit 1
  fi
  say "Installed Node.js $(node -v) / npm $(npm -v)"
}

install_pkg() {
  need_root
  local here
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || true)"
  if [ -n "$here" ] && [ -f "$here/package.json" ] && grep -q "\"name\": \"$NPM_PACKAGE\"" "$here/package.json" 2>/dev/null; then
    say "Installing from local checkout: $here"
    npm install -g "$here"
  else
    say "Installing $NPM_PACKAGE from npm"
    if ! npm install -g "$NPM_PACKAGE"; then
      say "npm registry install failed; trying latest GitHub release tarball"
      npm install -g "https://github.com/$REPO_SLUG/releases/latest/download/$NPM_PACKAGE.tgz"
    fi
  fi
  if ! command -v msx >/dev/null 2>&1; then
    echo "Package installed but 'msx' is not on PATH. Check 'npm prefix -g' and add its bin dir to PATH." >&2
    exit 1
  fi
  say "Installed $(msx --version) at $(command -v msx)"
}

ensure_node
install_pkg

if [ "$NO_SERVICE" != "1" ] && [ "$(id -u)" -eq 0 ] && command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  say "Installing systemd service msx.service on port $PORT"
  msx service install --port "$PORT" --host "$HOST" || {
    say "systemd service installation failed; starting background daemon instead"
    msx start --port "$PORT" --host "$HOST"
  }
elif [ "$NO_SERVICE" != "1" ]; then
  say "systemd not available (or not root); starting background daemon instead"
  msx start --port "$PORT" --host "$HOST"
else
  say "Package installed (--no-service). Start with: msx start --port $PORT --host $HOST"
fi
