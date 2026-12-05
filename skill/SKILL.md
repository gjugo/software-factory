---
name: software-factory
description: Set up, start, stop or check the software factory, the local server in ~/prog/eonideas/software-factory that works through GitHub issues labelled "factory" with Claude Code agents, for any number of projects (each one or more GitHub repos). Use for "/software-factory setup|start [--lan]|stop|status|projects", "start the software factory", or opening its dashboard on a phone or tablet on the local network. Not the collie factory (that is /factory, in the collie workspace).
---

# The software factory

The factory is its own repo; its `README.md` explains how it works. Run every step from the repo's folder (the
folder this skill's link points into: `readlink ~/.claude/skills/software-factory` minus `/skill`; normally
`~/prog/eonideas/software-factory`). Its home is `~/.software-factory` (`FACTORY_HOME` overrides it). The dashboard
is http://127.0.0.1:4717, unless `~/.software-factory/config.json` sets another `port`: read it from there first and
use it below. With `--lan` it is also on your local network for a phone or tablet, behind a token (`lan.mjs`).

## setup (once per laptop, safe to repeat)

Run `bash bin/setup.sh` and relay what it prints. It creates `~/.software-factory` (chmod 700), installs gitleaks,
osv-scanner and trivy with Homebrew, runs `npm ci` (the agents' terminals need node-pty and xterm), links this skill,
and checks gh (signed in), claude, node 22+ and git (docker and pnpm only as warnings: some projects need them). If it
reports something missing, say what and stop.

## start [--lan]

`--lan` (or "start it for my phone/iPad", "on the network") makes the dashboard reachable from other devices on the
local network. Without it, only this Mac's browser can open it.

1. `gh auth status` must succeed. If it doesn't, tell the user to run `gh auth login` and stop.
2. If `curl -sf http://127.0.0.1:<port>/api/state | node -pe 'JSON.stringify(JSON.parse(require("fs").readFileSync(0, "utf8")).lan)'`
   succeeds, it is already running: it prints `null` without LAN access, otherwise the `urls`. In the mode asked:
   give the URL (and step 6's link) and stop. In the other mode: ask before `stop` + `start`, since running sessions
   stop and go back in line.
3. If `node_modules/@lydell/node-pty` is missing, run `npm ci --no-fund --no-audit` first.
4. Start it detached so it outlives this session: `make start` (add `DRY=1` for a dry run, `LAN=1` for LAN access).
   Use a dry run when the user asks for one, and for the very first start after setup unless they say otherwise
   (dry run: agents open draft PRs; the factory comments, labels, merges and files nothing).
5. `make start` waits for the server and prints where it is. On success run `open http://127.0.0.1:<port>` and tell
   the user it is up (and whether it is a dry run). With no projects yet, the dashboard opens on New project: the
   user picks the GitHub repos there, and a setup agent then asks them in its terminal how to run the app. On failure
   show the last 20 lines of `~/.software-factory/server.log`.
6. With LAN access, take `<url>` from `lan.urls` (step 2's command). The link is a password, so copy it without
   printing the token: `printf '%s/?token=%s' '<url>' "$(cat ~/.software-factory/lan-token)" | pbcopy`. Never print
   the token or the full link in this session. Tell the user the link is on the clipboard: open it once per device,
   then bookmark the plain `<url>` it lands on. Projects are created and run setups saved from the Mac only.

## status

`make status`, or `curl -s http://127.0.0.1:<port>/api/state?project=<slug>` for one project's board; summarise in a
few lines, never as JSON: per project, what is open, in progress and needs the user; which agents work on what; the
preview; whether LAN access is on. If it isn't running, say so.

## projects

List them from `curl -s http://127.0.0.1:<port>/api/state` (`projects`). A project is created, set up, changed and
removed in the dashboard (the project switcher at the top left): never by writing files in `~/.software-factory`.

## stop

`make stop`. Running sessions stop; their work goes back in line at the next start.

## Rules

- Never edit anything in `~/.software-factory` while the server runs; use the dashboard.
- Never start a second server on the same home.
- This is not the collie factory: that one lives in the collie workspace's `factory/` and has its own `/factory` skill.
