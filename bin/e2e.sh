#!/usr/bin/env bash
#
# Runs one E2E command while holding the factory-wide E2E lock: one E2E run at a time on this laptop, whatever the
# project. Run it inside a factory session, with your machine's stack already started:
#
#   "$FACTORY_BIN/e2e.sh" pnpm test:e2e                      # the whole suite
#   "$FACTORY_BIN/e2e.sh" pnpm test:e2e e2e/checkout.spec.ts  # some specs
#
# Your machine's ports are in the environment (FACTORY_PORT_<SERVICE>, and the project's own variables); point the
# E2E command at them as the project's notes say. It waits for the lock (up to an hour) and releases it when the
# command ends, however it ends.
set -euo pipefail

LOCK="${FACTORY_HOME:-$HOME/.software-factory}/e2e.lock"
WAIT_MIN="${E2E_LOCK_WAIT_MIN:-60}"
: "${FACTORY_MACHINE:?run this inside a factory session}"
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
echo "$$ ${FACTORY_MACHINE}@${FACTORY_PROJECT:-?} $(date +%s) $PWD" > "$LOCK/owner"
trap 'rm -rf "$LOCK"' EXIT INT TERM

echo "e2e.sh: holding the E2E lock ($(env | grep -E '^FACTORY_PORT_' | tr '\n' ' '))"
"$@"
