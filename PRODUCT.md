# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One person: the owner of the projects the factory works on, who hands GitHub issues to it and approves what it
produces. They check in between other work rather than watching all day, on the Mac at http://127.0.0.1:4717 or
from a phone or tablet on the local network (`--lan`). The job on each visit: see what needs a decision, in which
project, make it (approve and merge, send back with a note, answer a needs-info question, retry), and leave.
Following a live agent session is occasional and done to diagnose something. Setting up a new project is rare and
done at the Mac.

## Product Purpose

The software factory is a local server that works through GitHub issues labelled `factory` with Claude Code agents,
for several projects, each one or more GitHub repositories. Per project, the CEO triages and plans, an agent builds
across the project's repositories, a fresh agent runs QA (gates, browser, security review), and a passing issue waits
for the owner to approve the merge. A setup agent works out, with the owner, how each project runs on an agent's
machine. The dashboard is the factory's only control surface. Success: the owner can tell in seconds whether anything
needs them in any project, act on it with confidence, and trust that nothing merges without them.

## Operating Context

- Projects: a switcher at the top left with each project's needs-you count; New project (pick GitHub repositories,
  issues from one or all, side by side or nested layout); Project settings (the run setup proposed by the setup agent
  in a live terminal, reviewed as a summary and editable JSON, plus the QA brief and security notes).
- Pipeline states per project: Inbox, Needs info, Planning, Plan review, Ready, Blocked, Building, QA, Fixing, Needs
  you, Merged (also mirrored as `factory:*` labels on GitHub). Plan review is a decision like Needs you.
- Agents: ana, bruno, cara, dino, shared by all projects (each with a machine per project and its own ports), plus a
  read-only CEO per project; 1 to `maxWorkers` work at once.
- Per issue: PRs per repo, QA rounds with acceptance criteria, problems, security findings and screenshots, a local
  preview of the PR branches (when the project has a run setup), sessions with a live, typable terminal and an
  activity log, and what each agent is doing right now.
- Global: pause/resume (all projects, or one), poll GitHub now, worker count, on-demand security audit per project,
  CEO chat per project, activity log, Claude usage cost, dry-run mode, E2E lock.

## Capabilities and Constraints

- `dashboard.html` is a single self-contained file served by `server.mjs` (Node 22, no
  build step); state arrives over Server-Sent Events (`/api/events`), sessions stream from `/api/runs/:id/stream`.
- Every mutation is a POST with the `x-factory` header; the server refuses cross-site requests.
- Phone and tablet use over `--lan` must reach full parity with the desktop, including terminals and audits.
- Passwords and the LAN token are redacted server-side; the dashboard must never surface them.

## Product Principles

1. What needs the owner comes first; everything else is context.
2. Nothing merges without an explicit, informed approval; the evidence for it sits next to the button.
3. Show the factory's real state plainly, including failures and cost; no decorative status.
4. Readable in one sitting: the dashboard stays one file anyone can follow.
