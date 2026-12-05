#!/usr/bin/env bash
#
# One-time setup of the software factory on this laptop. Safe to run again.
#   - ~/.software-factory (state, logs, projects and their agents' machines), private to you
#   - the /software-factory skill: ~/.claude/skills/software-factory → this repo's skill/
#   - the security scanners (gitleaks, osv-scanner, trivy) through Homebrew
#   - the npm dependencies that give agents a real terminal (npm ci, from package-lock.json)
#   - checks for gh (signed in), claude, node 22+, git; docker and pnpm only warn (some projects need them)
set -uo pipefail

FACTORY="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOME_DIR="${FACTORY_HOME:-$HOME/.software-factory}"
mkdir -p "$HOME_DIR/projects" && chmod 700 "$HOME_DIR"
echo "✓ $HOME_DIR"

skill="$HOME/.claude/skills/software-factory"
if [ ! -e "$skill" ]; then
  mkdir -p "$(dirname "$skill")" && ln -s "$FACTORY/skill" "$skill"
  echo "✓ linked the /software-factory skill: $skill → $FACTORY/skill"
elif [ "$(readlink "$skill")" != "$FACTORY/skill" ]; then
  echo "! $skill points elsewhere ($(readlink "$skill")): fix the link if this checkout is the one to use"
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
for c in gh claude node npm git lsof; do
  command -v "$c" >/dev/null 2>&1 || { echo "✗ missing: $c"; missing=1; }
done
for c in docker pnpm; do
  command -v "$c" >/dev/null 2>&1 || echo "! not found: $c (only projects whose run setup uses it need it)"
done
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null || { echo "✗ node 22 or newer is needed"; missing=1; }
gh auth status >/dev/null 2>&1 || { echo "✗ gh is not signed in: run gh auth login"; missing=1; }
[ "$missing" -eq 0 ] && echo "✓ ready: make start (or /software-factory start)"
exit "$missing"
