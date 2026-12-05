# The collie factory

A small local server that works through the GitHub issues of **eon-ideas/collie** labelled `factory`, with Claude Code
agents doing the work and you approving every merge. It follows the original factory's workflow (`~/Projects/factory`)
at a size you can read in one sitting: Node 22, no build step, and a few npm dependencies that give each agent a real
terminal (`@lydell/node-pty`, `@xterm/headless` with its serialize addon; xterm.js and its fit addon, and highlight.js
for the Changes view, are served to the browser from `node_modules` too). `setup.sh` runs `npm ci` in `factory/` (versions pinned in `package-lock.json`).

```
 every 60 s: gh issue list --label factory
        │
        ▼
     Inbox ──CEO──► Ready ──build──► QA ──pass──► Needs you ──approve──► Merged (PRs merged in order, issue closed)
        │            │ ▲               │
        │   Blocked ◄┘ │               └─fail──► Fixing ──► QA …   (back to the agent who built it, ≤ 3 rounds)
        ├──► Needs info (the CEO's comment asks for what's missing)
        └──► Planning ──► Plan review ──approve──► Ready     (only issues labelled factory:plan)
                ▲              │
                └──reply/revise/discuss──┘
```

- **CEO** (`agents/ceo.md`): a read-only Claude session. It triages new issues (Ready, or Needs info
  with proposed acceptance criteria), files well-specified issues *only* when you ask in the dashboard's CEO chat
  (with `Depends on #N` when one must land first), and sets how many agents work at once (1 to `maxWorkers`).
