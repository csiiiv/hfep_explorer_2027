#!/usr/bin/env bash
# runserver.sh — start the HFEP 2027 SQLite API server + Vite web frontend.
#
# Usage:
#   ./runserver.sh            # start both backend (8787) and frontend (5177)
#   ./runserver.sh api        # backend only
#   ./runserver.sh web        # frontend only
#
# Environment:
#   HOST                (default 127.0.0.1)      backend bind host
#   PORT                (default 8787)           backend port
#   VITE_API_TARGET     (default http://127.0.0.1:8787)  frontend API proxy target
#   HFEP_ADMIN_PASSWORD (default admin123)       default reviewer password
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

MODE="${1:-all}"

log() { printf '\033[1;36m[runserver]\033[0m %s\n' "$*"; }
err() { printf '\033[1;31m[runserver]\033[0m %s\n' "$*" >&2; }

PIDS=()
cleanup() {
  trap - EXIT INT TERM
  if ((${#PIDS[@]})); then
    log "Stopping (${PIDS[*]})..."
    kill "${PIDS[@]}" 2>/dev/null || true
    wait "${PIDS[@]}" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

# --- Preflight ---------------------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  err "Node.js not found in PATH. Install Node.js 26+ and retry."
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if ((NODE_MAJOR < 22)); then
  err "Node.js 22.5+ required (node:sqlite); found $(node -v)."
  exit 1
fi

if ! node -e 'require("node:sqlite")' >/dev/null 2>&1; then
  err "node:sqlite is not available in this Node build. Use Node.js 26+."
  exit 1
fi

start_api() {
  log "Starting API server → http://${HOST:-127.0.0.1}:${PORT:-8787}"
  node server/index.mjs &
  PIDS+=("$!")
}

start_web() {
  if [[ ! -d web/node_modules ]]; then
    log "Installing frontend dependencies (first run)..."
    (cd web && npm install)
  fi
  # NOTE: web/package.json "dev" hardcodes --port 5173, which overrides the
  # 5177/strictPort in vite.config.ts + README. Launch vite directly with the
  # documented port so /api & /local-files proxy expectations hold.
  log "Starting Vite frontend → http://127.0.0.1:5177"
  (cd web && npx vite --host 127.0.0.1 --port 5177) &
  PIDS+=("$!")
}

case "$MODE" in
  api) start_api ;;
  web) start_web ;;
  all) start_api; start_web ;;
  *)
    err "Unknown mode: '$MODE' (use: api | web | all)"
    exit 1
    ;;
esac

log "Press Ctrl+C to stop."
wait
