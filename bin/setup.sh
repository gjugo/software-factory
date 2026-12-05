#!/usr/bin/env bash
#
# One-time setup of the collie factory on this laptop. Safe to run again.
#   - ~/.collie-factory (state, logs, agents' machines), private to you
#   - the test accounts file, ~/.collie-factory/test-accounts.json (chmod 600)
#   - the /factory skill: .claude/skills/factory → factory/skill (commit the link)
#   - the security scanners (gitleaks, osv-scanner, trivy) through Homebrew
#   - the npm dependencies that give agents a real terminal (npm ci in factory/, from package-lock.json)
#   - checks for gh (signed in), claude, node 22+, git, docker
set -uo pipefail

FACTORY="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOME_DIR="${FACTORY_HOME:-$HOME/.collie-factory}"
mkdir -p "$HOME_DIR/machines" && chmod 700 "$HOME_DIR"

accounts="$HOME_DIR/test-accounts.json"
if [ -f "$FACTORY/test-accounts.local.json" ]; then
  mv "$FACTORY/test-accounts.local.json" "$accounts"
  echo "✓ moved the test accounts to $accounts"
fi
if [ ! -f "$accounts" ]; then
  cp "$FACTORY/test-accounts.example.json" "$accounts"
  echo "! fill in the test accounts: $accounts"
fi
chmod 600 "$accounts"

skill="$FACTORY/../.claude/skills/factory"
if [ ! -e "$skill" ]; then
  mkdir -p "$(dirname "$skill")" && ln -s ../../factory/skill "$skill"
  echo "✓ linked the /factory skill: .claude/skills/factory → factory/skill (commit it)"
fi

if command -v brew >/dev/null 2>&1; then
  for t in gitleaks osv-scanner trivy; do
    command -v "$t" >/dev/null 2>&1 || brew install "$t"
  done
else
  echo "! Homebrew not found: install gitleaks, osv-scanner and trivy yourself (security checks report them as not tested)"
fi

if command -v npm >/dev/null 2>&1; then
  (cd "$FACTORY" && npm ci --no-fund --no-audit --silent) && echo "✓ npm dependencies (agents' terminals)" || echo "✗ npm ci failed in $FACTORY"
fi

missing=0
for c in gh claude node npm git docker pnpm lsof; do
  command -v "$c" >/dev/null 2>&1 || { echo "✗ missing: $c"; missing=1; }
done
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null || { echo "✗ node 22 or newer is needed"; missing=1; }
gh auth status >/dev/null 2>&1 || { echo "✗ gh is not signed in: run gh auth login"; missing=1; }
[ "$missing" -eq 0 ] && echo "✓ ready: node factory/server.mjs (or /factory start)"
exit "$missing"
