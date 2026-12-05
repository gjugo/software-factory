# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One person: the owner of the collie workspace, who hands GitHub issues to the factory and approves what it
produces. They check in between other work rather than watching all day, on the Mac at
http://127.0.0.1:4617 or from a phone or tablet on the local network (`--lan`). The job on each visit: see what
needs a decision, make it (approve and merge, send back with a note, answer a needs-info question, retry), and
leave. Following a live agent session is occasional and done to diagnose something.

## Product Purpose

The collie factory is a local server that works through eon-ideas/collie issues labelled `factory` with Claude
Code agents: the CEO triages and plans, an agent builds across collie-api, collie-ui and collie-admin, a fresh agent
runs QA (gates, browser, security review), and a passing issue waits for the owner to approve the merge. The
dashboard is the factory's only control surface. Success: the owner can tell in seconds whether anything needs
them, act on it with confidence, and trust that nothing merges without them.

## Operating Context

- Pipeline states: Inbox, Needs info, Planning, Plan review, Ready, Blocked, Building, QA, Fixing, Needs you,
  Merged (also mirrored as `factory:*` labels on GitHub). Plan review is a decision like Needs you: the plan, its
  mockups and its open questions sit next to Approve plan.
- Agents: ana, bruno, cara, dino (each with its own machine and ports) plus the read-only CEO; 1 to `maxWorkers` work
  at once.
- Per issue: PRs per repo, QA rounds with acceptance criteria, problems, security findings and screenshots, a local
  preview of the PR branches, sessions with a live, typable terminal (the real Claude Code screen) and an activity log
  from its hooks, and what each agent is doing right now.
- Releases: per service (collie-api, collie-ui, collie-admin), what staging and production run, drift between the
  deploy record and Cloud Run, the merged changes not yet deployed or promoted, deploy main to staging, promote or roll
  back production (typed confirmation), live deploy steps, and the Google Cloud sign-in (browser on the Mac, pasted
  code on a phone). A failed or unknown deploy, drift, or an expired sign-in counts as something that needs the owner.
- Global: pause/resume, poll GitHub now, worker count, on-demand security audit with findings to file or accept, CEO
  chat, activity log, Claude usage cost, dry-run mode, E2E lock.

## Capabilities and Constraints

- `factory/dashboard.html` is a single self-contained file served by `server.mjs` (Node 22, no
  build step); state arrives over Server-Sent Events (`/api/events`), sessions stream from `/api/runs/:id/stream`.
- Every mutation is a POST with the `x-factory` header; the server refuses cross-site requests.
- Phone and tablet use over `--lan` must reach full parity with the desktop, including terminals and audits.
- Passwords and the LAN token are redacted server-side; the dashboard must never surface them.

## Product Principles

1. What needs the owner comes first; everything else is context.
2. Nothing merges without an explicit, informed approval; the evidence for it sits next to the button.
3. Show the factory's real state plainly, including failures and cost; no decorative status.
4. Readable in one sitting: the dashboard stays one file anyone can follow.
