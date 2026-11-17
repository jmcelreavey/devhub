#!/usr/bin/env bash
# install.sh — Bootstrap a new machine: git hooks, dashboard deps, then TypeScript orchestration.
#
# Usage: bash scripts/install.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

log() { echo "[install] $*"; }
warn() { echo "[install] WARNING: $*" >&2; }

echo "=== DevHub Installation ==="
echo ""

# --- 1. Wire git hooks (pre-push runs dashboard verify) ---
if [[ -d "$REPO_ROOT/.githooks" ]] && command -v git &>/dev/null; then
    chmod +x "$REPO_ROOT"/.githooks/* 2>/dev/null || true
    (cd "$REPO_ROOT" && git config core.hooksPath .githooks 2>/dev/null) || true
    log "Git hooks enabled (pre-push runs dashboard verify)."
fi

# --- 2. Install dashboard dependencies ---
DASHBOARD_DIR="$REPO_ROOT/apps/ui"
if ! command -v npm &>/dev/null; then
    warn "npm not found — install Node.js 22 (>=22.23.5) and npm 10, then run nvm use before continuing."
    exit 1
fi
if [[ ! -f "$DASHBOARD_DIR/package.json" ]]; then
    warn "apps/ui/package.json missing — bad checkout?"
    exit 1
fi

if ! command -v safe-chain &>/dev/null; then
    warn "safe-chain not installed."
    echo "  Install: npm install -g @aikidosec/safe-chain@1.1.10" >&2
    echo "  Then run: safe-chain setup" >&2
    echo "  Restart your terminal, then re-run: bash scripts/install.sh" >&2
    echo "  See docs/getting-started/installation.md (Safe-Chain) for details." >&2
    exit 1
fi

log "Installing workspace dependencies..."
if [[ -f "$REPO_ROOT/package-lock.json" ]]; then
    npm ci --prefix "$REPO_ROOT" --silent
else
    warn "Root package-lock.json missing — run npm install at the repo root."
    exit 1
fi

# --- 3. Everything else: sync, MCP, notes-server, build, validate (TypeScript) ---
log "Running bootstrap (TypeScript)..."
(cd "$DASHBOARD_DIR" && npx --no-install tsx ../core/src/scripts/bootstrap-install.ts) || {
    warn "Bootstrap failed — see output above. Fix the error and re-run bash scripts/install.sh."
    exit 1
}

echo ""
echo "=== Installation Complete ==="
echo ""
echo "Dashboard:"
echo "  Dev (hot reload): npm run dev   (repo root) or cd apps/ui && npm run dev"
echo "  Production:       npm run start (repo root) or cd apps/ui && npm run start"
echo "  Open:             use the local URL printed by the server"
echo ""
echo "Next steps:"
echo "  1. Open /setup on that URL to configure optional integrations"
echo "  2. Start an AI session and verify skills are loaded"
echo "  3. Use 'devhub-recap' after your first significant task if you want a session note"
echo "  4. Run 'optimize' skill weekly to self-improve based on learnings"
