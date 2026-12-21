# The software factory

**Label a GitHub issue, and Claude Code agents plan it, build it, test it and open the pull requests. You read what
changed and approve the merge.** A local Node server and one dashboard, for as many projects as you like, each one or
more GitHub repositories.

![The dashboard: what needs you at the top, agents at work on the left, an issue ready to approve](docs/screenshots/board.png)

## Why it exists

Claude Code can build a feature on its own. Doing that for every issue across several projects is a different job:
someone has to start each session, keep an eye on it, check the result, review the pull request and merge it, one
terminal at a time. The factory does the running and leaves the decisions to you.

- **Agents shouldn't need a babysitter.** Issues are picked up as they arrive, one agent per issue, each on its own
  copy of the repos with its own ports and databases, several at once. You check in when something needs you.
- **Nothing merges without you.** A different agent tests every change before you see it: tests, the app in a
  browser, a security review. Then it waits for your **Approve and merge**. A guard hook stops agents from pushing to
  the default branch, reaching production or cloud CLIs, and reading secrets.
- **A diff is the slow part of reviewing.** An agent's pull request can run to hundreds of lines. The Changes view
  explains it: what changed, why and how, the hunks worth a close look, and a question box for everything else.
- **Code you didn't write is code you don't know.** When agents write a good part of the code, you still need to
  understand it. The Code view and its walkthroughs teach you the codebase as a senior developer would.

It runs on your machine and your Claude subscription. Node 22, no build step, no deployment: you can read all of it
in one sitting. It grew out of the factory in the collie workspace and keeps its workflow, made to work for any project.

## What it does

### Agents work your GitHub issues

Every 60 seconds each project's issues labelled `factory` are read. A **CEO** agent triages them (or asks on the
issue for what's missing), a bigger issue gets a **plan** you approve first, a **developer** builds it across the
project's repos and opens one pull request per repo, and a fresh **QA** agent tests it. A failed round goes back to
the developer; a pass waits in **Needs you**. You can watch any agent's real terminal, type into it to steer it, and
try a change on your own machine with **Try it locally** before approving.

```
 every 60 s, per project: gh issue list --label factory
        │
        ▼
     Inbox ──CEO──► Ready ──build──► QA ──pass──► Needs you ──approve──► Merged (PRs merged in order, issue closed)
        │            │ ▲               │
        │   Blocked ◄┘ │               └─fail──► Fixing ──► QA …   (back to the agent who built it, ≤ 3 rounds)
        ├──► Needs info (the CEO's comment asks for what's missing)
        └──► Planning ──► Plan review ──approve──► Ready     (bigger issues: the CEO's call, or factory:plan)
                ▲              │   └──approve, 2+ phases──► In phases (one issue per phase; closes when all merged)
                └──reply/revise/discuss──┘                     │ together (the default): each phase lands on
                                                               │ factory/feature-N-… after its QA, then
                                                               └──all landed──► QA of the whole feature ──► Needs you ──approve──► Merged
```

### Review a pull request before you approve

The **Changes** tab is the diff grouped and explained: what, why and how in three lines, the few places to look
closely at, each group with its key hunks, and the noise (lockfiles, generated files, moved code) set aside. Ask
about a group, a hunk or a few selected lines, have it explained more simply, or draw a diagram of it. The answers
come from a read-only checkout of the PRs, so they can follow callers and tests outside the diff.

![The Changes view: what to look at closely, and the change in groups with why and how](docs/screenshots/changes.png)

### Explore the code

