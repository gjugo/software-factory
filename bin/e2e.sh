#!/usr/bin/env bash
#
# Runs one E2E command while holding the factory-wide E2E lock: one E2E run at a time on this laptop.
# Run it from collie-ui or collie-admin in your worktree, with your machine's stack already started:
#
#   "$FACTORY_BIN/e2e.sh" pnpm test:e2e                      # the whole suite
#   "$FACTORY_BIN/e2e.sh" pnpm test:e2e e2e/checkout.spec.ts  # some specs
#
# It points Playwright at your machine's ports (E2E_PORT) and API, waits for the lock (up to an hour), and
# releases it when the command ends, however it ends.
set -euo pipefail

LOCK="${FACTORY_HOME:-$HOME/.collie-factory}/e2e.lock"
WAIT_MIN="${E2E_LOCK_WAIT_MIN:-60}"

case "$(basename "$PWD")" in
  collie-ui)    export E2E_PORT="${COLLIE_UI_PORT:?run this inside a factory session}" ;;
  collie-admin) export E2E_PORT="${COLLIE_ADMIN_PORT:?run this inside a factory session}" ;;
  *) echo "e2e.sh: run it from collie-ui or collie-admin" >&2; exit 2 ;;
esac
export API_URL="http://localhost:${COLLIE_API_PORT:?}"
export NEXT_PUBLIC_API_URL="$API_URL"
[ $# -gt 0 ] || { echo "usage: e2e.sh <command> [args...]" >&2; exit 2; }

mkdir -p "$(dirname "$LOCK")"
deadline=$(( $(date +%s) + WAIT_MIN * 60 ))
until mkdir "$LOCK" 2>/dev/null; do
  holder="$(cat "$LOCK/owner" 2>/dev/null || true)"
  pid="${holder%% *}"
  # A lock whose holder is gone is stale.
  if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then rm -rf "$LOCK"; continue; fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "e2e.sh: waited ${WAIT_MIN} min for the E2E lock (held by: ${holder:-?})" >&2
    exit 3
  fi
  echo "e2e.sh: waiting for the E2E lock (held by: ${holder:-starting})…"
  sleep 20
done
echo "$$ ${FACTORY_MACHINE:-?} $(date +%s) $PWD" > "$LOCK/owner"
trap 'rm -rf "$LOCK"' EXIT INT TERM

echo "e2e.sh: holding the E2E lock · E2E_PORT=$E2E_PORT · API_URL=$API_URL"
"$@"
