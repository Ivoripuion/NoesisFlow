#!/usr/bin/env bash
# NoesisFlow — One-Click Setup & Launch (macOS / Linux / WSL)
# Usage:
#   ./start.sh         (Development mode with hot reload)
#   ./start.sh --prod  (Optimized production build & start)

set -euo pipefail

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

MODE="dev"
if [[ "${1:-}" == "--prod" || "${1:-}" == "prod" ]]; then
  MODE="prod"
fi

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

info()  { printf "${BLUE}[INFO]${NC} %s\n" "$1"; }
ok()    { printf "${GREEN}[OK]${NC}   %s\n" "$1"; }
warn()  { printf "${YELLOW}[WARN]${NC} %s\n" "$1"; }
die()   { printf "${RED}[ERR]${NC}  %s\n" "$1" >&2; exit 1; }

echo ""
echo "============================================================"
echo "  NoesisFlow — One-Click Setup & Launch"
echo "  AI-Native ePub / PDF / E-Ink / WASM SIMD128 / Local RAG"
echo "============================================================"
echo ""

# 1. Detect OS
OS="$(uname -s)"
case "$OS" in
  Darwin*) PLATFORM="mac" ;;
  Linux*)
    if grep -qi microsoft /proc/version 2>/dev/null; then
      PLATFORM="wsl"
    else
      PLATFORM="linux"
    fi
    ;;
  *) PLATFORM="other" ;;
esac
ok "Platform: $PLATFORM ($OS)"

# 2. Verify Node.js >= 18
if ! command -v node >/dev/null 2>&1; then
  die "Node.js not found. Please install Node.js 18+ (22 LTS recommended): https://nodejs.org/"
fi

if ! node -e "const m=parseInt(process.versions.node.split('.')[0],10); process.exit(m>=18?0:1)"; then
  die "Node.js $(node -v) is too old. Node.js 18+ (22 LTS recommended) is required: https://nodejs.org/"
fi
ok "Node.js $(node -v)"

# 3. Verify or bootstrap pnpm (prefer Corepack to avoid global sudo errors)
if ! command -v pnpm >/dev/null 2>&1; then
  warn "pnpm not found — bootstrapping..."
  if command -v corepack >/dev/null 2>&1; then
    corepack enable 2>/dev/null || true
    corepack prepare pnpm@10.6.4 --activate 2>/dev/null || true
  fi
fi

if ! command -v pnpm >/dev/null 2>&1; then
  info "Falling back to npm install -g pnpm@10..."
  npm install -g pnpm@10 || die "Failed to install pnpm. Please install manually: https://pnpm.io/installation"
fi
ok "pnpm $(pnpm -v)"

# 4. Initialize optional .env.local from template (never overwrite personal config)
if [[ ! -f "apps/reader/.env.local" ]]; then
  if [[ -f "apps/reader/.env.local.example" ]]; then
    cp "apps/reader/.env.local.example" "apps/reader/.env.local"
    ok "Created apps/reader/.env.local from example template (gitignored)"
  fi
else
  ok "Existing apps/reader/.env.local preserved"
fi

# 5. Install workspace dependencies
echo ""
info "Installing / verifying workspace dependencies..."
pnpm install || die "pnpm install failed."
ok "Dependencies ready"

# 6. Production build when --prod is passed
if [[ "$MODE" == "prod" ]]; then
  echo ""
  info "Building optimized production bundle..."
  pnpm --filter @flow/reader build || die "Production build failed."
fi

# 7. Open browser automatically once http://localhost:7127 responds
open_browser() {
  local url="http://localhost:7127"
  for _ in $(seq 1 90); do
    if node -e "const http=require('http');const r=http.get('$url',res=>{process.exit(res.statusCode>=200&&res.statusCode<500?0:1)});r.on('error',()=>process.exit(1));r.setTimeout(1500,()=>{r.destroy();process.exit(1)})" 2>/dev/null; then
      case "$PLATFORM" in
        mac) open "$url" 2>/dev/null || true ;;
        wsl)
          if command -v wslview >/dev/null 2>&1; then
            wslview "$url" 2>/dev/null || true
          else
            cmd.exe /C start "" "$url" 2>/dev/null || true
          fi
          ;;
        linux) xdg-open "$url" 2>/dev/null || true ;;
      esac
      return 0
    fi
    sleep 1
  done
}

echo ""
echo "============================================================"
echo "  Starting NoesisFlow [$MODE mode]"
echo "  URL : http://localhost:7127"
echo "  Stop: Press Ctrl+C"
echo "============================================================"
echo ""

open_browser &
BROWSER_PID=$!

cleanup() {
  kill "$BROWSER_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

if [[ "$MODE" == "prod" ]]; then
  pnpm --filter @flow/reader start
else
  pnpm --filter @flow/reader dev
fi