**Code** opens every repo of the project at its default branch, read-only, in Monaco (VS Code's editor). **Key
parts** marks the handful of functions that matter in a file and says what each does and why. Select lines to
**Ask** about them or **Teach me** the concept behind them, with links to the official docs. **Diagram** draws the
file's structure, dependencies, calls or a request's flow, and **Used in** lists who imports it.

![The Code view: a file with its key parts explained](docs/screenshots/code.png)

### Walkthroughs

A **walkthrough** is the tour a senior developer gives a newcomer: the map of the project, the life of a request,
the data model, sign-in and permissions, tests, deploy, and more, each offered only when the repo has that kind of
code. It plays step by step through folders, files and highlighted lines, with what to look for, the official docs
and tasks to try at the end. A project can add its own topics.

![A walkthrough step: the lines it is about highlighted, the mentor's notes beside them](docs/screenshots/tour.png)

<sub>Screenshots: the factory on its own repository. The board is sample data; the change summary, key parts and
walkthrough were written by Claude for this repo.</sub>

The rest of this README is the reference: how to run it, set up a project, and what each part does.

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
| `env` | variables the project's scripts read, from templates: `{{port.<key>}}`, `{{db.dev}}`, `{{db.test}}`, `{{db.port}}`, `{{agent}}`, `{{slug}}`. The factory always sets `FACTORY_PORT_<KEY>`, `FACTORY_DEV_DB`, `FACTORY_TEST_DB`, and `FACTORY_DB_PORT` with `db.port` |
| `db` | `{ kind: "postgres-docker", container, user, source, dev, test, port? }`: each machine gets a copy of your local `source` database and an empty test database; the `dev`/`test` name templates must contain `{{agent}}`. They are in your own `container`, unless `port` (a base port, e.g. 5432) gives each machine a Postgres of its own: container `sf-<slug>-<machine>-db`, made like yours (image, command, `POSTGRES_*`, roles; a source that needs a mounted config or password file can't be copied), on base + 100 × n of 127.0.0.1. Needed when the tests create anything a server shares (databases under fixed names, roles); the app and the tests must then take their port from `{{db.port}}` |
| `localFiles` | `[{ repo, path, from? }]`: gitignored config copied once per machine, from your checkout or `from` |
| `forbiddenHosts` | regular expressions for the project's staging and production, tried on a command's arguments and on each host in them; the guard blocks requests there |
| `gates` | `[{ repo, name, run, failed?, rerun?, cwd?, minutes?, late?, full? }]`: the tests the factory runs itself before QA (see QA below), each from its repo's folder (`cwd`: a subfolder), at most `minutes` (default 30); a command that asks nothing, exits non-zero on a failure and needs no running app. `failed` prints the tests that just failed, one per line and nothing else on stdout (names or paths with no spaces or commas; a path in the checkout is made relative to the gate's folder), and `rerun` runs only those, from `$FACTORY_FAILED_TESTS` (separated by spaces). They are trusted: `run` must clear old reports before anything can fail; `failed` must exit non-zero when `run` stopped before every test ran, or failed for anything but those tests (the whole gate then runs again); `rerun` must build what it needs (after a fix it runs before `run`, maybe on another machine), take each name literally (`[id]` is a pattern to the shell, unless `set -f`, and to some runners) and fail when a test it is given doesn't exist. `late: true`: unticked by default (see QA below), for a slow suite such as full E2E (its `run` goes through `"$FACTORY_BIN/e2e.sh"`, the E2E lock, and `minutes` covers the wait for it). `full`: a regular expression for the commands that run this whole suite, starting with the command's own name and not matching a run of named tests or a build that runs none (Maven: `mvnw?\b(?!.*\s-D((it\.)?test=\|skipTests)).*\s(test\|verify)(\s\|$)`); the guard refuses them to the developer and QA in that repo's folder |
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

Each kind of session runs on its own model (`config.json` → `models`: `plan`, `build`, `fix`, `qa`, `ceo`, `audit`,
`setup`; a kind left out or empty uses `model`, and an empty `model` Claude Code's default). Planning and the security
audit run on `fable`, the rest on `opus`; a home config that sets `model` and no `models` keeps that one model for all. `effort` sets an effort per kind (`low` to `max`), `fallbackModel` the
model a session switches to while its own is busy. A resumed conversation (a fix in the build's session, a revised
plan) keeps the model it started on. A name that isn't a model (here or in `digest`/`explore`), or an unknown effort,
stops the server at start. A session shows its model next to its cost; the cost in the
top bar lists, on hover, each kind and model's sessions, how many finished, and what they cost.

- **CEO** (`agents/ceo.md`), one per project: a read-only Claude session. It triages new issues (Ready, or Needs info
  with proposed acceptance criteria), files well-specified issues *only* when you ask in the dashboard's CEO chat
  (with `Depends on #N` when one must land first), and sets how many agents work at once. Switch the chat to
  **Plan** (or ⇧⇥ in the message box) to ask for a feature with a plan instead: the CEO reads the code and drafts a
  few questions, each with options and its recommendation; a wizard under your message takes them one at a time
  (your answers are kept in the browser until you file or discard them), and **File for planning** files an issue
  labelled `factory:plan` with your request and answers, which goes straight to a planner.

  **Attachments.** In Chat and Plan mode a message can carry files: the paperclip, a drop on the composer, or an
  image pasted into the box. They show as chips you can remove before sending, and as thumbnails and chips under the
  message afterwards (each opens in a new tab). Up to 10 files and 20 MB in all per message, of these types only:
  png, jpg, gif, webp, txt, md, json, csv, log, pdf. The server checks that the content matches the name (no SVG, HTML
  or archives) and refuses the whole message otherwise; the error shows in the composer. Pending chips are not kept
  across a reload. Files live in `projects/<slug>/chat-files/<message id>/` under generated names, are served back
  only while their message is in the kept chat (the last 80 messages, and a plan request until it is filed or
  dropped), and are deleted when it leaves. The CEO reads them before it decides. Only images reach GitHub: the ones
  the CEO ties to an issue it files (every image of a plan request goes into its issue) are uploaded to the issue
  repo's evidence branch and linked in the body, which is public on a public repo; text files and PDFs are never
  uploaded, only quoted briefly or summarised, and the filed body is redacted. A screenshot can still show personal
  data: what you attach is what may be published.
- **Plan** (`agents/planner.md`), for bigger issues: at triage the CEO decides whether an issue needs a plan first
  (several parts or screens, a new data model or API, real design choices) and puts `factory:plan` on it, with its
  reason on the dashboard; a fix or a well-specified change goes straight to an agent. Your labels come first:
  `factory:plan` always gets a plan and `factory:no-plan` never does (it wins over both). On the dashboard, **Build
  without plan** (Planning or Plan review) and **Plan first** (Ready) set the labels for you. After triage, an agent writes a
  plan before anyone builds it, in a read-only session: summary, open questions, approach, the work in phases (each
  a checklist of tasks that can be built, tested and merged on its own), changes by repo, API and data, UI, risks,
  out of scope, testing, review level, size. Mermaid diagrams show the architecture, the main request flow and any
  new states; the dashboard and GitHub both draw them. Each open question comes with options and a recommendation,
  and the Plan tab gives each its own answer: an option (the recommendation is picked to start with), the planner's
  call, or your own words. **Send answers** posts them on the issue in one comment, and the planner writes the next
  version with them; Approve instead builds it with the recommended answers. Select any passage of the plan to
  **Ask** about it or **Request change**: your comments wait in the browser (marked in the plan, listed in a bar at
  the foot of the tab) until **Send review**, which posts them, with your answers if questions are open, as one
  comment. The planner makes the changes and answers your questions; its answers show above the next version.
  When the UI changes it loads `/impeccable` and makes one desktop and one mobile mockup per changed screen with
  `impeccable generate-image`, next to screenshots of the screen as it is now. The factory posts the plan on the issue
  and it waits in *Plan review*. To change it: reply on the issue, use **Revise** with a note, or **Discuss** to talk
  to the planner in its terminal (it waits up to 15 minutes for each message, for up to 2 hours in all). Each version
  is a new comment; the previous one is folded and linked. To approve: **Approve plan** on the dashboard, or add the
  `factory:plan-approved` label. What the comment says when you approve is what gets built; an edit after approval
  sends it back to Plan review. A plan with two or more phases (each a `#### Phase N: title` with a `Depends on:`
  line) is filed on approval as one issue per phase ("Part of #N", "Depends on" the phases before it), in parallel
  where nothing waits (the Plan tab draws that order before you approve, Overview while the phases are built); each phase's builder gets the whole plan and builds only its phase. **Approve plan** asks how
  the phases reach the default branch (the label approves with the first):
  - **Together on a feature branch** (the default): the factory first creates `factory/feature-<id>-<title>` in every
    repo, from its default branch (a failure waits in Needs you; Try again creates the rest). Each phase is built from
    that branch, its PRs target it (a PR aimed elsewhere goes back to its developer once, then waits for you), and
    after a passing QA it *lands* there by itself: the same gates as a merge (mergeable, unchanged since QA, checks
    green; checks still running are retried each poll for 30 minutes), squash-merged into the feature branch, the
    phase's issue closed as **Landed**. A refused landing waits in Needs you, where Approve lands it. From the first
    landing the plan's issue has a draft PR per repo whose feature branch is ahead (feature branch into the default
    branch, listing the phases and their PRs; kept up to date at each landing), so its Changes tab, its **Feature
    branch** block and **Try it locally** (the feature branch in every repo) show everything landed so far. A problem
    found there goes back with **Send back a fix**: a fix session on the feature branch, then back to In phases with no
    QA of its own (the feature's QA tests it at the end); phases waiting in Ready don't start while it runs. When every
    phase has landed, the drafts are marked ready (one opens for a repo that has none), and the plan's issue becomes an
    ordinary job in QA: one QA of the whole
    feature, fixes on the feature branch (the guard lets only that issue's own fix session push it), then **Approve and
    merge** squash-merges it all. Try again on it goes back to that QA.
    While the feature is open, the factory keeps the default branch merged into it, on GitHub (a real merge commit,
    so later merges stay clean; a repo no phase changed yet is just moved up to the default branch's tip): every 10
    minutes while the plan is In phases, before each phase build and before the feature's QA, never while it waits in
    Needs you after a passing QA (that would change what QA tested). A conflict sends the plan's issue to a fix on the
    feature branch (merge, resolve, run the gates, push), and the phase builds wait meanwhile; still conflicting after
    that fix, it waits for you, and Try again gets another fix. The Overview's **Feature branch** rows show when the
    default branch was last merged in, or the conflict. After **Approve and merge**, the feature branch is deleted in
    each repo where it has no commits of its own (the ones with PRs went with their merge): only that plan's own
    `factory/feature-…` branch, the one branch the factory deletes on GitHub itself.
  - **Each phase on its own**: each phase opens PRs against the default branch and is tested and merged on its own.
  The plan's issue waits in *In phases* (label `factory:phases`) and closes when every phase is merged; a phase closed without a merge
  puts it in Needs you. Closing the plan's issue (here or on GitHub) closes its open phases with it; their PRs stay open. A dry run builds a phased plan as one issue. Mockups need `OPENAI_API_KEY`: `config.json` → `secretEnv` gives it to planning
  sessions only (from the server's environment or `~/.software-factory/env.json`, chmod 600).
- **Build** (`agents/dev.md`): one agent builds the whole issue across the project's repos in its own machine, runs
  the adversarial review (`review.md`: `/simplify`, `/code-review <level> --fix`, `/security-review`, then the tests;
  a repo's own CLAUDE.md may add to it), and opens one PR per changed repo against its default branch (a phase of a
  plan built together: against the feature branch, which it was built from) ("Part of
  owner/repo#N", sibling PRs, merge order).
  It reports the checks as `review` in its JSON. A build whose `review` leaves out `/simplify`, `/code-review`,
  `/security-review` (run, or skipped with a reason) or the tests (skipped with a reason counts when the factory runs
  the gates of every changed repo) goes back to the same developer once, naming what
  is missing (`reviewgate.mjs`; not a QA fix round). Still incomplete the second time, it goes on to QA, which is told
  the missing checks; QA also checks each PR body's `### Adversarial review` section against the report.
- **QA** (`agents/qa.md`): another agent, fresh session: diffs, each repo's gates, the change exercised on its own
  stack and in a browser, screenshots, and a security review of the change (`security-rules.md` with the project's
  security notes). A confirmed Critical/High finding introduced by the change fails QA. The report goes on the issue
  and on every PR (images on the orphan `factory-qa-evidence` branch of the issue's repo, so they render in private
  repos). The project's QA brief says what matters there.
  With `gates` in the run setup the factory runs them first (`gates.mjs`), with no agent session, on QA's checkout:
  the install steps, then the gates of the repos the change touched, their output in the session's terminal. A gate
  that fails is run once more (passing then, it is marked flaky): only its failed tests when it has
  `failed` and `rerun`, the whole gate when they can't be listed or are more than 40. After a fix those tests run first,
  and the full gates only once they pass (or fail a second round running: one may be renamed or deleted). A red gate
  goes straight back to the developer with its output, as a failed QA round, and no QA session starts (a fix session that finds nothing to fix and pushes nothing
  costs no round: the gates run once more, and red again the issue is yours); green, QA's task has the results and QA doesn't run
  them again, nor does the developer at the end of the build (it runs the tests of what it changed). A QA retry on
  the same commits doesn't run them again. The issue's QA tab shows them. Each gate's whole output (up to
  20 MB) is in `runs/<session>/gates/`; the developer gets the failed tests, the last 30 lines and the file.
  **Which gates run in every round** is your choice, by name: for a plan when you approve it (its phases take it over),
  and for any phase or issue on its Overview until it is finished. By default all but the `late` ones do. An unticked one
  runs once at the end: for a phase that lands on a feature branch, in the whole feature's QA (every round there runs all
  but the `late` ones); otherwise after QA passes, alone and with no session, before you can approve (stopped, or their
  install failing, **Run the tests left** starts them again). The whole feature's `late` ones run at that point too. The
  default branch gets nothing while a gate left for later has no pass on the commits QA tested. One that fails then stays
  in that issue's rounds until it passes.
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
its own databases, in a Postgres container of its own when the run setup sets `db.port` (it keeps running between
sessions; removing the project stops it). Agents start only what the work needs; the server runs `stop` and kills whatever still listens on
the machine's ports after each session. In a machine's own Postgres it also drops every database but its dev and test
ones and the server's own, so databases the tests made don't pile up; in your shared container agents are told to drop
theirs (the guard lets them drop only names with their machine's name in), and nothing is dropped for them. E2E runs only through `bin/e2e.sh`, which holds a laptop-wide lock.

## Try it yourself: the preview

Every issue with open PRs in a project with a run setup gets **Try it locally** on its Overview tab. **Start** checks
out the issue's PR branches (the default branch for the other repos; for a plan built together, once a phase has
landed, its feature branch in every repo) on the project's preview machine, copies your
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
if you typed in its terminal in the last 3 minutes it waits for you instead. A turn that ends with a ```json report
that doesn't parse (a brace too many) is sent back to the agent with the parser's error, up to twice, so a typo
doesn't throw away the run; if it still can't be read, Needs you names that error instead of "no JSON". **Finder / Terminal app** on the termbar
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

**Diagrams.** *Draw a diagram* under a group (or under *Ask about the whole change*) draws it in one of four views:
**Structure** (classes with what they extend, implement and hold, as a class diagram; UI components with every parent
that renders them up to a page, and in a Next.js app the layouts above it), **Dependencies** (who imports or uses
whom, HTTP calls across repos, tables), **Calls** (callers two levels up and callees one level down from the changed
functions) and **Flow** (one request as a sequence diagram, read from the code, not recorded). It opens on the view the
digest suggested for that group. One `claude -p` call per view, in the same read-only checkout as a question, returns
typed nodes and edges; `visual.mjs` keeps a node only when its file exists in the checkout and names it, draws an edge
dashed (*Not found in the code*) when the source's code doesn't name the target, marks new / changed / removed from the
diff (a changed node links to its hunk), groups nodes by repo from the project's layout, and writes the Mermaid text
itself, so the model never writes markup. Mermaid 12.3.0 (`/vendor/mermaid.js`, from `node_modules`, gzipped,
`securityLevel: strict`) draws it in the dashboard's colours. Kept in `<key>.<generatedAt>.visual.json` until *Draw
again*; *Copy Mermaid* gives the text for a GitHub comment.

## Code: learning how the code works

*Code* in the ⋯ menu (`#code`, or `#code/<repo>/src/app/layout.tsx:12` for a file and a line) opens the project's repos
as a read-only code explorer, for learning how the code works and how its languages and frameworks are used.

- **The code it reads.** Every repo at its default branch, as merged: `source.mjs` → `main()` makes detached worktrees
  at `origin/<defaultBranch>` from the Changes view's clones (`projects/<slug>/digest-src/repos/`), laid out like a work
  folder (the root repo at the root, the others in their folders), in `projects/<slug>/code-src/<key>/` where the key
  names the commits. Once the last look is older than `config.explore.mainMinutes` (10) it fetches again in the
  background (that request still reads the tree there is), and at once when you press refresh in the tree; a push makes a new tree, the one being read stays until it is done, and older ones are
  removed. Your own checkouts are never read, so a repo without a `local` path works the same, and uncommitted work
  never shows. When a fetch fails (offline) the tree there is keeps being shown.
- **The files.** A tree per repo with its default branch. Only files git tracks are listed or opened (`git ls-files`).
  *Find a file* matches names, then paths, then letters in order. A file opens in
  [Monaco](https://microsoft.github.io/monaco-editor/) 0.58.0 (VS Code's editor, served gzipped from `node_modules` at
  `/vendor/monaco/vs/`), read-only, with sticky headers and a minimap. Files over 1 MB, symlinks and binaries aren't shown.
- **Tabs.** Open files sit in tabs above the editor, as in VS Code. A file from the tree opens in the preview tab (its
  name in italics), which the next file from the tree replaces; double-click it, or ask, draw or mark key parts in it,
  to keep it. Each tab keeps its answers, diagrams and scroll; the list is remembered in this browser, per project.
- **Ask.** Select some lines and press *Ask…* (or right-click → *Ask about this code*), or type a question about the
  whole file in the Learn column. The answer is in plain words for someone learning the stack, names the concept, links
  official docs, and points at lines (`file:line`, a link that shows them, or opens another repo's file).
- **Teach me.** On a selection or the whole file: the one concept that matters most there, in plain words with an
  everyday comparison, how this file uses it, a small standalone example and up to three pages of its official
  documentation. A link is kept only on an official documentation site (`DOC_HOSTS` in `explore.mjs`, the common
  stacks' own sites; a project adds its own in `runtime.docHosts`, e.g. `["docs.example.com"]`) and when it answers (a
  404 is dropped; one that couldn't be checked says so).
- **Key parts.** *Key parts* in the editor bar asks for the file's most important functions, components, endpoints or
  settings, at most 8, each marked in the code (a line above it saying what it does, a teal bar down the gutter, a
  mark in the minimap, a hover with why it's there). Every part is checked against the code: its name must be on its
  line, else it is moved to the nearest line that declares it, and one that can't be found is dropped. Kept per file
  with its content hash, so it is instant until the file changes; *Look again* asks anew.
- **Diagram.** *Code / Diagram* in the editor bar swaps the editor for a diagram of the file in the Changes view's four
  views, or of the selected lines (*Diagram* by the selection). Nodes are checked against the files git tracks; the
  file's own parts are on the teal wash; a click on a node opens its file at its line in a tab of its own. Kept until
  the file changes (the four views and the latest eight selections).
- **Used in.** The Learn column's *Used in* tab lists the files in the repo that import the open one, each with the
  lines that use what it imports, and one typical use with *Ask how it's used here*. A plain `git grep`, no model:
  TypeScript and JavaScript imports through relative paths and the tsconfig's aliases, and Java imports, packages and
  variables of the class's type. Other languages say they aren't followed. A file nothing imports (a route file, a REST
  resource, a test) says how it is reached instead.
- **Walkthroughs.** *Walkthroughs* lists the topics a repo offers, each a tour a senior developer would give a
  newcomer: *Map of the project*, *Life of a request*, *Create, update, delete and validation*, *Sign-in and
  permissions*, *The business core*, *Data model and database*, *Pages, routing and layouts*, *UI building blocks and
  styling*, *SEO and analytics*, *Translations*, *Outside services*, *Config, errors and logging*, *Tests*, *Build and
  deploy*, and for a root repo with others inside it *The workspace*. They are written for no stack in particular; a
  repo offers those its files fit (`signalsOf` in `tours.mjs`: UI files, routes or handlers, migrations, locale files,
  tests, deploy files). A project adds its own in `projects/<slug>/tours.json`:

  ```json
  [{ "id": "billing", "title": "Billing", "blurb": "How an invoice is made.", "brief": "Follow one invoice from the cart to the PDF…", "repos": ["api"] }]
  ```

  (`id`: lower-case letters, digits and `-`, not one of the factory's; `repos`: the repos it is offered for, every one
  when left out). A bad entry is left out and said why in the list; the file is read each time, so edits apply at once.
  *Write it* asks Claude once, in the background (`config.explore.tourMinutes`, default 10, caps it); it is kept in
  `projects/<slug>/explore/tours/<repo>.<topic>.json` until *Rewrite*. It opens in a player: 5 to 12 steps, each a folder
  (an overview in place of the code), a file, or some of its lines (marked in violet), with what the mentor says, what
  to look for and the official docs; *Back* and *Next* (⌥← ⌥→) walk it, *Ask* asks about the step's lines, and the end
  has a recap and tasks to try. Steps may cross repos. Every step must name a folder or file git tracks, a range is
  found again by its anchor, and docs links go through Teach me's checks. Reading one again needs no model: the ranges
  are found again in the code as it is now, and *Code changed* says when it moved. Progress is remembered in this
  browser; `#tour/<repo>/<topic>/3` links to a step.
- **How.** One `claude -p` call per question, key parts, diagram or walkthrough, in the tree's root with Read, Grep and
  Glob only, no project or user settings, and deny rules: `.env*`, `.mcp.json`, keys, service accounts, test-accounts
  files and `.claude/settings.local.json` anywhere, and the project's `runtime.localFiles` (the Changes view's questions
  and diagrams get the same rules). The prompt
  carries the project, where each repo sits, and the file (with line numbers, up to 40k characters). Answers are
  redacted like logs and kept per file in `projects/<slug>/explore/<hash>.{chat,guide,visual}.json`.
  `config.explore` (`model`, `minutes`, `tourMinutes`, `mainMinutes`) overrides `config.digest` for these calls.

## Safety

- `bin/guard.mjs` is a PreToolUse hook on every session: no `.mcp.json` / DBHub configs, no test-accounts file, no
  factory state or project definitions, no cloud CLIs, ssh or deploy skills, no requests to cloud hosting or the
  project's `forbiddenHosts`, no push to a default branch, force-push or branch deletion; a session with a branch of
  its own (`FACTORY_BRANCH`) pushes only that branch, named on the command line (no bare push, `HEAD`, globs, `--all`,
  or a `$(…)`/variable in the push); git commands are read as the shell reads them (quotes, line continuations,
  redirections, here-documents, `do`/`then`, `env`/`timeout`-style wrappers, `git -C`, `sh -c`, `eval` and
  substitutions included); no git config that renames a command or remaps a push (`alias.*`, `include.*`,
  `remote.*.push`, `GIT_CONFIG_*`), no `gh alias set` or `gh extension install`; no write through `gh api` (a POST
  included), no call to merges, refs, renames or a PR's merge, no GraphQL mutation, nor one naming a
  `factory/feature-*` branch other than the session's own; no merging, edits only inside the agent's worktree; QA,
  audit, setup and CEO change nothing. A command line in any tool (Monitor too) is checked like Bash's, and a call the
  guard cannot read is blocked. It reads command lines, not scripts: a script file it never sees, or a hand-edited
  `.git/config`, is outside it.
- Agents run unattended with broad tool permissions: the guard is the boundary, not a sandbox. Give the factory only
  repos and machines you would give a developer.
- Agents get the Playwright browser only (`--strict-mcp-config`).
- Creating a project, changing its settings and saving a run setup (the commands the factory runs) are accepted from
  the Mac's own browser only, never over `--lan`.
- Claude Code's hooks report to `/api/hooks/<token>`, accepted from this machine only; the token is per session.
- Anyone who can open the dashboard can type into an agent's terminal: on `--lan`, that is every device holding the token.
- The Code view shows the files git tracks in each repo's default branch (an allow-list, not a path check), never
  through a symlink, to every device that can open the dashboard: on `--lan`, every device holding the token. Its
  model calls run with the deny rules above.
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
| `gates.mjs` | the run setup's gates, run by the factory before QA (`gates.test.mjs`) |
| `terminal.mjs` | one Claude Code session in a pseudo-terminal, its hooks and activity log |
| `models.mjs` | the model, effort and fallback each kind of session runs on (`models.test.mjs`) |
| `github.mjs` | every `gh` call |
| `landed.mjs` | the PRs an issue's title names, and whether its work was merged by hand (`landed.test.mjs`) |
| `prompts.mjs` | task prompts and the project blocks; the role prompts are `agents/*.md` (`setup.md` is the setup agent) |
| `digest.mjs`, `plan.mjs` | the Changes view, and questions about it (prompts `agents/digest.md`, `agents/digest-ask.md`); the plan comment (`digest.test.mjs`, `plan.test.mjs`) |
| `family.mjs` | a hand-written parent PR's children in the project's other repos, by branch name and links (`family.test.mjs`) |
| `source.mjs` | the code a digest's PRs leave behind, checked out at their heads for those questions to read (`digest.test.mjs`), and every repo at its default branch for the Code view (`source.test.mjs`) |
| `visual.mjs` | diagrams, for the Changes view and the Code view: the prompt per view, the model's graph checked against the code, Next.js layouts, Mermaid text (`visual.test.mjs`; prompts `agents/digest-visual.md`, `agents/explore-visual.md`) |
| `explore.mjs` | the Code view: the repos' tracked files, Ask and Teach me with docs links checked, Key parts on their real lines, diagrams of a file or selection, Used in by git grep, secret files denied to the model (`explore.test.mjs`; prompts `agents/explore-ask.md`, `explore-teach.md`, `explore-guide.md`) |
| `tours.mjs` | the Code view's walkthroughs: the topics, which a repo offers, a project's own from `tours.json`, and every step the model writes checked against the files git tracks (`tours.test.mjs`; prompt `agents/explore-tour.md`) |
| `lan.mjs` | who may use the dashboard (`lan.test.mjs`) |
| `dashboard.html` | the dashboard; `PRODUCT.md` and `DESIGN.md` record its purpose and design |
| `config.json` | agents, models, limits, timeouts, ports, home; `~/.software-factory/config.json` overrides any of it, a map (`models`, `sessionMinutes`, `preview`…) key by key, except `secretEnv`, which it replaces |
| `review.md`, `qa-brief.md`, `security-rules.md`, `security-baseline.md` | the adversarial review; defaults for a project's QA brief; security scope and rules; the default baseline |
| `bin/` | `guard.mjs` (safety hook, `guard.test.mjs`), `statusline.mjs`, `e2e.sh` (E2E lock), `account.mjs` (test accounts), `status.mjs`, `digest.mjs`, `setup.sh` |
| `skill/SKILL.md` | the `/software-factory` skill (`setup.sh` links it into `~/.claude/skills/`) |

Runtime, all in `~/.software-factory/`: `state.json` (pause, workers, activity), `logs/` and `runs/` (every session),
`projects/<slug>/` (`project.json`, `state.json`, `brief.md`, `security.md`, `security-baseline.md`,
`test-accounts.json`, `tours.json`, `chat-files/`, `evidence/`, `digests/`, `digest-src/`, `code-src/`, `explore/`, `audits/`, `machines/`), `removed/`, `server.log`.
