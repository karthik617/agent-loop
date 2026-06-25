#!/usr/bin/env bash
# End-to-end harness. Each phase appends its own checks here; the whole script
# must stay green so every branch is tested against all prior features.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${E2E_PORT:-3100}"
BASE="http://localhost:${PORT}"
SERVER_PID=""

cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT

say() { printf "\n\033[1;36m== %s ==\033[0m\n" "$1"; }
pass() { printf "\033[1;32m✓ %s\033[0m\n" "$1"; }
fail() { printf "\033[1;31m✗ %s\033[0m\n" "$1"; exit 1; }

# --- infra ---------------------------------------------------------------
say "Postgres + pgvector"
docker compose up -d db >/dev/null
for i in $(seq 1 30); do
  if docker compose exec -T db pg_isready -U elango -d elango >/dev/null 2>&1; then break; fi
  sleep 1
  [ "$i" = 30 ] && fail "Postgres did not become ready"
done
npm run -s db:bootstrap
pass "database up, pgvector enabled"

# --- app server ----------------------------------------------------------
say "Next.js server"
npm run -s dev -- -p "$PORT" >/tmp/elango-e2e-server.log 2>&1 &
SERVER_PID=$!
for i in $(seq 1 60); do
  if curl -sf "${BASE}/api/health" >/dev/null 2>&1; then break; fi
  sleep 1
  [ "$i" = 60 ] && { cat /tmp/elango-e2e-server.log; fail "server did not start"; }
done

# ========================================================================
# PHASE 0 — foundation
# ========================================================================
say "Phase 0 — /api/health"
BODY="$(curl -s "${BASE}/api/health")"
echo "$BODY"
node -e '
  const r = JSON.parse(process.argv[1]);
  if (!r.db?.ok)        { console.error("db not ok"); process.exit(1); }
  if (!r.db?.vector)    { console.error("pgvector missing"); process.exit(1); }
  if (!r.ollama?.ok)    { console.error("ollama unreachable"); process.exit(1); }
  if (r.ollama.missing?.length) { console.error("missing models:", r.ollama.missing); process.exit(1); }
  if (!r.ok)            { console.error("overall not ok"); process.exit(1); }
' "$BODY" || fail "health check failed"
pass "Phase 0 health OK"

say "ALL E2E CHECKS PASSED"
