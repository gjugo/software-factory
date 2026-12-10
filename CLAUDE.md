# CLAUDE.md

The software factory: a local Node 22 server (no build step) that works GitHub issues with Claude Code agents for
several projects, each one or more GitHub repos. `README.md` explains how it works; read it before changing behaviour.

## Commands

```sh
npm ci            # once (node-pty, xterm)
node --test       # all tests (*.test.mjs); also `make test`
make start DRY=1  # run it without touching GitHub beyond draft PRs; make stop | status | logs
```

To try a change without your real home, run it on a scratch one: `FACTORY_HOME=/tmp/sf-try node server.mjs --dry-run`
with a `config.json` there setting another `port`, and `state.json` → `settings.paused: true` so no session starts.

## Layout

- `server.mjs` is what projects share (agents, sessions, preview, HTTP API); `project.mjs` is everything about one
  project; `projects.mjs` is the pure project model (validation, layout, ports, templates). Keep project.mjs free of
  globals: what it needs from the server comes through `ctx`.
- Role prompts are `agents/*.md` with `{{VARS}}` filled by `project.mjs` → `promptVars`. A var is `UPPER_CASE`;
  lower-case `{{port.api}}`-style text is left alone (the setup prompt shows run-setup templates literally).
- `dashboard.html` is one file. UI work goes through the `/impeccable` skill; keep `DESIGN.md` current.

## Rules

- Nothing project-specific in the code or prompts: a project's specifics live in its `runtime`, `brief.md` and
  `security.md` under `~/.software-factory/projects/<slug>/`.
- There is no deployment part.
- Actions that make the factory run new commands (creating a project, its settings, saving a run setup) stay
  Mac-only (`macOnlyRoutes` in `server.mjs`), never reachable over `--lan`.
- A new regression test must fail without its fix: revert, see it go red on the right assertion, restore.

## Adversarial review

Every implementation of the factory itself ends with these checks, in this order. (`review.md` is the same loop for
the agents working on a project's repos; this one is for changes to this repo.)

| # | Check | When | Why here |
|---|-------|------|----------|
| 1 | `/simplify` | always | Rewrites code. Run it first, so the reviewers below see the final shape and nothing they approved is changed afterwards. |
| 2 | `/code-review <level> --fix` | always | Hunts bugs, including any `/simplify` introduced, and fixes them. |
| 3 | `/security-review` | when the change has attack surface | Reads the final diff; confirmed findings are fixed before the tests run. |
| 4 | `node --test` → scratch run | tests always; the scratch run when the server, a route or `dashboard.html` changed | Steps 1–3 all edit code, so the gate must run on what ships. |

Run the tests while you implement as usual; step 4 is the final gate, not the only run. A fix made because of step 4
does not restart the loop — re-run what it affects. The scratch run is the one under Commands (`FACTORY_HOME=…
--dry-run`, paused): exercise the changed routes with curl, and for UI changes load the view in a browser and check
it renders with no console errors.

**`/code-review` level** — pick by blast radius, not line count:
- `low` — copy, styling, docs, a one-file fix with no logic change.
- `medium` — an ordinary feature: a dashboard view, a digest change, a prompt change.
- `high` — a new route, the scheduler or poll, job state transitions, sessions and their terminals, machines
  (clones, worktrees, databases), anything that writes to GitHub (merges, closes, labels, comments), or a change
  across several modules.
- `xhigh` — `bin/guard.mjs`, `lan.mjs` and who may reach what (`macOnlyRoutes`), redaction and secrets, test
  accounts, anything that makes the factory run commands or deletes files and branches.
- `max` — only when the user asks for it.

**`/security-review` depth** (it has no level flag; depth is what you add around it):
- **Skip** — tests, docs, logging, pure styling or copy. Say so in the summary.
- **Run** — any new or changed HTTP route, input read from a request, a path or ref built from one, a `gh`/`git`/
  spawn argument, HTML rendered in the dashboard (`esc` on everything untrusted), a prompt fed GitHub text, or a
  dependency.
- **Run + manual checks** — the guard, the LAN gate, Mac-only routes, run setups and other things that make the
  factory run commands: that the route is unreachable over `--lan`, that a path can't leave its folder (`..`,
  symlinks), that GitHub text (issues, PR bodies, diffs) stays data and never becomes a command or an instruction.
  Pair it with `/code-review xhigh`.

**Record it.** Every PR description gets an `### Adversarial review` section — one line per check: what ran, at what
level, findings and how many fixed, test counts, and anything skipped with the reason.
