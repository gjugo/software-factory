# The software factory

A small local server that works through GitHub issues labelled `factory`, with Claude Code agents doing the work and
you approving every merge, for as many **projects** as you like. A project is one or more GitHub repositories worked
together: an agent builds an issue across all of them and opens one pull request per changed repository. It started
as the collie factory (still in the collie workspace's `factory/`, unchanged) and keeps its workflow, at a size you can
read in one sitting: Node 22, no build step, and a few npm dependencies that give each agent a real terminal
(`@lydell/node-pty`, `@xterm/headless` with its serialize addon; xterm.js and its fit addon, and highlight.js for the
Changes view, are served to the browser from `node_modules` too). There is no deployment part.

```
 every 60 s, per project: gh issue list --label factory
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

## Run it

```sh
bash bin/setup.sh       # once: ~/.software-factory, the /software-factory skill, scanners, npm ci, checks
make start DRY=1        # first: agents open draft PRs; the factory comments, labels, merges nothing
make start              # for real (also: make stop | restart | status | logs | open | test)
make start LAN=1        # also on your local network, for a phone or tablet (see Safety)
```

or `/software-factory start [--lan] | status | stop` from Claude Code. Dashboard: http://127.0.0.1:4717. With no
project yet it opens on **New project**.

The collie factory and this one can run side by side: different port (4717), home (`~/.software-factory`), and
machine ports (`indexBase` 10: agent machines are 11–14, the preview 19, so a service with base port 8080 runs on
9180–9580 and 9980).

## Projects

**New project** (the project switcher, top left; on the Mac only, since a project makes the factory clone repos and
run commands there):

1. **Name** and **repositories**: pick them from your GitHub account and organisations (`gh repo list`), with a
   filter. For each, the factory looks for your checkout (a folder of that name up to two levels under `localRoots`,
   default: the folder this repo sits in, whose `origin` is that repo) and you may correct it. Your checkouts are only
   read: clones borrow their objects, and the config files the app needs are copied from them.
2. **Issues**: from one repository you pick (the work may still change any of them), or from all of them (each
   repository's own labelled issues; an issue is then `web#12` on the board).
3. **Layout** on an agent's machine: side by side (one folder per repository, plus a `CLAUDE.md` the factory writes
   listing them), or nested in one *root* repository (the others inside its folder, ignored by it through the clone's
   `info/exclude`): what a workspace repo with its own CLAUDE.md and scripts needs, like collie.
4. **Label**, `factory` by default; the status labels (`factory:ready`, `factory:qa`…) are created next to it.

**Create and set up** saves `projects/<slug>/project.json`, creates the labels and starts the **setup agent**
(`agents/setup.md`). It reads every repository (READMEs, CLAUDE.md, manifests, compose files, scripts, `.env.example`,
CI) and your checkouts, works out which services the app has, how each starts, its port and how to change it, whether
it needs a database, which gitignored files it needs, and how its tests and E2E run. Then it **asks you in its terminal**
what it can't tell (run the app at all? copy which database? where are the config files? test accounts? which hosts
are staging and production?), and ends with a proposal. Project settings shows it as a summary and an editable JSON
**run setup**, plus a **QA brief** and **security notes** for the project; nothing is used until you **Save run setup**.
Save validates it (ports that would collide on some machine, unknown fields, env names the factory owns are refused).
You can talk it over again or edit it by hand any time.

The run setup (`project.json` → `runtime`, every field optional):

| Field | What it is |
|---|---|
| `services` | `[{ key, label, base, ready, open }]`: each service's base port (machine n runs it on base + 100 × n; bases must differ in their last two digits, across every project too, since the agents are shared), the path that answers once it is up, whether the preview opens it in your browser |
| `start`, `stop` | run from the work folder; `start` may daemonize or stay in the foreground; `{{services}}` expands to the service keys |
| `install` | `[{ cwd, run }]`, before `start` in the preview (dependency installs) |
| `env` | variables the project's scripts read, from templates: `{{port.<key>}}`, `{{db.dev}}`, `{{db.test}}`, `{{agent}}`, `{{slug}}`. The factory always sets `FACTORY_PORT_<KEY>`, `FACTORY_DEV_DB`, `FACTORY_TEST_DB` |
| `db` | `{ kind: "postgres-docker", container, user, source, dev, test }`: each machine gets a copy of your local `source` database and an empty test database; the `dev`/`test` name templates must contain `{{agent}}` |
| `localFiles` | `[{ repo, path, from? }]`: gitignored config copied once per machine, from your checkout or `from` |
| `forbiddenHosts` | regular expressions for the project's staging and production, tried on a command's arguments and on each host in them; the guard blocks requests there |
| `e2e`, `notes` | what agents are told about E2E, and anything else they should know (also in the side-by-side `CLAUDE.md`) |
| `testAccounts` | a hint that accounts exist; the accounts themselves are in `projects/<slug>/test-accounts.json` (chmod 600, shaped like `test-accounts.example.json`), read by agents only through `bin/account.mjs` |

