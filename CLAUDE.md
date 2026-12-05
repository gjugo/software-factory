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
