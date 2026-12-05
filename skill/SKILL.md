---
name: factory
description: Set up, start, stop or check the collie factory, the local server that works through eon-ideas/collie issues labelled "factory" with Claude Code agents. Use for "/factory setup|start [--lan]|stop|status", "start the factory", or opening the dashboard on a phone or tablet on the local network.
---

# The collie factory

The factory lives in `factory/` of the collie workspace repo; `factory/README.md` explains how it works. These steps
run from the collie checkout that contains `factory/` (the workspace root, or the worktree it is being reviewed in).
The dashboard is http://127.0.0.1:4617. With `--lan` it is also on your local network for a phone or tablet,
behind a token (`factory/lan.mjs`).

## setup (once per laptop, safe to repeat)

Run `bash factory/bin/setup.sh` and relay what it prints. It creates `~/.collie-factory`, moves the test accounts
there (chmod 600), installs gitleaks, osv-scanner and trivy with Homebrew, runs `npm ci` in `factory/` (the
agents' terminals need node-pty and xterm), and checks gh, claude, node 22+, docker,
pnpm. If it reports something missing, say what and stop.

## start [--lan]

`--lan` (or "start it for my phone/iPad", "on the network") makes the dashboard reachable from other devices on the
local network. Without it, only this Mac's browser can open it.

1. `gh auth status` must succeed. If it doesn't, tell the user to run `gh auth login` and stop.
2. If `curl -sf http://127.0.0.1:4617/api/state | node -pe 'JSON.stringify(JSON.parse(require("fs").readFileSync(0, "utf8")).lan)'`
   succeeds, it is already running: it prints `null` without LAN access, otherwise the `urls`. In the mode asked:
   give the URL (and step 6's link) and stop. In the other mode: ask before `stop` + `start`, since running sessions
   stop and go back in line.
3. If `factory/node_modules/@lydell/node-pty` is missing (a fresh checkout or worktree), run
   `npm ci --no-fund --no-audit` in `factory/` first: the server can't start agents without it.
4. Start it detached so it outlives this session:
   `mkdir -p ~/.collie-factory && nohup node factory/server.mjs >> ~/.collie-factory/server.log 2>&1 & disown`
   Add `--dry-run` after `server.mjs` when the user asks for a dry run, and for the very first start after setup
   unless the user says otherwise (dry run: agents open draft PRs; the factory comments, labels, merges and files
   nothing). Add `--lan` when asked for LAN access.
5. Poll `curl -sf http://127.0.0.1:4617/api/state` for up to 20 seconds. On success run `open http://127.0.0.1:4617`
   and tell the user it is up (and whether it is a dry run). On failure show the last 20 lines of
   `~/.collie-factory/server.log`.
6. With LAN access, take `<url>` from `lan.urls` (step 2's command; usually one, the Wi-Fi address). The link is a
   password, so copy it without printing the token:
   `printf '%s/?token=%s' '<url>' "$(cat ~/.collie-factory/lan-token)" | pbcopy`. Never print the token or the full
   link in this session. Tell the user the link is on the clipboard (Universal Clipboard lets them paste it in Safari
   on the iPhone or iPad): open it once per device, then bookmark the plain `<url>` it lands on; don't share the link;
   allow `node`'s incoming connections if macOS asks. If the clipboard can't reach the device, point them at the
   token file instead. The README's Safety section has the rest (signing devices out, plain HTTP, `localhost` links).

## status

`curl -s http://127.0.0.1:4617/api/state`, then summarise in a few lines, never as JSON: how many issues per column,
which agents are working on what, everything in "Needs you" with its reason, the CEO's last message, and whether LAN
access is on (`lan`). If it isn't running, say so.

## stop

`curl -s -X POST -H 'x-factory: 1' http://127.0.0.1:4617/api/shutdown`. Running sessions stop; their work goes back
in line at the next start. Confirm with `curl -sf http://127.0.0.1:4617/api/state` failing.

## Rules

- Never edit `~/.collie-factory/state.json` while the server runs; use the dashboard.
- Never start a second server, and never point the factory at `digitalocean-infrastructure`.