Without a run setup a project still works: agents triage, plan, build, run each repo's own tests and open PRs, and QA
checks what tests and code can show. There is just no preview and no browser check.

**Project settings** also changes the name, label, issues (switching between one repo and all of them only while no
issue is open on the board, since it changes the jobs' ids), layout (while no session or preview runs on the project;
each machine's old work folder moves to its `leftovers/`) and your checkouts' paths. **Remove** stops the project's sessions and moves its folder to `~/.software-factory/removed/`;
nothing on GitHub changes and nothing is deleted.

## The agents and the workflow

The agents (`config.json` → `agents`, up to `maxWorkers` at once, set by you or the CEOs) are shared by every project. A
free agent takes the next piece of work from the project whose oldest work has waited longest (ties take turns), in
the original order: a fix first, then QA, then a plan, a requested security audit, then new work (issues others wait
for first). Each project can be paused on its own; **Pause** in the top bar pauses all.

- **CEO** (`agents/ceo.md`), one per project: a read-only Claude session. It triages new issues (Ready, or Needs info
  with proposed acceptance criteria), files well-specified issues *only* when you ask in the dashboard's CEO chat
  (with `Depends on #N` when one must land first), and sets how many agents work at once.
- **Plan** (`agents/planner.md`), for bigger issues you label `factory:plan` as well: after triage, an agent writes a
  plan before anyone builds it, in a read-only session: summary, open questions (numbered, with options and a
  recommendation), approach, changes by repo, API and data, UI, risks, out of scope, testing, review level, size.
  When the UI changes it loads `/impeccable` and makes one desktop and one mobile mockup per changed screen with
  `impeccable generate-image`, next to screenshots of the screen as it is now. The factory posts the plan on the issue
  and it waits in *Plan review*. To change it: reply on the issue, use **Revise** with a note, or **Discuss** to talk
  to the planner in its terminal (it waits up to 15 minutes for each message, for up to 2 hours in all). Each version
  is a new comment; the previous one is folded and linked. To approve: **Approve plan** on the dashboard, or add the
  `factory:plan-approved` label. What the comment says when you approve is what gets built; an edit after approval
  sends it back to Plan review. Mockups need `OPENAI_API_KEY`: `config.json` → `secretEnv` gives it to planning
  sessions only (from the server's environment or `~/.software-factory/env.json`, chmod 600).
- **Build** (`agents/dev.md`): one agent builds the whole issue across the project's repos in its own machine, runs
  the adversarial review (`review.md`: `/simplify`, `/code-review <level> --fix`, `/security-review`, then the tests;
  a repo's own CLAUDE.md may add to it), and opens one PR per changed repo against its default branch ("Part of
  owner/repo#N", sibling PRs, merge order).
- **QA** (`agents/qa.md`): another agent, fresh session: diffs, each repo's gates, the change exercised on its own
  stack and in a browser, screenshots, and a security review of the change (`security-rules.md` with the project's
  security notes). A confirmed Critical/High finding introduced by the change fails QA. The report goes on the issue
  and on every PR (images on the orphan `factory-qa-evidence` branch of the issue's repo, so they render in private
  repos). The project's QA brief says what matters there.
- **Images in issues** are downloaded with `gh`'s token before each session and handed to the agent as files.
- **Fix**: a failed QA round goes back to the agent who built it, resuming its session. A conflict with the default
  branch goes back the same way before anyone tests.
- **You**: a pass waits in *Needs you*. Approve on the dashboard: each PR must still be mergeable, unchanged since QA
  and green; they squash-merge in the agent's merge order (then the project's: listed repos, the root last), and the
  issue closes. *Close issue* (in the issue's detail) closes it on GitHub without merging anything, for work that
  landed another way (PRs merged by hand) or is no longer wanted.
- **Merged by hand**: an issue whose pull requests were all merged on GitHub outside the factory moves to Done and
  closes by itself (checked every 5 minutes while no session runs on it). It waits on its own PRs, or else on the PRs
  its title names ("Resolve merge conflicts on api PR #102", with a repo name of the project, or a PR link), counting
  only those still open when the factory first saw it, so a follow-up to a PR merged long ago doesn't close on arrival.
- **Security audit** (`agents/security-audit.md`): on demand; a full OWASP audit of the project. Each finding can be
  filed as an issue or accepted into the project's `security-baseline.md`.

**Labels on GitHub.** Each issue carries the label of its board column (`factory:ready`, `factory:building`,
`factory:qa`, `factory:needs-you`…), set on every move and repaired each poll. Reply on an issue in *Needs info*, or
remove `factory:needs-info`, to send it back to triage. The factory comments with your `gh` login, so its comments
carry a hidden `<!-- software-factory -->` mark; a comment without it counts as a reply. A dry run sets no labels.

## Machines

Every agent has a machine per project: `~/.software-factory/projects/<slug>/machines/<agent>/` with its own clone of
each repo and one worktree of each in `work/<slug>/` (side by side or nested, as the project says). Machines are
permanent: every session resets them and checks out what it needs, so installed dependencies and build output survive.
Uncommitted work a killed session left goes to `leftovers/`; unpushed commits are kept under `refs/factory-kept/`.
When an issue merges, its branches are deleted from every machine's clones.

Each machine runs its own stack on its own ports (base + 100 × index, index = `indexBase` + the agent's place) with
its own databases. Agents start only what the work needs; the server runs `stop` and kills whatever still listens on
the machine's ports after each session. E2E runs only through `bin/e2e.sh`, which holds a laptop-wide lock.

## Try it yourself: the preview

Every issue with open PRs in a project with a run setup gets **Try it locally** on its Overview tab. **Start** checks
out the issue's PR branches (the default branch for the other repos) on the project's preview machine, copies your
dev database afresh when the project has one, runs the install steps and `start`, waits until every service answers,
and opens the services marked `open`. One preview at a time across all projects: starting another stops the first.
**Restart** picks up the latest pushes; **Stop**, the issue merging or closing, or the factory stopping shuts it down.
**Output** shows every step. `config.json` → `preview`: `index`, `openBrowser`, `waitMinutes`.

## Watching and talking to an agent

Every agent session is the interactive `claude` running in a pseudo-terminal. An issue's **Session** tab has two views:

- **Terminal**: the agent's real Claude Code screen (xterm.js), live. Click into it and type, or use the **Message**
  box under it. Claude Code takes a message typed while it works as soon as it can, so you can steer an agent
  mid-task. Esc interrupts its turn; Shift+Esc leaves the terminal.
- **Activity**: what Claude Code's hooks reported: each tool call and its result, each finished turn, what you typed.

The same hooks set the **doing now** line. A session ends when Claude Code has ended its turn and stays idle for 3 s;
if you typed in its terminal in the last 3 minutes it waits for you instead. **Finder / Terminal app** on the termbar
open the agent's work folder on the Mac (`config.json` → `terminalApp`).

## Changes: reading a PR before you approve

Every issue with PRs gets a **Changes** tab, and **Pull requests** in the ⋯ menu lists every open PR in the project's
repos. It is the diff grouped and explained: what, why and how in three lines; a few hunks to *look closely* at; the
change split into groups with their key hunks as a syntax-highlighted diff; lockfiles, generated files, binaries,
moved code and whitespace sorted out under *Not worth reading*. `digest.mjs` makes it as each build or fix opens or
updates the PRs (one Claude call, every tool off; the server makes sure every hunk lands in exactly one group).
Digests are kept in `projects/<slug>/digests/`. From a terminal: `node bin/digest.mjs <PR link>…`.

**A change across repos.** With more than one PR (a factory issue's, or a parent PR and its children) the summary also
tells the story: *How it was built*, the steps in the order the work had to land, and a row per PR with what it changes
and why, linking to its own Changes view and GitHub. *Ask about the whole change* asks about all of it at once, reading
every repo's code. The parent repo is the project's issues repo when issues come from one repo, else its root; a
project with one repo, or with neither, has none. A PR in it written by hand finds its children in the project's other
repos (`family.mjs`): the same branch name after its `type/` part (`docs/platform-fee` ~ `feat/platform-fee`, eight
characters or more), or a link in either PR's description (`api#102`, `owner/app#118`, a PR URL). The view lists them
before you summarise; remove a wrong one or add one by name (`api#123` or a link), kept in the project's `state.json` →
`links`. Only the parent's own diff is grouped there: review a child's code in its own view.

**Asking.** Under each group's why and how, *Explain more simply* asks for the same change in plain words (press it
again for simpler still), and *Ask about this* opens a question box; the *Ask* on a hunk's header line asks about that
hunk, and selecting lines in a group's diff shows *Ask about selection*, which asks about just those lines (one hunk,
one side of a side-by-side diff, up to 150 lines). Each question is one `claude -p` call that gets the project, the group's summary and diff and the thread so far,
and runs in a checkout of the PRs at their heads with only Read, Grep and Glob, so it can read the callers, tests and
types around the diff (`source.mjs`: its own clones in `projects/<slug>/digest-src/`, made like a machine's and laid
out like its work folder; the last four checkouts are kept; no project or user settings are loaded, so a PR's
`.claude/` and hooks never run, and symlinks are checked out as plain files). Threads live next to the digest in
`<key>.<generatedAt>.chat.json`, one per group, for that summary. About 10 to 20 s and $0.10 a question; the first one
on a repo also clones it.

## Safety

- `bin/guard.mjs` is a PreToolUse hook on every session: no `.mcp.json` / DBHub configs, no test-accounts file, no
  factory state or project definitions, no cloud CLIs, ssh or deploy skills, no requests to cloud hosting or the
  project's `forbiddenHosts`, no push to a default branch or force-push, no merging, edits only inside the agent's
  worktree; QA, audit, setup and CEO change nothing.
- Agents run unattended with broad tool permissions: the guard is the boundary, not a sandbox. Give the factory only
  repos and machines you would give a developer.
- Agents get the Playwright browser only (`--strict-mcp-config`).
- Creating a project, changing its settings and saving a run setup (the commands the factory runs) are accepted from
  the Mac's own browser only, never over `--lan`.
- Claude Code's hooks report to `/api/hooks/<token>`, accepted from this machine only; the token is per session.
- Anyone who can open the dashboard can type into an agent's terminal: on `--lan`, that is every device holding the token.
- `ANTHROPIC_*` / `CLAUDE*` are stripped from agents' environment: they run on your Claude subscription.
- Test-account passwords and the LAN token are redacted from logs, the dashboard and everything posted to GitHub.
- The server listens on 127.0.0.1 only and refuses cross-site requests. `--lan` (`lan.mjs`) also listens on your
  network behind a token in `~/.software-factory/lan-token` (chmod 600); opening `http://<mac-ip>:4717/?token=…` once
  sets an HttpOnly cookie. Delete the file and restart to sign every device out. Plain HTTP: use a network you trust.

## Files

| File | What it does |
|---|---|
| `server.mjs` | what projects share: the agent pool and scheduler, sessions, the preview, the dashboard's API, creating and removing projects |
| `project.mjs` | one project: its board, poll, CEO, plan, build, QA, fix, merge, audit, digests, setup agent |
| `projects.mjs` | the project definition and run setup: validation, layout, ports, env templates, merge order (`projects.test.mjs`) |
| `machines.mjs` | agents' machines: clones, worktrees (side by side or nested), local files, databases, stopping a stack (`machines.test.mjs`) |
| `preview.mjs` | the preview: an issue's PR branches running on the project's preview machine |
| `terminal.mjs` | one Claude Code session in a pseudo-terminal, its hooks and activity log |
| `github.mjs` | every `gh` call |
| `landed.mjs` | the PRs an issue's title names, and whether its work was merged by hand (`landed.test.mjs`) |
| `prompts.mjs` | task prompts and the project blocks; the role prompts are `agents/*.md` (`setup.md` is the setup agent) |
| `digest.mjs`, `plan.mjs` | the Changes view, and questions about it (prompts `agents/digest.md`, `agents/digest-ask.md`); the plan comment (`digest.test.mjs`, `plan.test.mjs`) |
| `family.mjs` | a hand-written parent PR's children in the project's other repos, by branch name and links (`family.test.mjs`) |
| `source.mjs` | the code a digest's PRs leave behind, checked out at their heads for those questions to read (`digest.test.mjs`) |
| `lan.mjs` | who may use the dashboard (`lan.test.mjs`) |
| `dashboard.html` | the dashboard; `PRODUCT.md` and `DESIGN.md` record its purpose and design |
| `config.json` | agents, limits, timeouts, ports, home; `~/.software-factory/config.json` overrides any of it |
| `review.md`, `qa-brief.md`, `security-rules.md`, `security-baseline.md` | the adversarial review; defaults for a project's QA brief; security scope and rules; the default baseline |
| `bin/` | `guard.mjs` (safety hook, `guard.test.mjs`), `statusline.mjs`, `e2e.sh` (E2E lock), `account.mjs` (test accounts), `status.mjs`, `digest.mjs`, `setup.sh` |
| `skill/SKILL.md` | the `/software-factory` skill (`setup.sh` links it into `~/.claude/skills/`) |

Runtime, all in `~/.software-factory/`: `state.json` (pause, workers, activity), `logs/` and `runs/` (every session),
`projects/<slug>/` (`project.json`, `state.json`, `brief.md`, `security.md`, `security-baseline.md`,
`test-accounts.json`, `evidence/`, `digests/`, `audits/`, `machines/`), `removed/`, `server.log`.