- **Plan** (`agents/planner.md`), for bigger issues you label `factory:plan` as well: after triage, an agent writes a
  plan before anyone builds it, in a read-only session on main: summary, open questions (numbered, with options and a
  recommendation), approach, changes by repo, API and data, UI, risks, out of scope, testing, review level, size.
  When the UI changes it loads `/impeccable` and makes one desktop and one mobile mockup per changed screen with
  `impeccable generate-image`, next to screenshots of the screen as it is now. The factory posts the plan on the issue
  (images on the evidence branch, like QA's) and it waits in *Plan review*. To change it: reply on the issue, use
  **Revise** with a note, or **Discuss** to talk to the planner in its terminal (it waits up to 15 minutes for each
  message, for up to 2 hours in all, and posts the new version when you say it's settled). Each version is a new comment; the previous one is
  folded and linked. To approve: **Approve plan** on the dashboard, or add the `factory:plan-approved` label (the
  factory takes it off again). You may edit the plan comment on GitHub first: what it says when you approve is what
  gets built, and an edit after approval sends it back to Plan review. The builder gets the approved plan and its
  images, and lists any *Deviations from the approved plan* in its PRs; QA checks the change against the plan.
  Mockups need `OPENAI_API_KEY`: `config.json` → `secretEnv` gives it to planning sessions only (from the server's
  environment, which the `/factory` skill's session has, or from `~/.collie-factory/env.json`, chmod 600); every other
  session has it taken out. Without it, the plan describes the layout in words.
- **Build** (`agents/dev.md`): one agent builds the whole issue, across collie-api, collie-ui and collie-admin, in
  its own machine, runs the adversarial review (`/simplify`, `/code-review <level> --fix`, `/security-review`, then the
  tests; see the workspace `CLAUDE.md`), and opens one PR per changed repo ("Part of eon-ideas/collie#N", sibling PRs,
  merge order). Its review summary goes in each PR body and in the QA comment on the issue.
- **QA** (`agents/qa.md`): another agent, fresh session: diffs, each repo's gates, the change exercised on its own
  stack and in a browser, screenshots, and a security review of the change (`security-rules.md`). A confirmed
  Critical/High finding introduced by the change fails QA. The report, with screenshots, goes on the issue and on
  every PR (the images live on the orphan `factory-qa-evidence` branch of eon-ideas/collie, so they render in private
  repos).
- **Images in issues**: screenshots or mockups pasted into an issue only open with a GitHub login, so before each
  session the server downloads them with `gh`'s token into the run's folder and tells the agent (CEO, developer, QA)
  where they are.
- **Fix**: a failed QA round goes back to the agent who built it, resuming its session (anyone else when that agent
  is busy). A conflict with main goes back the same way before anyone tests.
- **You**: a pass waits in *Needs you*. Approve on the dashboard: each PR must still be mergeable, unchanged since QA
  and green; they merge (squash) in the agent's merge order, and the issue closes. You can also send back with a
  note, retry QA, or stop a session.
- **Security audit** (`agents/security-audit.md`): on demand from the dashboard; a full OWASP audit of main. Each
  finding can be filed as an issue (optionally for the factory) or accepted into `security-baseline.md`.

## Run it

```sh
bash factory/bin/setup.sh          # once: ~/.collie-factory, test accounts, the /factory skill, scanners, checks
node factory/server.mjs --dry-run  # first: agents open draft PRs; the factory comments, labels, merges nothing
node factory/server.mjs            # for real
node factory/server.mjs --lan      # also on your local network, for a phone or tablet (see Safety)
```

or `/factory start [--lan] | status | stop` from a Claude Code session at the collie root, or `make start [DRY=1] [LAN=1] | stop |
restart | status | logs | open` in `factory/` from a terminal (start checks `gh` and `gcloud` sign-in first). Dashboard: http://127.0.0.1:4617.
Label an issue `factory` to hand it over. When the factory asks for more information (`factory:needs-info`), reply on
the issue: the next poll sends it back to triage, and every agent reads the issue's comments along with its body.
Removing `factory:needs-info` by hand does the same. The factory comments with your `gh` login, so its own comments
carry a hidden `<!-- collie-factory -->` mark; a comment without it counts as a reply.

**Status on GitHub.** Each issue also carries the label of its board column, so its progress shows on GitHub:
`factory:ready`, `factory:blocked`, `factory:building`, `factory:qa`, `factory:fixing`, `factory:needs-info`,
`factory:needs-you`. An issue waiting for triage has only `factory`; a merged or closed one loses its status label.
The factory owns these labels: it sets one on every move and, each poll, puts back whatever drifted (a failed edit, a
restart, a hand edit). The one you may change is `factory:needs-info`, by removing it (or by replying). A dry run sets no labels.

**Before the first real run, merge this branch:** agents' machines check out `origin/main` of collie, and they need
this branch's `scripts/dev.sh` (ports from the environment). collie-admin needs its `E2E_PORT` change too.

## Machines

Like the original, every agent has a machine: `~/.collie-factory/machines/<name>/` with its own clone of each repo
and one worktree of each, nested like your collie root (`work/collie/collie-api/…`), so the workspace CLAUDE.md,
`../collie-api` paths and `scripts/dev.sh` work unchanged. Your own checkouts are only read (the remote URL, your
gitignored `.env.local` / `application.properties` / service account, copied once per machine).

| | API | storefront | admin | dev database | test database |
|---|---|---|---|---|---|
| you | 8080 | 3000 | 3001 | eservices | eservices-test |
| machine 1 (ana) | 8180 | 3100 | 3101 | collie_ana (copy of yours) | eservices-test-ana |
| machine 2 (bruno) | 8280 | 3200 | 3201 | collie_bruno | eservices-test-bruno |

Machines and their worktrees are permanent: every session resets them and checks out what it needs, so installed
dependencies and build output survive between jobs. When an issue merges, its branches (`factory/issue-N-…` and QA's
`qa/factory/issue-N-…`) are deleted from every machine's clones; a machine that is busy at that moment is cleaned
before its next session.

Agents start only what the work needs (`./scripts/dev.sh start api ui`, …); the server stops whatever is left after
each session. E2E runs only through `bin/e2e.sh`, which holds a laptop-wide lock: one E2E run at a time.

## Try it yourself: the preview

Every issue with open PRs gets a **Try it locally** section on its Overview tab in the dashboard. **Start** runs the issue's
PR branches (main for the repos it doesn't change) on a machine kept for you, `~/.collie-factory/machines/preview/`,
with its own database, `collie_preview`, and opens the storefront and admin in your browser once the api, storefront
and admin all answer. Every Start (and Restart) copies your dev database afresh, so nothing one preview created or
migrated carries over to the next. Log in with your own local accounts: the database is a copy of yours.

| | API | storefront | admin |
|---|---|---|---|
| preview | 8980 | 3900 | 3901 |

- One preview at a time: starting another issue's stops the first. **Restart** picks up the developer's latest pushes.
- **Stop**, the issue merging or closing, or the factory stopping shuts it down. Agents keep working meanwhile: the
  preview has its own machine and ports.
- **Output** shows the checkout, `pnpm install` and `scripts/dev.sh` in the terminal; each service's own log is in
  the preview machine's `.dev/logs/`. A first start clones the repos and builds everything, so it takes a few minutes.
- `config.json` → `preview`: `index` (ports 8080/3000/3001 + 100 × index), `openBrowser`, `waitMinutes`.

## Watching and talking to an agent

Every agent session is the interactive `claude` running in a pseudo-terminal, as in the original factory. An issue's
**Session** tab has two views:

- **Terminal**: the agent's real Claude Code screen (xterm.js), live. Click into it and type, or use the **Message**
  box under it, which sends your text as one message (Shift+Enter for a new line). Claude Code takes a message typed
  while it works as soon as it can, so you can steer an agent mid-task. Esc interrupts its turn (the dashboard asks
  the first time); Shift+Esc leaves the terminal. Your terminal size is the agent's: a phone and the Mac watching at
  once share the last one set. A finished session's terminal stays readable (not typable) until the factory restarts.
- **Activity**: what Claude Code's hooks reported (`terminal.mjs`, `hookSettings`): each tool call and its result,
  each finished turn, what you typed, failures. This log is kept on disk (`logs/`).

The same hooks set the **doing now** line (the current tool call, "Thinking", or an amber "waiting" when it needs you)
on the issue's row, its detail header, the termbar and the agent's tooltip in the agent strip.

A session ends when Claude Code has ended its turn and stays idle for 3 s. If you typed in its terminal in the last
3 minutes it waits for you instead (the line says "Waiting for you in the terminal"), so a question from the agent can
be answered. If you talk to an agent after it printed its JSON report, the factory still uses that report.

**Finder / Terminal app** on the termbar open the agent's machine (`~/.collie-factory/machines/<agent>/work/collie`) on
the Mac: in Finder, and in Terminal (`config.json` → `terminalApp`, e.g. `"Warp"`; Linux and Windows use their own
file manager and terminal). They only show in the Mac's own browser, since the folder is there.

## Changes: reading a PR before you approve

Every issue with PRs gets a **Changes** tab, and **Pull requests** in the ⋯ menu lists every open PR in the four
repos, the ones written by hand too (paste a link to open any other). It is the diff, grouped and explained: what the
change delivers, why and how in three lines; a few hunks to *look closely* at (authorization, money, migrations…);
then the change split into groups ("Requests admin API", "Throttle windows", "Tests for the purge"), each with its
why and how, its files, and its key hunks as a syntax-highlighted before/after diff (unified or split, more context on demand, a
link to the same lines on GitHub). The rest of each group is folded; lockfiles, generated files, binaries, moved code and
whitespace-only changes are sorted out in code and folded under *Not worth reading*. Tick a group *reviewed* as you
go (kept in this browser, per pushed version and summary); on an issue that passed QA, Approve and merge waits at the end.

- **When.** The factory makes it as each build or fix opens or updates the PRs, next to QA, so it is ready by Needs
  you. A hand PR is summarised when you click *Summarise*. A push makes a new one; until it's ready the last one shows,
  marked as older.
- **How.** `digest.mjs` reads `gh pr diff` for every PR of the issue (one cross-repo digest), numbers every hunk,
  sorts out the noise, and asks Claude once (`claude -p`, every tool off, your subscription) to group the rest, given
  the issue, the approved plan, the developer's summary, assumptions and `decisions` (a field of the dev report), and
  the PR descriptions. The server, not the model, makes sure every hunk lands in exactly one group: what the model
  leaves out goes to *Other changes*. About 20 s and $0.20 for a small PR, a minute and $0.30 for a 140-file one.
- **Where.** `~/.collie-factory/digests/<key>.json`, keyed by the PRs' head commits. Nothing is posted to GitHub.
  `config.json` → `digest`: `model` (empty: `config.model`), `minutes` (timeout), `maxDiffChars` (beyond it the
  biggest files are sent as one-line stubs per hunk). From a terminal: `node factory/bin/digest.mjs <PR link>…`.

## Releases: what's live, and deploying it

**Releases** opens it: the badge in the agent strip, the ⋯ menu, or a queue row when something is wrong. There's one row
per service (collie-api, collie-ui, collie-admin) and a column each for staging, production and the demo. A cell shows:
- the version and commit it runs, when and by whom it was deployed
- the changes it doesn't have yet (main → staging, staging → production, staging → demo), from GitHub's compare, with
  their PRs. The collie-api demo cell also warns when that gap touches `src/main/resources/db/` or `…/demo/`: a new
  changelog fingerprint ends every live demo sandbox at startup (ADR-0023), so links must be issued again
- a **Drift** warning when the bucket's `latest.json` and the revision Cloud Run actually serves disagree

`release.mjs` is the automated twin of the nine `collie-*-deploy-*` skills; when a pipeline changes, change both.
- **Deploy main** (or *Deploy all to staging*) runs the build trigger on `main` and waits for `latest` to move in
  Artifact Registry. It checks the tag against the build log, deploys only a tag that `images describe` gives a digest
  for, and calls it live only when the revision carrying 100% of traffic runs that digest and the health path answers.
  It ends *Done* once the pipeline has also written its deploy record (`latest.json`), which happens about a minute
  later; the next service in a batch doesn't wait for that. A cell whose serving revision is newer than the record and
  under 5 minutes old says *Deploy record pending* rather than drift, whoever started the deploy. A cell names what Cloud Run serves from the version the pipeline
  stamps on the revision (Cloud Run itself names the image only by digest). An image that is ready while an earlier
  service deploys says *Waiting for collie-api*.
  Builds run in parallel; deploys go collie-api → collie-ui → collie-admin, and a failed collie-api stops the rest.
- **Promote staging** deploys the image staging runs to production or the demo. Nothing is rebuilt, and you type
  `promote` (production) or `demo` (demo) to confirm. The demo is its own project (`e-services-demo-collie`) but pulls
  the image from staging's registry; its triggers are `*-deploy-demo`, and its records live in
  `gs://e-services-demo-collie-build-metadata/deployments/demo/<Cloud Run service>/`. Promote collie-api first: the
  storefront pipeline refuses unless the demo API reports `demoMode: true`. collie-admin's production and demo triggers
  have failed with "Couldn't read commit"; then the factory submits the deploy config from a clean `git archive` of
  `origin/main`, never your working tree (as `collie-demo-deployer` for the demo).
- **Roll back…** picks an earlier version from that environment's history (`deployments/<env>/*.json`). In production
  and the demo it must be a version staging deployed.
- A poll that runs out of time ends **Unknown**, never live: check Cloud Run before deploying again. Jobs live in memory;
  a factory stopped mid-deploy leaves the Cloud Build running, and the next read shows where it landed.
  Logs: `~/.collie-factory/releases/<job>.log`. `--dry-run` reads but never deploys.

**Google Cloud sign-in.** gcloud is checked before every read and deploy, and nothing deploys while it is signed out.
When your Workspace session expires, gcloud calls fail with "Reauthentication failed"; the queue says so and offers
**Sign in**. On the Mac that runs `gcloud auth login` and the browser opens. On a phone or tablet it runs
`gcloud auth login --no-launch-browser`: the dashboard shows the Google link to that device only, you sign in there and
paste back the code Google shows. The token never leaves gcloud; the link and code are never logged.

## Safety

- `bin/guard.mjs` is a PreToolUse hook on every session (it runs alongside the factory's own approving hook, and its block wins): no digitalocean-infrastructure, no `.mcp.json` / DBHub
  configs, no cloud CLIs, ssh or deploy skills, no requests to staging or production, no push to main or force-push,
  no merging, no real SOLO fiscalization, edits only inside the agent's worktree; QA, audit and CEO change nothing.
- Agents get the Playwright browser only (`--strict-mcp-config`), no Stripe or database MCP servers.
- Claude Code's hooks report to `/api/hooks/<token>`, accepted from this machine only; the token is per session.
- Anyone who can open the dashboard can type into an agent's terminal: on `--lan`, that is every device holding the token.
- `ANTHROPIC_*` / `CLAUDE*` are stripped from agents' environment: they run on your Claude subscription.
- Test accounts stay in `~/.collie-factory/test-accounts.json`; agents use `bin/account.mjs`; passwords are redacted
  from logs, the dashboard and everything posted to GitHub.
- The server listens on 127.0.0.1 only and refuses cross-site requests: a request must come from a loopback address
  with a loopback `Host`.
- `--lan` (`lan.mjs`) also listens on your network. Other devices need a token, kept in `~/.collie-factory/lan-token`
  (chmod 600, created on the first `--lan` start, reused so a saved link keeps working; agents may not read it, and it
  is redacted like the passwords). Opening
  `http://<mac-ip>:4617/?token=…` once sets an HttpOnly cookie, and every later request must carry it. Delete the file
  and restart to sign every device out. The traffic is plain HTTP, so use it on a network you trust. Preview and agent
  stack links still point at `localhost`, so they only open on the Mac.
- Deploys run in the server process with your gcloud sign-in, never in an agent (the guard keeps blocking cloud CLIs
  and deploy skills there). Every device that can open the dashboard can deploy, production and the demo included,
  behind the typed `promote` / `demo`; deploys record `_TRIGGERED_BY=factory:<account>` (`factory-lan:` from a phone;
  `factory+` / `factory-lan+` on the demo, whose pipelines refuse a colon).

## Files

| File | What it does |
|---|---|
| `server.mjs` | state, the poll, the scheduler, the workflow above, the dashboard's API |
| `terminal.mjs` | one Claude Code session in a pseudo-terminal: the headless xterm mirror browsers attach to, the hooks that feed its activity log and "doing now" line, when it's done |
| `release.mjs` | Releases: what each environment runs (bucket record vs Cloud Run), what hasn't shipped, deploy / promote / roll back with digest and serving gates (`release.test.mjs`) |
| `gcloud-auth.mjs` | is gcloud signed in; signing in from the Mac's browser or a phone's pasted code (`gcloud-auth.test.mjs`) |
| `lan.mjs` | who may use the dashboard: this Mac, or with `--lan` a device holding the token (`node --test 'factory/*.test.mjs'`) |
| `machines.mjs` | agents' machines: clones, worktrees, ports, databases, stopping a stack |
| `preview.mjs` | the preview: an issue's PR branches running on your own machine, opened in your browser |
| `github.mjs` | every `gh` call |
| `prompts.mjs` | task prompts; the role prompts are `agents/*.md` |
| `digest.mjs` | the Changes view: PR diffs parsed into hunks, noise and moved code sorted out, one Claude call to group and explain, every hunk accounted for (`digest.test.mjs`; prompt in `agents/digest.md`; CLI `bin/digest.mjs`) |
| `plan.mjs` | the plan comment on the issue, reading your edits back from it, which images a plan may attach (`plan.test.mjs`) |
| `skill/SKILL.md` | the `/factory` skill (`setup.sh` links it as `.claude/skills/factory`) |
| `dashboard.html` | what needs you, the issue list and detail (QA, sessions with live terminals, preview), agents, CEO chat, activity, security audits; `PRODUCT.md` and `DESIGN.md` record its purpose and design |
| `config.json` | repos, label, limits, timeouts, ports base, database |
| `qa-brief.md`, `security-rules.md`, `security-baseline.md` | what QA checks on collie; security scope and rules; accepted risks |
| `bin/` | `guard.mjs` (safety hook), `statusline.mjs` (reports a session's cost), `e2e.sh` (E2E lock), `account.mjs` (test accounts), `setup.sh` |

Runtime, all in `~/.collie-factory/`: `state.json`, `logs/` (every session), `runs/` (prompts, settings,
screenshots, the issue's images), `evidence/` (QA screenshots and reports, plan versions and their images), `digests/`, `audits/`, `machines/`, `server.log`.
