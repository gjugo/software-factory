#!/usr/bin/env node
// The collie factory: a small server that works through the GitHub issues of eon-ideas/collie labelled "factory".
//
//   every 60 s   gh lists the labelled issues                       → new ones land in Inbox
//   CEO          a read-only Claude session triages the Inbox        → Ready (or Needs info, with a comment),
//                files issues you ask for in the dashboard chat, and sets how many agents work at once
//   plan         an issue labelled factory:plan gets a plan first (read-only session, mockups for UI changes) →
//                posted on the issue; you discuss it (replies, or the terminal) and approve it → Ready
//   build        a free agent builds a Ready issue end to end in its own machine (all four repos) → one PR per repo
//   QA           another agent tests the PRs in a fresh session (tests, browser, security) → report on the issue
//   fix          a QA fail goes back to the agent who built it (same session) → QA again (at most maxFixRounds)
//   approve      a QA pass waits in Needs you; you approve on the dashboard → the PRs merge in order, the issue closes
//
// State is one file (~/.collie-factory/state.json); the dashboard (dashboard.html) gets it over SSE, plus each
// session's live output. node factory/server.mjs [--dry-run] [--lan]   (dry run: nothing on GitHub changes except
// the agents' draft PRs; no comments, labels, merges or new issues. --lan: see lan.mjs)
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentTerminal, handleHook, hookSettings, RunLog, sessionEnv, startSession, statuslineCommand } from './terminal.mjs';
import { createDigests } from './digest.mjs';
import { blockers, checksState, createGithub, isFactoryComment, STATUS_COLUMNS } from './github.mjs';
import { createMachines } from './machines.mjs';
import { createGate, lanAddresses, lanToken, LOOPBACK } from './lan.mjs';
import { createPreview } from './preview.mjs';
import pty from '@lydell/node-pty';
import { authStatus, createLogin } from './gcloud-auth.mjs';
import { AuthError, createReleases, ENVS, PROMOTED } from './release.mjs';
import { normalizePlan, planComment, planFromComment, planImages, supersededComment } from './plan.mjs';
import { auditTask, buildTask, CEO_SIGNATURE, ceoTask, continueTask, fixTask, imagesNote, planTask, qaTask, repliesSince, rolePrompt, SHELL_RULE } from './prompts.mjs';
import { expandHome, joinLines, oneLine, parseReport, redactor, run, slug } from './util.mjs';

const FACTORY = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.dirname(FACTORY); // the collie checkout this factory lives in (your root, or a worktree of it)
// Your collie root, where collie-api, collie-ui and collie-admin are checked out (also when REPO is a worktree).
const COLLIE_ROOT = path.dirname(execFileSync('git', ['-C', REPO, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim());
const config = JSON.parse(fs.readFileSync(path.join(FACTORY, 'config.json'), 'utf8'));
const DRY = process.argv.includes('--dry-run');
const LAN = process.argv.includes('--lan');
const HOME = expandHome(process.env.FACTORY_HOME ?? config.home);
const STATE_FILE = path.join(HOME, 'state.json');
const dirs = { logs: path.join(HOME, 'logs'), runs: path.join(HOME, 'runs'), evidence: path.join(HOME, 'evidence'), audits: path.join(HOME, 'audits') };
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
const LAN_TOKEN = LAN ? lanToken(HOME) : null;
const SECRET_ENV = secretEnv();
const gate = createGate({ port: config.port, token: LAN_TOKEN });

const gh = createGithub(config);
const machines = createMachines({ config, home: HOME, collieRoot: COLLIE_ROOT, factoryDir: FACTORY });
// The LAN token opens the dashboard and the forwarded keys bill someone: never in logs or on GitHub.
const redact = redactor([...testAccountSecrets(), LAN_TOKEN, ...Object.values(SECRET_ENV).map((v) => v.value)]);
const IMPECCABLE = findImpeccable();
// The Changes view: each PR's diff grouped and explained (digest.mjs), cached by the PRs' heads.
const digests = createDigests({
  gh, dir: path.join(HOME, 'digests'), system: rolePrompt(FACTORY, 'digest', {}), claude: config.claude, model: config.model, digest: config.digest,
  env: sessionEnv(process.env, {}), redact,
  onChange: () => changed(),
  onCost: (usd) => (state.costUsd += usd),
  onError: (target, err) => activity(`✗ changes summary for ${target.replace(/^issue:/, '#')}: ${oneLine(err.message, 120)}`),
});
const PLAN_LABEL = `${config.label}:plan`; // you put it on an issue: plan first
const APPROVE_LABEL = `${config.label}:plan-approved`; // you put it on an issue in Plan review: approved (the factory takes it off)
const TALK_MS = 15 * 60_000; // a plan discussion waits this long for your next message
const TALK_MINUTES = 120; // and lasts at most this long in all (a written plan has sessionMinutes.plan)
const MAX_WORKERS = Math.min(config.maxWorkers, config.agents.length);
const MAX_CONTINUES = 1; // times a build that stopped before its PR is sent back to finish, before it waits for you

// ---------- state ----------

let state = { settings: { paused: false, workers: 1 }, jobs: {}, chat: [], ceo: { lastRun: 0, failedAt: 0 }, audits: [], pendingAudit: false, activity: [], costUsd: 0, pids: {} };
if (fs.existsSync(STATE_FILE)) state = { ...state, ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) };
recoverAfterRestart();

const runs = new Map(); // run id → { id, kind, agent, issue, log, handle, startedAt, endedAt, ok, cost }
const busy = {}; // agent name → run id
const sse = new Set();
let health = { gh: null, lastPoll: 0, pollError: '', tools: [] };
let stopping = false;
let saveTimer = null;
let unsaved = false;

// Your own look at an issue's change: its PR branches running on the preview machine (preview.mjs).
const preview = createPreview({
  config, machines, onChange: () => changed(), activity: (t) => activity(t),
  /** The preview's output, as a session of the issue that the dashboard's terminal can show. */
  openLog: (job) => {
    const r = createRun('preview', 'you', job);
    changed();
    return { id: r.id, log: r.log, end: (ok) => { Object.assign(r, { endedAt: Date.now(), ok }); r.log.close(); trimRuns(); changed(); } };
  },
});

// ---------- releases: what each environment runs, and deploying it (release.mjs, gcloud-auth.mjs) ----------
// gcloud is checked before every Google Cloud read and deploy; a deploy never starts signed out. Deploy jobs live in
// memory only: a factory stopped mid-deploy leaves the Cloud Build running, and the next read shows where it landed.

const releases = createReleases({
  run, home: HOME, collieRoot: COLLIE_ROOT, log: (t) => { activity(t); changed(); }, onChange: () => changed(false), onEnd: () => void refreshReleases(), // the job's service is already out of the cache
});
const GCLOUD_TEXT = { ok: 'signed in', reauth: 'the sign-in expired', 'signed-out': 'not signed in', error: 'gcloud failed', unknown: 'not checked yet' };
let gcloudAuth = { state: 'unknown', account: null, checkedAt: 0 };
let releaseView = { data: null, error: null, at: 0, loading: false };
let refreshAgain = null; // asked for while a read ran: null, or whether that ask was forced
let signInTimer = null;
const gcloudLogin = createLogin({
  spawnDetached: (cmd, args) => spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', (err) => activity(`✗ gcloud auth login: ${err.message}`)).unref(),
  // Wide, so gcloud prints the sign-in link on one line.
  spawnPty: (cmd, args) => pty.spawn(cmd, args, { name: 'xterm-256color', cols: 4000, rows: 50, cwd: HOME, env: process.env }),
  onChange: () => {
    changed(false);
    // The code flow ends when its gcloud exits (below); only the browser flow has to be watched.
    if (gcloudLogin.state()?.waiting) { if (gcloudLogin.state().mode === 'browser') watchSignIn(); }
    else if (!gcloudLogin.state()) void checkGcloud({ fresh: true }).then((ok) => ok && refreshReleases(true));
  },
});

/** Is gcloud signed in? Logs a change, never the token. A recent ok is trusted for a minute: every gcloud call still
 * reports an expired sign-in itself (AuthError), so this only saves two process starts per action. */
async function checkGcloud({ fresh = false } = {}) {
  if (!fresh && gcloudAuth.state === 'ok' && Date.now() - gcloudAuth.checkedAt < 60_000) return true;
  const before = gcloudAuth.state;
  gcloudAuth = { ...(await authStatus(run)), checkedAt: Date.now() };
  if (gcloudAuth.state === 'ok') gcloudLogin.signedIn();
  if (before !== gcloudAuth.state) {
    activity(`☁️ Google Cloud: ${GCLOUD_TEXT[gcloudAuth.state]}${gcloudAuth.account ? ` (${gcloudAuth.account})` : ''}`);
    changed();
  }
  return gcloudAuth.state === 'ok';
}

/** While a sign-in waits on the browser, notice when it's done (an ok check ends the sign-in, whose onChange rereads). */
function watchSignIn() {
  if (signInTimer) return;
  signInTimer = setInterval(() => {
    if (!gcloudLogin.state()?.waiting) { clearInterval(signInTimer); signInTimer = null; return; }
    void checkGcloud({ fresh: true });
  }, 5000);
}

async function refreshReleases(force = false) {
  // One read at a time; an ask meanwhile (a deploy that just ended, Refresh) runs once this one is done.
  if (releaseView.loading) { refreshAgain = Boolean(refreshAgain) || force; return; }
  releaseView = { ...releaseView, loading: true };
  changed(false);
  try {
    if (await checkGcloud()) releaseView = { data: await releases.overview({ force }), error: null, at: Date.now(), loading: false };
  } catch (err) {
    if (err instanceof AuthError) gcloudAuth = { ...gcloudAuth, state: err.kind, checkedAt: Date.now() };
    else releaseView.error = oneLine(err.message, 300);
  }
  releaseView.loading = false;
  changed(false);
  if (refreshAgain !== null) {
    const again = refreshAgain;
    refreshAgain = null;
    void refreshReleases(again);
  }
}

/** The Releases and sign-in actions: [status, body]. They need the caller's address, so they skip the routes table. */
async function releaseRoute(pathname, b, onMac) {
  switch (pathname) {
    case '/api/releases/refresh':
      void refreshReleases(true);
      return [200, { ok: true }];
    // On the Mac the browser opens for Google sign-in. Elsewhere the link goes back to the device that asked, only in
    // this response (never in the state every dashboard gets), and the device pastes back the code Google shows.
    case '/api/gcloud/login': {
      if (onMac) {
        const r = gcloudLogin.startBrowser();
        return r.error ? [409, r] : [200, { ok: true, mode: 'browser' }];
      }
      let timer;
      const r = await Promise.race([gcloudLogin.startCode(), new Promise((ok) => { timer = setTimeout(() => ok({ error: 'gcloud printed no sign-in link within 30 s', late: true }), 30_000); })]);
      clearTimeout(timer);
      if (r.late) gcloudLogin.cancel(); // else it waits on, linkless, and refuses every other sign-in
      if (r.error) return [409, { error: r.error }];
      return [200, { ok: true, mode: 'code', url: r.url }];
    }
    case '/api/gcloud/code': {
      const r = gcloudLogin.submitCode(b.code);
      return r.error ? [400, r] : [200, r];
    }
    case '/api/gcloud/cancel':
      gcloudLogin.cancel();
      return [200, { ok: true }];
    default:
  }
  if (!(await checkGcloud())) return [409, { error: 'Sign in to Google Cloud first' }];
  // The rollback picker: versions this environment has had, newest first.
  if (pathname === '/api/releases/history') {
    if (!ENVS.includes(b.env) || !Object.hasOwn(releases.SERVICES, b.service ?? '')) return [400, { error: 'unknown service or environment' }];
    return [200, { ok: true, versions: await releases.history(b.service, b.env, { force: true }) }];
  }
  if (DRY) return [409, { error: 'dry run: the factory deploys nothing' }];
  const by = `factory${onMac ? '' : '-lan'}:${gcloudAuth.account ?? 'unknown'}`.replace(/[^\w@.:+-]/g, '');
  let r;
  if (pathname === '/api/releases/deploy') r = releases.deployStaging(b.services, by);
  else if (pathname === '/api/releases/rollback-staging') r = await releases.rollbackStaging(b.service, b.version, by);
  else if (pathname === '/api/releases/promote') {
    // Production or the demo. Each has its own confirm word, so a typed habit can't send a deploy to the other one.
    const env = b.env ?? 'production';
    if (typeof env !== 'string' || !Object.hasOwn(PROMOTED, env)) return [400, { error: `promote goes to ${Object.keys(PROMOTED).join(' or ')}` }];
    if (b.confirm !== PROMOTED[env]) return [400, { error: `type ${PROMOTED[env]} to confirm a ${env} deploy` }];
    r = await releases.promote(b.versions, by, { kind: b.rollback ? 'rollback' : 'promote', env });
  } else return [404, { error: 'not found' }];
  return r.error ? [409, r] : [200, { ok: true, jobs: r.jobs }];
}

/** Save and tell the dashboards, at most every 300 ms. save false: only live data changed (what an agent is doing). */
function changed(save = true) {
  if (save) unsaved = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (unsaved) {
      unsaved = false;
      // A job's comments are fetched again on every poll, so they aren't saved.
      const jobsWithoutComments = Object.fromEntries(Object.entries(state.jobs).map(([n, { comments, ...j }]) => [n, j]));
      fs.writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify({ ...state, jobs: jobsWithoutComments }, null, 1));
      fs.renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
    }
    const data = `data: ${JSON.stringify(snapshot())}\n\n`;
    for (const res of sse) res.write(data);
  }, 300);
}

function activity(text) {
  state.activity.unshift({ at: Date.now(), text: redact(text) });
  state.activity.length = Math.min(state.activity.length, 150);
  console.log(`${new Date().toISOString().slice(11, 19)} ${text}`);
}

function move(job, column, why) {
  job.column = column;
  job.why = why;
  job.updatedAt = Date.now();
  activity(`#${job.issue} → ${column}${why ? `: ${why}` : ''}`);
  syncStatusLabel(job);
  if (['merged', 'closed'].includes(column) && preview.issue() === job.issue) void preview.stop(`#${job.issue} is ${column}`);
  changed();
}
const needsYou = (job, why) => move(job, 'needs-you', why);

// ---------- GitHub: the status label ----------

const statusLabel = (column) => (STATUS_COLUMNS[column] ? `${config.label}:${column}` : null);
const STATUS_LABELS = Object.keys(STATUS_COLUMNS).map(statusLabel);
const NEEDS_INFO = statusLabel('needs-info');
const labelQueue = new Map(); // issue → the promise of its last label sync, so edits to one issue run in order

/**
 * Gives the issue the label of its column and takes the other status labels off. Queued per issue; each sync reads
 * the column when it runs, so a quick succession of moves ends on the last one. A failure is retried by the next poll.
 */
function syncStatusLabel(job) {
  if (DRY) return;
  const prev = labelQueue.get(job.issue) ?? Promise.resolve();
  const next = prev.then(async () => {
    const want = statusLabel(job.column);
    const have = job.ghLabels ?? [];
    const remove = STATUS_LABELS.filter((l) => l !== want && have.includes(l));
    const add = want && !have.includes(want) ? [want] : [];
    try {
      if (add.length || remove.length) await gh.editLabels(job.issue, add, remove);
      job.ghLabels = [...have.filter((l) => !remove.includes(l)), ...add];
      job.ghStatus = want; // the status label the issue has on GitHub (null: none)
      job.ghStatusAt = Date.now();
      changed();
    } catch (err) {
      activity(`#${job.issue}: could not set the ${want ?? 'status'} label: ${oneLine(err.message, 160)}`);
    }
  });
  labelQueue.set(job.issue, next);
  next.finally(() => labelQueue.get(job.issue) === next && labelQueue.delete(job.issue));
}

/**
 * Why an issue in Needs info can go back to triage, or null: someone commented after the last comment the CEO read
 * (the CEO reads the thread), or someone took the needs-info label off. Both times are GitHub's, so a comment posted
 * while the CEO was still deciding counts, and the local clock doesn't matter. A job that went to Needs info before
 * `seenUntil` existed falls back to updatedAt, which only `move` sets. (ghStatus is undefined for a job from before
 * status labels, which got needs-info the old way.)
 */
function needsInfoAnswered(j, labels, fresh) {
  const [reply] = repliesSince(j, j.seenUntil ?? j.updatedAt);
  if (reply) return `${reply.author} replied on GitHub`;
  if (!DRY && fresh && j.ghStatus !== null && !labels.includes(NEEDS_INFO)) return 'the needs-info label was removed';
  return null;
}

/** When the newest comment was posted: a session shown the thread up to here hasn't read anything later. */
const newestCommentAt = (j) => Math.max(0, ...(j.comments ?? []).map((c) => c.at));

/** A server that stopped mid-session: its sessions are stopped, and their work goes back in line. */
function recoverAfterRestart() {
  for (const pid of Object.values(state.pids ?? {})) {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
  state.pids = {};
  for (const j of Object.values(state.jobs)) {
    j.run = null;
    if (j.column === 'building') {
      j.column = 'ready';
      j.why = 'the factory restarted during the build';
    }
  }
}

const activeAgents = () => config.agents.slice(0, Math.max(1, Math.min(state.settings.workers, MAX_WORKERS)));
const agentIndex = (name) => config.agents.indexOf(name) + 1;

// ---------- GitHub: the issues ----------

let polling = false;
let openIssues = new Set(); // every open issue, for "Depends on #N"

/** Ready, or Blocked while an issue it depends on is still open. */
function checkBlockers(j) {
  j.waitsFor = blockers(j.body, openIssues).filter((n) => n !== j.issue);
  const col = j.waitsFor.length ? 'blocked' : 'ready';
  if (col !== j.column) move(j, col, j.waitsFor.length ? `waits for ${j.waitsFor.map((n) => `#${n}`).join(', ')}` : 'nothing to wait for any more');
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
    const listedAt = Date.now();
    const issues = await gh.openIssues();
    openIssues = await gh.openIssueNumbers();
    const seen = new Set();
    for (const i of issues) {
      seen.add(i.number);
      let j = state.jobs[i.number];
      if (!j) {
        j = state.jobs[i.number] = { issue: i.number, column: 'inbox', repos: [], prs: [], runs: [], round: 0, createdAt: Date.now(), updatedAt: Date.now() };
        activity(`#${i.number} arrived: ${i.title}`);
      }
      Object.assign(j, { title: i.title, body: i.body, url: i.url, author: i.author?.login });
      j.comments = (i.comments ?? []).map((c) => ({ author: c.author?.login ?? '?', at: Date.parse(c.createdAt), body: c.body ?? '', url: c.url, factory: isFactoryComment(c.body ?? '') }));
      const labels = (i.labels ?? []).map((l) => l.name);
      // Only a list fetched after the factory set the labels counts, or a label still being added would read as removed.
      const fresh = !labelQueue.has(j.issue) && listedAt > (j.ghStatusAt ?? 0);
      if (fresh) j.ghLabels = labels;
      if (j.column === 'needs-info') {
        const why = needsInfoAnswered(j, labels, fresh);
        if (why) move(j, 'inbox', why);
      }
      followPlan(j, labels, fresh);
      if (j.column === 'ready' || j.column === 'blocked') checkBlockers(j);
      // The labels on GitHub follow the board: repairs a failed sync, a restart, a label someone changed by hand.
      if (fresh && STATUS_LABELS.some((l) => labels.includes(l) !== (l === statusLabel(j.column)))) syncStatusLabel(j);
    }
    for (const j of Object.values(state.jobs)) {
      if (seen.has(j.issue) || ['merged', 'closed'].includes(j.column)) continue;
      runs.get(j.run)?.handle?.kill('the issue was closed or lost its label');
      move(j, 'closed', 'closed on GitHub, or the factory label was removed');
    }
    // Finished work leaves the board after a week.
    for (const j of Object.values(state.jobs)) if (['merged', 'closed'].includes(j.column) && Date.now() - j.updatedAt > 7 * 86_400_000) delete state.jobs[j.issue];
    health = { ...health, gh: true, lastPoll: Date.now(), pollError: '' };
  } catch (err) {
    health = { ...health, pollError: oneLine(err.message, 300) };
  } finally {
    polling = false;
    changed();
  }
}

// ---------- the scheduler: who does what next ----------

function tick() {
  if (state.settings.paused || stopping) return;
  maybeCeo();
  for (const agent of activeAgents()) {
    if (busy[agent]) continue;
    const work = pickWork(agent);
    if (work) work();
  }
}

function pickWork(agent) {
  const jobs = Object.values(state.jobs).filter((j) => !j.run);
  const active = activeAgents();
  const available = (name) => active.includes(name) && !busy[name];
  // 1. Finishing work first. A fix goes to the agent who built it, when they can take it; to anyone, when they can't.
  // A fix with no PR finishes work committed only on its developer's machine: anyone else just while they're off.
  const fix = jobs.find((j) => j.column === 'fixing' && (j.agent === agent || (!available(j.agent) && (j.prs.length > 0 || !active.includes(j.agent)))));
  if (fix) return () => startFix(fix, agent);
  // 2. QA by someone other than the developer; the developer too, alone or after 10 minutes with nobody else free.
  const qa = jobs.find((j) => j.column === 'qa' && (j.agent !== agent || active.length === 1 || Date.now() - j.updatedAt > 600_000));
  if (qa) return () => startQa(qa, agent);
  // 3. Plans: a revision or a talk goes to the agent who wrote the plan (its session resumes), or anyone when they're off.
  const plan = jobs.find((j) => j.column === 'planning' && (!j.plan?.agent || j.plan.agent === agent || !available(j.plan.agent)));
  if (plan) return () => startPlan(plan, agent);
  if (state.pendingAudit) return () => startAudit(agent);
  // 4. New work: issues others wait for first, then the oldest.
  const waitedOn = (n) => Object.values(state.jobs).filter((o) => o.waitsFor?.includes(n)).length;
  // An issue that asks for a plan is never built without an approved one, whichever way it reached Ready.
  const ready = jobs.filter((j) => j.column === 'ready' && (!wantsPlan(j) || j.plan?.approved)).sort((a, b) => waitedOn(b.issue) - waitedOn(a.issue) || a.issue - b.issue)[0];
  if (ready) return () => startBuild(ready, agent);
  return null;
}

// ---------- sessions ----------

/** The images pasted into these issues, downloaded for one session (their GitHub links need a login). */
async function issueImages(jobs, dir, log) {
  const out = [];
  for (const j of jobs) {
    const text = [j.body, ...(j.comments ?? []).filter((c) => !c.factory).map((c) => c.body)].join('\n');
    const got = await gh.downloadAttachments(text, path.join(dir, `issue-${j.issue}`)).catch((err) => {
      log.push('error', `✗ could not download #${j.issue}'s images: ${oneLine(err.message)}`);
      return [];
    });
    if (got.length) log.push('system', `📎 #${j.issue}: ${got.length} image${got.length > 1 ? 's' : ''} from the issue saved for this session`);
    out.push(...got.map((g) => ({ ...g, issue: j.issue })));
  }
  return out;
}

/**
 * Runs one session on an agent's machine: prepare the worktrees, start Claude Code with the role prompt, the guard
 * hook and (except for the CEO) the Playwright browser, wait for it, stop the machine's stack, then `after`.
 */
/** A session's record: its log file, its place in the dashboard's session list and in its issue's. */
function createRun(kind, agent, job) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const id = `${stamp}-${kind}${job ? `-${job.issue}` : ''}-${agent}`;
  const log = new RunLog(path.join(dirs.logs, `${id}.log`), redact);
  const r = { id, kind, agent, issue: job?.issue ?? null, log, term: null, now: null, handle: null, startedAt: Date.now(), endedAt: null, ok: null, cost: 0 };
  runs.set(id, r);
  job?.runs.push({ id, kind, agent, at: r.startedAt });
  return r;
}

function launch(o) {
  const r = createRun(o.kind, o.agent, o.job);
  r.term = new AgentTerminal(redact); // an agent session has a terminal; a preview's output is only its log
  const { id, log } = r;
  const dir = path.join(dirs.runs, id);
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'out'), { recursive: true }); // what the session makes for the factory (the planner's mockups)
  busy[o.agent] = id;
  if (o.job) o.job.run = id;
  activity(`${o.agent} started ${o.kind}${o.job ? ` on #${o.job.issue}` : ''}`);
  changed();

  (async () => {
    let res = { ok: false, text: '', error: '', costUsd: 0 };
    let report = null;
    let shots = [];
    let aborted = false;
    const index = o.agent === 'ceo' ? 0 : agentIndex(o.agent);
    try {
      if (o.before && (await o.before(log))) aborted = true;
      else {
        await cleanBranches(o.agent, log);
        const cwd = await machines.prepare(o.agent, o.plan ?? {}, (t) => log.push('system', t));
        const images = await issueImages(o.job ? [o.job] : (o.issues ?? []), path.join(dir, 'issue-images'), log);
        const env = { ...machines.env(o.agent, index), ...secretsFor(o.role), FACTORY_ROLE: o.role, FACTORY_ISSUE: String(o.job?.issue ?? ''), FACTORY_OUT: path.join(dir, 'out') };
        const p = machines.ports(index);
        const vars = {
          AGENT: o.agent, ISSUE_REPO: config.issueRepo, ISSUE: o.job?.issue ?? '', BRANCH: o.job?.branch ?? '', WORKDIR: cwd, LABEL: config.label,
          API_PORT: p.api, UI_PORT: p.ui, ADMIN_PORT: p.admin, DEV_DB: env.COLLIE_DEV_DB, TEST_DB: env.FACTORY_TEST_DB,
          WORKERS: activeAgents().length, MAX_WORKERS, TOOLS: health.tools.join(', ') || 'none found',
          OUT_DIR: env.FACTORY_OUT, IMPECCABLE, SHELL_RULE,
          QA_BRIEF: read('qa-brief.md'), SECURITY_RULES: read('security-rules.md'), SECURITY_BASELINE: read('security-baseline.md'),
        };
        const files = { system: path.join(dir, 'system.md'), settings: path.join(dir, 'settings.json'), mcp: path.join(dir, 'mcp.json') };
        fs.writeFileSync(files.system, rolePrompt(FACTORY, o.template, vars) + (DRY && o.role === 'dev' ? '\n\nDRY RUN: open every pull request as a draft (gh pr create --draft).\n' : ''));
        // Claude Code reports each step to /api/hooks/<token>; the guard checks every tool call before it's approved.
        const token = crypto.randomUUID();
        const hookUrl = `http://127.0.0.1:${config.port}/api/hooks/${token}`;
        const guardCommand = `node ${JSON.stringify(path.join(FACTORY, 'bin', 'guard.mjs'))}`;
        fs.writeFileSync(files.settings, JSON.stringify(hookSettings({ hookUrl, guardCommand, statuslineCommand: statuslineCommand(FACTORY, hookUrl) }), null, 2));
        const browser = o.role !== 'ceo';
        if (browser) fs.writeFileSync(files.mcp, JSON.stringify({ mcpServers: { playwright: { command: 'npx', args: ['-y', '@playwright/mcp@latest', '--headless', '--isolated', '--output-dir', path.join(dir, 'shots')] } } }, null, 2));
        r.handle = startSession({
          claude: config.claude, cwd, env, prompt: o.prompt + imagesNote(images), log, terminal: r.term, token,
          onActivity: (now) => {
            r.now = now;
            changed(false); // only the dashboards need it: nothing in state.json changed
          },
          systemFile: files.system, settingsFile: files.settings, mcpFile: browser ? files.mcp : null,
          resume: o.resume, model: config.model,
          disallowedTools: o.role === 'ceo' ? ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Task', 'Agent'] : [],
          timeoutMs: (o.minutes ?? config.sessionMinutes[o.kind] ?? 90) * 60_000, talkingMs: o.talkingMs,
        });
        state.pids[id] = r.handle.pid;
        changed();
        res = await r.handle.done;
        report = parseReport(res.text);
        shots = fs.readdirSync(path.join(dir, 'shots'))
          .filter((f) => /\.(png|jpe?g)$/i.test(f))
          .map((f) => ({ file: path.join(dir, 'shots', f), mtime: fs.statSync(path.join(dir, 'shots', f)).mtimeMs }))
          .sort((a, b) => a.mtime - b.mtime);
      }
    } catch (err) {
      res.error = err.message;
      log.push('error', `✗ ${err.message}`);
    } finally {
      delete state.pids[id];
      await machines.release(o.agent, index).catch(() => undefined);
      Object.assign(r, { endedAt: Date.now(), ok: res.ok, cost: res.costUsd ?? 0, now: null });
      r.term.ended(); // also when the session never got as far as starting Claude Code
      state.costUsd += r.cost;
      busy[o.agent] = null;
      log.close();
      trimRuns();
    }
    if (!aborted && !stopping) {
      try {
        await o.after(res, report, shots, r);
      } catch (err) {
        activity(`✗ after ${o.kind}${o.job ? ` #${o.job.issue}` : ''}: ${err.message}`);
        if (o.job) needsYou(o.job, `the factory failed after the ${o.kind}: ${oneLine(err.message)}`);
      }
    }
    if (o.job) o.job.run = null;
    changed();
    setTimeout(tick, 1000);
  })();
}

function trimRuns() {
  const done = [...runs.values()].filter((r) => r.endedAt).sort((a, b) => b.endedAt - a.endedAt);
  for (const r of done.slice(60)) runs.delete(r.id);
}

const read = (file) => fs.readFileSync(path.join(FACTORY, file), 'utf8').trim();
const allRepos = () => Object.fromEntries(config.repos.map((r) => [r.name, { detach: 'origin/main' }]));
const repoOf = (github) => config.repos.find((r) => r.github === github);

// ---------- plan ----------
// An issue with the factory:plan label gets a plan before anyone builds it: a read-only session writes it (mockups
// when the UI changes), the factory posts it on the issue, and it waits in Plan review. A reply on the issue, a note
// from the dashboard or a talk in the terminal makes a new version; the approve label or the dashboard approves it,
// and it goes to Ready with the plan for the builder. A plan edited on GitHub after approval waits for you again.

const wantsPlan = (j) => (j.ghLabels ?? []).includes(PLAN_LABEL);
const realpath = (file) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
};

/**
 * The plan as it stands in its comment on GitHub (you may have edited it), or null when it can't be read there. The
 * comment as the factory posted it is the plan as written: a plan cut to fit a comment is not an edit.
 */
function currentPlanText(j) {
  if (!j.plan?.commentUrl) return null;
  const c = (j.comments ?? []).find((x) => x.url === j.plan.commentUrl);
  const text = c ? planFromComment(c.body) : null;
  return text !== null && text === j.plan.posted ? j.plan.original : text;
}

/** Each poll: the plan label, the approve label, replies and edits move a planned issue along. */
function followPlan(j, labels, fresh) {
  const approveLabel = fresh && !DRY && labels.includes(APPROVE_LABEL);
  if (approveLabel) {
    // An event, not a state: taken off again, so it can't approve a later version nobody has read. Also while a plan
    // session runs: kept until it ends, it would approve the version that session is about to post.
    gh.editLabels(j.issue, [], [APPROVE_LABEL]).catch((err) => activity(`#${j.issue}: could not remove ${APPROVE_LABEL}: ${oneLine(err.message, 160)}`));
    if (j.run || j.column !== 'plan-review') activity(`#${j.issue}: ${APPROVE_LABEL} ignored: no plan waits for approval`);
  }
  if (j.run) return;
  if (j.column === 'plan-review') {
    const edited = currentPlanText(j);
    if (edited !== null) j.plan.text = edited; // your edit on GitHub, if you made one
    if (approveLabel) return approvePlan(j, 'with the label on GitHub');
    const [reply] = repliesSince(j, j.plan.seenUntil);
    if (reply) return move(j, 'planning', `${reply.author} replied on GitHub`);
    if (fresh && !wantsPlan(j)) return move(j, 'ready', `the ${PLAN_LABEL} label was removed: it is built without the plan`);
    return;
  }
  if (['ready', 'blocked'].includes(j.column) && !j.prs?.length) {
    if (j.plan?.approved) {
      const now = currentPlanText(j);
      if (now !== null && now !== j.plan.text) {
        Object.assign(j.plan, { text: now, approved: null });
        return move(j, 'plan-review', 'the plan was edited after approval: approve it again');
      }
    } else if (fresh && wantsPlan(j)) return move(j, 'planning', `the ${PLAN_LABEL} label asks for a plan first`);
  }
  if (j.column === 'planning' && fresh && !wantsPlan(j) && !j.plan?.text) move(j, 'ready', `the ${PLAN_LABEL} label was removed`);
}

function startPlan(job, agent) {
  // What you asked for from the dashboard, if anything: kept until a session answers it, so a retry still has your note.
  const { discuss = false, note = '' } = job.planRequest ?? {};
  const resumed = agent === job.plan?.agent && !!job.plan?.session;
  const seen = newestCommentAt(job); // a later comment is a reply to this version
  move(job, 'planning', discuss ? `${agent} waits for you in the terminal` : `${agent} is ${job.plan?.text ? 'revising' : 'writing'} the plan${resumed ? ' (same session)' : ''}`);
  launch({
    kind: 'plan', role: 'plan', template: 'planner', agent, job, plan: allRepos(), resume: resumed ? job.plan.session : undefined,
    prompt: planTask(job, { resumed, discuss, note }), talkingMs: discuss ? TALK_MS : undefined, minutes: discuss ? TALK_MINUTES : undefined,
    after: (res, report, shots, r) => afterPlan(job, agent, res, report, r, { seen, discuss, resumed }),
  });
}

async function afterPlan(job, agent, res, report, r, { seen, discuss, resumed }) {
  job.plan ??= {};
  if (res.sessionId) job.plan.session = res.sessionId;
  job.plan.agent = agent;
  if (discuss) delete job.planRequest; // a talk isn't started again on its own
  if (res.error === 'stopped by you') return; // the stop already put it in Needs you
  if (!report?.plan) {
    if (resumed && !res.ok && !res.text) job.plan.session = null; // couldn't be resumed: a fresh session next time
    // seenUntil stays: a reply on GitHub that the talk didn't settle still asks for a new version.
    if (discuss && job.plan.text) return move(job, 'plan-review', 'the talk ended without a new version: the plan is unchanged');
    job.planRetries = (job.planRetries ?? 0) + 1;
    if (job.planRetries < 2) return move(job, 'planning', `the plan session ended without a plan (${res.error || 'no JSON'}); trying again`);
    return needsYou(job, `the plan session ended twice without a plan (${res.error || 'no JSON'})`);
  }
  job.planRetries = 0;
  delete job.planRequest;
  const version = (job.plan.version ?? 0) + 1;
  const text = normalizePlan(redact(String(report.plan)));

  // Images: copied next to the QA evidence (the dashboard and the builder read them there), and uploaded for the comment.
  // One the planner kept from the last version is that version's image again: nothing copied or uploaded twice.
  const folder = `plan-v${version}`;
  const local = path.join(dirs.evidence, String(job.issue), folder);
  fs.mkdirSync(local, { recursive: true });
  const images = [];
  for (const m of planImages(report.images, [path.join(dirs.runs, r.id), path.join(dirs.evidence, String(job.issue))])) {
    const kept = (job.plan.images ?? []).find((x) => realpath(x.file) === m.file); // m.file is a real path
    if (kept) {
      images.push({ ...kept, caption: redact(m.caption) || kept.caption });
      continue;
    }
    const name = `${String(images.length + 1).padStart(2, '0')}${path.extname(m.file).toLowerCase()}`;
    const file = path.join(local, name);
    fs.copyFileSync(m.file, file);
    const url = DRY ? null : await gh.uploadEvidence(`issue-${job.issue}/${folder}/${name}`, fs.readFileSync(file)).catch((err) => {
      activity(`#${job.issue}: could not upload plan image ${name}: ${oneLine(err.message, 160)}`);
      return null;
    });
    images.push({ folder, name, caption: redact(m.caption), file, url });
  }

  const previous = job.plan.commentUrl ? { version: job.plan.version, text: job.plan.text, url: job.plan.commentUrl } : null;
  const body = redact(planComment({ version, text, images, agent, approveLabel: APPROVE_LABEL, mockupsMissing: !!report.mockupsMissing }));
  fs.writeFileSync(path.join(local, 'plan.md'), body);
  let commentUrl = null;
  if (!DRY) {
    commentUrl = await gh.comment(job.issue, body);
    if (previous) await gh.editComment(previous.url, redact(supersededComment({ ...previous, newUrl: commentUrl }))).catch((err) => activity(`#${job.issue}: could not mark plan v${previous.version} superseded: ${oneLine(err.message, 160)}`));
  }
  Object.assign(job.plan, {
    // posted: the plan as the comment carries it (cut when long); original: the whole plan it stands for (currentPlanText).
    version, text, original: text, posted: planFromComment(body), images, commentUrl, at: Date.now(), seenUntil: seen, approved: null,
    summary: redact(String(report.summary ?? '')), questions: Number(report.questions) || 0, mockupsMissing: !!report.mockupsMissing,
  });
  if (Array.isArray(report.repos)) job.repos = report.repos;
  const q = job.plan.questions;
  move(job, 'plan-review', `plan v${version} ready${q ? `: ${q} open question${q > 1 ? 's' : ''}` : ''}`);
}

/** You approved the plan: the text as it stands now (yours, if you edited it on GitHub) is what gets built. */
function approvePlan(job, how) {
  job.plan.text = currentPlanText(job) ?? job.plan.text;
  job.plan.approved = { at: Date.now(), how }; // what was approved is job.plan.text: an edit after this clears it
  if (!DRY) gh.comment(job.issue, `Plan v${job.plan.version} approved ${how}. The next free agent builds it.\n\n<sub>Posted by the collie factory</sub>`).catch((err) => activity(`#${job.issue}: could not post the approval: ${oneLine(err.message, 160)}`));
  move(job, 'ready', `plan v${job.plan.version} approved ${how}`);
  checkBlockers(job);
}

// ---------- build ----------

function startBuild(job, agent) {
  Object.assign(job, { branch: `factory/issue-${job.issue}-${slug(job.title)}`, agent, devSession: null, prs: [], round: 0, qa: null, timeouts: job.timeouts ?? 0, continues: 0 });
  move(job, 'building', `${agent} is building it`);
  launch({
    kind: 'build', role: 'dev', template: 'dev', agent, job, prompt: buildTask(job),
    plan: Object.fromEntries(config.repos.map((r) => [r.name, { branch: job.branch, from: 'origin/main' }])),
    after: (res, report) => afterDev(job, agent, res, report, 'build'),
  });
}

async function findPrs(job) {
  const out = [];
  for (const r of config.repos) {
    for (const p of await gh.prsForBranch(r.github, job.branch)) if (p.state === 'OPEN' || p.state === 'MERGED') out.push({ repo: r.github, number: p.number, url: p.url, isDraft: p.isDraft, state: p.state });
  }
  return out;
}

/** After a build or a fix: what did the developer leave behind? */
async function afterDev(job, agent, res, report, kind) {
  if (res.sessionId) job.devSession = res.sessionId;
  job.agent = agent;
  if (report?.summary) job.devSummary = report.summary;
  if (report?.assumptions) job.assumptions = report.assumptions;
  if (Array.isArray(report?.review)) job.devReview = report.review;
  if (Array.isArray(report?.mergeOrder)) job.mergeOrder = report.mergeOrder;
  if (Array.isArray(report?.decisions)) job.decisions = report.decisions;
  const before = job.prHeads ?? {};
  job.prs = await findPrs(job);
  if (!res.ok && res.error === 'timeout') job.timeouts = (job.timeouts ?? 0) + 1;
  if (res.error === 'stopped by you') return; // the stop already put it in Needs you
  const ended = res.error ? ` (${res.error})` : '';
  const pushed = kind === 'fix' && Object.entries(await prHeads(job)).some(([k, head]) => head !== before[k]);
  if (kind === 'fix' && job.resumed && !res.ok && !res.text && !pushed) {
    job.devSession = null; // the session couldn't be resumed: a fresh one takes over
    return move(job, 'fixing', 'resuming the session failed; a fresh session takes over');
  }

  if (!job.prs.length) {
    // Commits but no pull request: the session stopped early. A round on the same machine finishes them.
    const what = await committedWork(agent, job.branch);
    if (!what) {
      if (res.error === 'timeout' && job.timeouts < 2) return move(job, 'ready', 'the build ran out of time without a PR; starting again');
      return needsYou(job, `no pull request was opened${ended}`);
    }
    const continues = job.continues ?? 0;
    if (continues >= MAX_CONTINUES) return needsYou(job, `no pull request was opened${ended}, but ${what}. Try again finishes it`);
    job.continues = continues + 1;
    return sendToFix(job, `The session ended${ended} before opening a pull request: ${what}.`);
  }
  if (!DRY && (report?.done === false || job.prs.some((p) => p.isDraft))) return needsYou(job, 'draft PRs: the developer could not finish (their PRs say what is left)');
  if (kind === 'fix' && !pushed) return needsYou(job, 'the fix session pushed nothing');
  move(job, 'qa', kind === 'fix' ? 'fixed; waiting for QA' : 'PRs open; waiting for QA');
  startDigest(job); // alongside QA: ready by the time it reaches Needs you
}

// ---------- the Changes view (digest.mjs) ----------
// digest.mjs owns each digest's status; a target is an issue's PRs (`issue:N`) or a PR written by hand.

/** What the change was for, as the digest reads it. */
const digestContext = (job) => ({
  issue: { number: job.issue, title: job.title, body: job.body },
  plan: job.plan?.approved ? job.plan.text : '',
  devSummary: job.devSummary,
  assumptions: job.assumptions,
  decisions: job.decisions,
});
const prRefs = (prs) => prs.map((p) => ({ repo: p.repo, number: p.number }));
const issueTarget = (n) => `issue:${n}`;
const jobForPr = (repo, number) => Object.values(state.jobs).find((j) => j.prs?.some((p) => p.repo === repo && p.number === number));

/** Makes the digest of the issue's PRs in the background. It never moves the job: a failure only shows in the view. */
function startDigest(job, force = false) {
  if (job.prs?.length) digests.start(issueTarget(job.issue), prRefs(job.prs), digestContext(job), { force });
}

/** The target a request names: a factory issue, a PR of one (which means the whole issue), or a PR written by hand. */
function prTarget(q) {
  let job;
  if (q.issue != null) {
    job = state.jobs[Number(q.issue)];
    if (!job) throw new Error('no such issue');
  } else {
    const repo = String(q.repo ?? '');
    const number = Number(q.number);
    if (!repoOf(repo) || !Number.isInteger(number) || number < 1) throw new Error('unknown repository or PR number');
    job = jobForPr(repo, number);
    if (!job) return { job: null, target: `${repo}#${number}`, refs: [{ repo, number }] };
  }
  if (!job.prs?.length) throw new Error('that issue has no pull requests yet');
  return { job, target: issueTarget(job.issue), refs: prRefs(job.prs) };
}

/** The digest view; `have` is `<key>.<generatedAt>` of the digest the browser holds, so an unchanged one isn't sent
 * again. The key alone is not enough: *Summarise again* writes a new digest under the same key (the same heads). */
async function digestView(q) {
  const { job, target, refs } = prTarget(q);
  const v = await digests.view(target, refs);
  const unchanged = !!v.digest && q.have === `${v.digest.key}.${v.digest.generatedAt}`;
  return { ...v, digest: unchanged ? undefined : v.digest, unchanged, issue: job?.issue ?? null };
}

let prList = { at: 0, data: null };
/** Open PRs in every repo, newest first, each marked with the factory issue it belongs to. Cached for 30 s. */
async function openPrList(fresh) {
  if (!fresh && prList.data && Date.now() - prList.at < 30_000) return prList.data;
  const lists = await Promise.all(config.repos.map((r) => gh.openPrs(r.github)));
  const all = config.repos.flatMap((r, i) =>
    lists[i].map((p) => {
      const job = jobForPr(r.github, p.number);
      const status = digests.status(job ? issueTarget(job.issue) : `${r.github}#${p.number}`)?.status ?? null;
      return { repo: r.github, number: p.number, title: p.title, author: p.author?.login ?? '', branch: p.headRefName, url: p.url, updatedAt: p.updatedAt, isDraft: p.isDraft, additions: p.additions, deletions: p.deletions, issue: job?.issue ?? null, digest: status };
    }),
  );
  all.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  prList = { at: Date.now(), data: all };
  return all;
}

const fileCache = new Map(); // `${repo}@${ref}:${path}` → text; refs are commits, so an entry never goes stale
/** A file at a commit, for "show more context". Only the configured repos, a full commit SHA, a relative path. */
async function fileAt(q) {
  const repo = String(q.repo ?? '');
  const ref = String(q.ref ?? '');
  const p = String(q.path ?? '');
  if (!repoOf(repo)) throw new Error('unknown repository');
  if (!/^[0-9a-f]{40}$/.test(ref)) throw new Error('ref must be a commit SHA');
  if (!p || p.length > 500 || p.startsWith('/') || p.split('/').some((s) => s === '..' || s === '.' || s === '')) throw new Error('bad path');
  const k = `${repo}@${ref}:${p}`;
  if (!fileCache.has(k)) {
    if (fileCache.size > 200) fileCache.delete(fileCache.keys().next().value);
    fileCache.set(k, redact(await gh.fileAt(repo, ref, p)));
  }
  return fileCache.get(k);
}

/** What a session committed on `branch` in `agent`'s machine and never got into a PR, in words; null when nothing. */
async function committedWork(agent, branch) {
  const left = await machines.aheadOfMain(agent, branch).catch(() => []);
  if (!left.length) return null;
  return `${left.map((l) => `${l.commits} commit${l.commits > 1 ? 's' : ''} in ${l.repo}`).join(', ')}, only on ${agent}'s machine`;
}

async function prHeads(job) {
  const out = {};
  for (const p of job.prs) out[`${p.repo}#${p.number}`] = (await gh.prView(p.repo, p.number)).headRefOid;
  return out;
}

// ---------- fix ----------

function sendToFix(job, why) {
  job.fixWhy = why;
  move(job, 'fixing', oneLine(why, 120));
}

function startFix(job, agent) {
  job.resumed = agent === job.agent && !!job.devSession;
  move(job, 'fixing', `${agent} is fixing it${job.resumed ? ' (same session)' : ''}`);
  launch({
    kind: 'fix', role: 'dev', template: 'dev', agent, job, resume: job.resumed ? job.devSession : undefined,
    prompt: (job.prs.length ? fixTask : continueTask)(job, job.fixWhy, job.resumed),
    // A repo with no PR yet: its work may be only the local branch, so that is checked out as it is (from the
    // developer's machine, when someone else takes it over).
    plan: Object.fromEntries(config.repos.map((r) => [r.name, { branch: job.branch, from: `origin/${job.branch}`, keep: !job.prs.some((p) => p.repo === r.github), owner: job.agent }])),
    before: async () => {
      job.prHeads = await prHeads(job);
      return false;
    },
    after: (res, report) => afterDev(job, agent, res, report, 'fix'),
  });
}

// ---------- QA ----------

function startQa(job, agent) {
  job.qaAgent = agent;
  move(job, 'qa', `${agent} is testing it`);
  const withPr = new Set(job.prs.map((p) => repoOf(p.repo)?.name));
  launch({
    kind: 'qa', role: 'qa', template: 'qa', agent, job, prompt: qaTask(job),
    plan: Object.fromEntries(config.repos.map((r) => [r.name, withPr.has(r.name) ? { branch: `qa/${job.branch}`, from: `origin/${job.branch}` } : { detach: 'origin/main' }])),
    // A PR that conflicts with main goes back for a merge before anyone tests it.
    before: async (log) => {
      for (const p of job.prs) {
        const v = await gh.prView(p.repo, p.number);
        if (v.mergeable === 'CONFLICTING') {
          log.push('system', `${p.repo}#${p.number} conflicts with main: back to the developer first`);
          sendToFix(job, `${p.repo}#${p.number} conflicts with main. Merge origin/main into ${job.branch}, resolve the conflicts, run the gates again and push.`);
          return true;
        }
      }
      job.qaHeads = await prHeads(job);
      return false;
    },
    after: (res, report, shots) => afterQa(job, agent, res, report, shots),
  });
}

async function afterQa(job, agent, res, report, shots) {
  if (!report || !['pass', 'fail'].includes(report.verdict)) {
    job.qaRetries = (job.qaRetries ?? 0) + 1;
    if (job.qaRetries < 2) return move(job, 'qa', `QA ended without a report (${res.error || 'no JSON'}); trying again`);
    return needsYou(job, `QA ended twice without a report (${res.error || 'no JSON'})`);
  }
  job.qaRetries = 0;
  const findings = report.security?.findings ?? [];
  const blocking = findings.filter((f) => f.introducedByChange && f.status === 'confirmed' && ['Critical', 'High'].includes(f.severity));
  const verdict = report.verdict === 'pass' && blocking.length ? 'fail' : report.verdict;
  const round = (job.qaRound = (job.qaRound ?? 0) + 1);

  // Evidence: kept locally for the dashboard, uploaded to the evidence branch for the issue and PR comments.
  const local = path.join(dirs.evidence, String(job.issue), `round-${round}`);
  fs.mkdirSync(local, { recursive: true });
  const kept = shots.slice(-8);
  const captions = (report.screenshots ?? []).map((s) => s.caption ?? '');
  const evidence = [];
  for (const [i, s] of kept.entries()) {
    const name = `${String(i + 1).padStart(2, '0')}${path.extname(s.file).toLowerCase()}`;
    fs.copyFileSync(s.file, path.join(local, name));
    const caption = captions[shots.length - kept.length + i] ?? '';
    const url = DRY ? null : await gh.uploadEvidence(`issue-${job.issue}/round-${round}/${name}`, fs.readFileSync(s.file)).catch(() => null);
    evidence.push({ name, caption, url });
  }

  job.qa = { verdict, round, agent, at: Date.now(), summary: report.summary ?? '', report, evidence, blocking: blocking.map((f) => f.id), counts: severityCounts(findings) };
  const body = redact(qaComment(job, report, verdict, evidence, blocking));
  fs.writeFileSync(path.join(local, 'report.md'), body);
  if (!DRY) {
    job.qa.commentUrl = await gh.comment(job.issue, body);
    // The same report on every PR, where it is reviewed and merged; the issue's copy keeps a multi-repo change in one place.
    const onPr = `${body}\n\n<sub>Also on ${config.issueRepo}#${job.issue}: ${job.qa.commentUrl}</sub>`;
    for (const p of job.prs) await gh.prComment(p.repo, p.number, onPr).catch(() => undefined);
  }

  if (verdict === 'pass') {
    if (config.autoMerge && !DRY) return mergeAll(job);
    return needsYou(job, 'QA passed: approve to merge');
  }
  job.round += 1;
  if (job.round > config.maxFixRounds) return needsYou(job, `QA failed ${job.round} times`);
  const problems = (report.problems ?? []).map((p) => `- ${p.repo ?? ''}: ${p.what}${p.fix ? ` → ${p.fix}` : ''}`);
  const sec = blocking.map((f) => `- [${f.severity}] ${f.title} (${f.location}): ${f.fix ?? ''}\n  Reproduction: ${f.reproduction ?? ''}`);
  sendToFix(job, [`QA round ${round} failed: ${report.summary ?? ''}`, problems.length ? `Problems:\n${problems.join('\n')}` : '', sec.length ? `Blocking security findings:\n${sec.join('\n')}` : '', `The full report: ${path.join(local, 'report.md')}`].filter(Boolean).join('\n\n'));
}

const SEVERITIES = ['Critical', 'High', 'Medium', 'Low', 'Info'];
const severityCounts = (findings) => Object.fromEntries(SEVERITIES.map((s) => [s, findings.filter((f) => f.severity === s).length]).filter(([, n]) => n));

/** The QA report as an issue comment. Critical/High reproduction steps stay on the dashboard, not on GitHub. */
function qaComment(job, report, verdict, evidence, blocking) {
  const tick = (b) => (b ? '✅' : '❌');
  const findings = report.security?.findings ?? [];
  const lines = [
    `## Factory QA, round ${job.qaRound}: ${verdict === 'pass' ? '✅ pass' : '❌ fail'}`,
    '',
    report.summary ?? '',
    verdict !== report.verdict ? `\n**Failed by the security gate:** ${blocking.map((f) => f.id).join(', ')} (confirmed Critical/High introduced by this change).` : '',
    '',
    `**Pull requests:** ${job.prs.map((p) => p.url).join(' · ')}`,
  ];
  if (report.acceptance?.length) lines.push('', '**Acceptance criteria**', ...report.acceptance.map((a) => `- ${tick(a.met)} ${a.criterion}${a.how ? ` — ${a.how}` : ''}`));
  if (job.devReview?.length) lines.push('', `**Adversarial review** (by ${job.agent ?? 'the developer'})`, ...job.devReview.map((r) => `- **${r.check ?? ''}**: ${r.result ?? ''}`.replace(/\n/g, ' ')));
  else lines.push('', '**Adversarial review**: the developer reported none');
  if (report.problems?.length) lines.push('', '**Problems**', ...report.problems.map((p) => `- ${p.repo ? `\`${p.repo}\` ` : ''}${p.what}${p.fix ? ` → ${p.fix}` : ''}`));
  lines.push('', `**Security review:** ${findings.length ? Object.entries(severityCounts(findings)).map(([s, n]) => `${n} ${s}`).join(', ') : 'no findings'}`);
  if (findings.length) {
    lines.push('', '| Severity | Finding | OWASP | Location | This change | Fix |', '|---|---|---|---|---|---|');
    for (const f of findings) lines.push(`| ${f.severity} | ${f.title} (${f.status}) | ${f.owasp ?? ''} | ${f.location ?? ''} | ${f.introducedByChange ? 'yes' : 'no'} | ${['Critical', 'High'].includes(f.severity) ? 'details on the factory dashboard' : (f.fix ?? '')} |`.replace(/\n/g, ' '));
  }
  if (report.security?.notTested?.length) lines.push('', `Not tested: ${report.security.notTested.join('; ')}`);
  if (report.checks?.length) lines.push('', '<details><summary>Checks and commands</summary>', '', ...report.checks.map((c) => `- ${c}`), '', ...(report.commands ?? []).map((c) => `- \`${c}\``), '</details>');
  const shown = evidence.filter((e) => e.url);
  if (shown.length) lines.push('', '**Screenshots**', '', ...shown.map((e) => `${e.caption ? `**${e.caption}**\n\n` : ''}![${e.caption || e.name}](${e.url})\n`));
  lines.push('', `<sub>Posted by the collie factory · QA by ${job.qa?.agent ?? ''}</sub>`);
  return joinLines(lines);
}

// ---------- approve and merge (you, from the dashboard) ----------

const ORDER = ['collie-api', 'collie-ui', 'collie-admin', 'collie'];
// The order approve merges in: the developer's merge order first, then the rest by ORDER. The dashboard shows it too.
function mergePlan(job) {
  const named = (job.mergeOrder ?? []).map((r) => job.prs.find((p) => p.repo === r || repoOf(p.repo)?.name === r)).filter(Boolean);
  const rest = job.prs.filter((p) => !named.includes(p)).sort((a, b) => ORDER.indexOf(repoOf(a.repo)?.name) - ORDER.indexOf(repoOf(b.repo)?.name));
  return [...named, ...rest];
}
async function mergeAll(job) {
  for (const p of mergePlan(job)) {
    const v = await gh.prView(p.repo, p.number);
    const key = `${p.repo}#${p.number}`;
    if (v.state === 'MERGED') continue;
    if (v.state !== 'OPEN') return needsYou(job, `${key} is ${v.state.toLowerCase()}`);
    if (v.mergeable === 'CONFLICTING') return sendToFix(job, `${key} conflicts with main. Merge origin/main into ${job.branch}, resolve, run the gates and push.`);
    if (job.qaHeads?.[key] && job.qaHeads[key] !== v.headRefOid) return needsYou(job, `${key} changed after QA tested it: retry QA`);
    const checks = checksState(v);
    if (checks === 'pending') return needsYou(job, `checks still running on ${key}: approve again when they are green`);
    if (checks === 'red') return needsYou(job, `checks failed on ${key}: send it back, or fix the checks`);
    if (DRY) return needsYou(job, `dry run: would merge ${key} now`);
    await gh.prMerge(p.repo, p.number);
    activity(`merged ${key}`);
  }
  await gh.closeIssue(job.issue, `Merged by the collie factory after QA and the manager's approval: ${job.prs.map((p) => p.url).join(', ')}`);
  move(job, 'merged', 'merged and closed');
  queueBranchCleanup(job);
}

// ---------- finished branches ----------
// GitHub deletes a merged PR's branch; the agents' clones keep their local copies (the dev branch, QA's qa/ branch, in
// every repo the session checked out) until this removes them. A busy machine is cleaned before its next session.

function queueBranchCleanup(job) {
  if (!job.branch) return;
  const dir = machines.machineDir('');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => fs.statSync(path.join(dir, n)).isDirectory()) : [];
  state.branchCleanup ??= {};
  for (const n of names) state.branchCleanup[n] = [...new Set([...(state.branchCleanup[n] ?? []), job.branch, `qa/${job.branch}`])];
  changed();
  for (const n of names) if (!busy[n]) void cleanBranches(n);
}

const cleaning = {}; // machine name → its cleanup in progress (a session waits for it)

function cleanBranches(name, log) {
  cleaning[name] = (cleaning[name] ?? Promise.resolve()).then(() => dropFinished(name, log));
  return cleaning[name];
}

async function dropFinished(name, log) {
  const branches = state.branchCleanup?.[name];
  if (!branches?.length) return;
  delete state.branchCleanup[name];
  changed();
  try {
    const n = await machines.dropBranches(name, branches);
    if (n) (log ? (t) => log.push('system', t) : activity)(`${name}: deleted ${n} finished branch${n > 1 ? 'es' : ''}`);
  } catch (err) {
    state.branchCleanup[name] = [...new Set([...(state.branchCleanup[name] ?? []), ...branches])]; // next session tries again
    changed();
    activity(`✗ ${name}: could not delete finished branches: ${oneLine(err.message)}`);
  }
}

// ---------- the CEO ----------

function maybeCeo() {
  if (busy.ceo || Date.now() - state.ceo.failedAt < 5 * 60_000) return;
  const inbox = Object.values(state.jobs).filter((j) => j.column === 'inbox');
  const chat = state.chat.filter((c) => c.from === 'manager' && !c.handled);
  if (!inbox.length && !chat.length && Date.now() - state.ceo.lastRun < config.ceoEveryMinutes * 60_000) return;
  // The newest comment the CEO is shown: anything later is a reply it hasn't read (see needsInfoAnswered).
  for (const j of inbox) j.seenUntil = newestCommentAt(j);
  launch({
    kind: 'ceo', role: 'ceo', template: 'ceo', agent: 'ceo', plan: allRepos(), issues: inbox,
    prompt: ceoTask({ inbox, chat, board: boardSummary(), workers: activeAgents().length, maxWorkers: MAX_WORKERS }),
    after: (res, report) => afterCeo(res, report, inbox, chat),
  });
}

function boardSummary() {
  const jobs = Object.values(state.jobs).filter((j) => !['merged', 'closed'].includes(j.column));
  if (!jobs.length) return '(empty)';
  const free = activeAgents().filter((a) => !busy[a]).length;
  return [...jobs.map((j) => `- #${j.issue} ${j.title} — ${j.column}${j.agent ? ` (${j.agent})` : ''}${j.why ? `: ${j.why}` : ''}`), `Free agents right now: ${free}.`].join('\n');
}

async function afterCeo(res, report, inbox, chat) {
  state.ceo.lastRun = Date.now();
  if (!report) {
    state.ceo.failedAt = Date.now();
    state.chat.push({ from: 'ceo', at: Date.now(), text: `(The CEO session ended without a report: ${res.error || 'no JSON'}. Trying again in 5 minutes.)` });
    return;
  }
  for (const c of chat) c.handled = true;
  for (const t of report.triage ?? []) {
    const j = state.jobs[t.issue];
    if (!j || j.column !== 'inbox') continue;
    if (t.decision === 'ready') {
      Object.assign(j, { repos: t.repos ?? [], triageNote: t.note ?? '' });
      if (wantsPlan(j)) {
        move(j, 'planning', `triaged; the ${PLAN_LABEL} label asks for a plan first`);
        continue;
      }
      move(j, 'ready', 'triaged');
      checkBlockers(j);
    } else if (t.decision === 'needs-info') {
      if (!DRY) await gh.comment(j.issue, `${t.comment}\n\n<sub>${CEO_SIGNATURE}. Reply on this issue, or remove the \`${NEEDS_INFO}\` label, and it is looked at again.</sub>`);
      move(j, 'needs-info', oneLine(t.comment, 120));
    }
  }
  // New work only when you asked for it in this run (the original factory's rule).
  if (chat.length && report.newIssues?.length) {
    const refs = {};
    for (const n of report.newIssues.slice(0, 8)) {
      const deps = (n.dependsOn ?? []).map((d) => (String(d).startsWith('#') ? Number(String(d).slice(1)) : refs[d])).filter(Boolean);
      const body = `${deps.length ? `Depends on ${deps.map((d) => `#${d}`).join(', ')}\n\n` : ''}${n.body}\n\n<sub>Filed by the collie factory's CEO at the manager's request.</sub>`;
      if (DRY) {
        activity(`dry run: would file "${n.title}"`);
        continue;
      }
      const num = await gh.createIssue({ title: n.title, body, labels: [config.label] });
      refs[n.ref] = num;
      state.jobs[num] = { issue: num, title: n.title, body, column: 'ready', repos: n.repos ?? [], prs: [], runs: [], round: 0, createdAt: Date.now(), updatedAt: Date.now(), url: `https://github.com/${config.issueRepo}/issues/${num}` };
      openIssues.add(num);
      checkBlockers(state.jobs[num]);
      activity(`#${num} filed by the CEO: ${n.title}`);
    }
  }
  for (const d of report.setDependencies ?? []) {
    const j = state.jobs[d.issue];
    if (!j || DRY) continue;
    const kept = String(j.body ?? '').split('\n').filter((l) => !/^\s*(depends\s+on|blocked\s+by)\b/i.test(l)).join('\n').trim();
    j.body = `${d.dependsOn.length ? `Depends on ${d.dependsOn.map((n) => `#${n}`).join(', ')}\n\n` : ''}${kept}`;
    await gh.editBody(d.issue, j.body);
  }
  if (Number.isInteger(report.workers)) {
    const w = Math.max(1, Math.min(MAX_WORKERS, report.workers));
    if (w !== state.settings.workers) activity(`CEO: ${w} agent${w > 1 ? 's' : ''} at once (was ${state.settings.workers})`);
    state.settings.workers = w;
  }
  state.chat.push({ from: 'ceo', at: Date.now(), text: report.message || res.text.replace(/```json[\s\S]*```/, '').trim() });
  state.chat = state.chat.slice(-80);
}

// ---------- security audit ----------

function startAudit(agent) {
  state.pendingAudit = false;
  launch({
    kind: 'audit', role: 'audit', template: 'security-audit', agent, plan: allRepos(), prompt: auditTask(),
    after: (res, report) => {
      if (!report) return activity(`security audit by ${agent} ended without a report (${res.error || 'no JSON'})`);
      const id = `audit-${Date.now()}`;
      const audit = { id, at: Date.now(), agent, summary: report.summary ?? '', findings: (report.findings ?? []).map((f) => ({ ...f, decision: null })), coverage: report.coverage ?? [], notTested: report.notTested ?? [], attackSurface: report.attackSurface ?? '' };
      fs.writeFileSync(path.join(dirs.audits, `${id}.json`), redact(JSON.stringify(audit, null, 2)));
      state.audits = [audit, ...state.audits].slice(0, 5);
      activity(`security audit: ${audit.findings.length} findings (${Object.entries(severityCounts(audit.findings)).map(([s, n]) => `${n} ${s}`).join(', ') || 'none'})`);
    },
  });
}

async function fileFinding(audit, f, forFactory) {
  const secret = ['Critical', 'High'].includes(f.severity);
  const body = [
    `**${f.severity}** · ${f.owasp ?? ''} · ${f.status ?? ''}`, '', `**Where:** ${f.location ?? ''}`, '', `**Impact:** ${f.impact ?? ''}`, '',
    secret ? '**Reproduction:** kept on the factory dashboard (Critical/High details stay off GitHub).' : `**Reproduction:** ${f.reproduction ?? ''}`,
    '', `**Recommended fix:** ${f.fix ?? ''}`, '', `<sub>From the collie factory's security audit of ${new Date(audit.at).toISOString().slice(0, 10)}.</sub>`,
  ].join('\n');
  const n = await gh.createIssue({ title: `[security] ${f.title}`, body: redact(body), labels: ['security', ...(forFactory ? [config.label] : [])] });
  f.decision = { filed: n };
}

function acceptFinding(f) {
  const file = path.join(FACTORY, 'security-baseline.md');
  const text = fs.readFileSync(file, 'utf8').replace(/^\(none yet\)\n?/m, '');
  fs.writeFileSync(file, `${text.trimEnd()}\n- [${f.severity}] ${f.title} — ${f.location ?? ''} — accepted ${new Date().toISOString().slice(0, 10)}\n`);
  f.decision = 'accepted';
}

// ---------- the dashboard's API ----------

/** The dashboard's addresses on your network (--lan), worked out each time so they follow a Wi-Fi change. */
const lanUrls = () => lanAddresses().map((a) => `http://${a}:${config.port}`);

function snapshot() {
  const now = Date.now();
  const lockOwner = (() => {
    try {
      return fs.readFileSync(path.join(HOME, 'e2e.lock', 'owner'), 'utf8').trim().split(' ')[1] ?? '?';
    } catch {
      return null;
    }
  })();
  return {
    now, dry: DRY, lan: LAN ? { urls: lanUrls() } : null, health, preview: preview.snapshot(), issueRepo: config.issueRepo, maxWorkers: MAX_WORKERS, settings: state.settings, costUsd: state.costUsd, e2eLock: lockOwner, pendingAudit: state.pendingAudit,
    releases: { gcloud: { state: gcloudAuth.state, account: gcloudAuth.account, detail: gcloudAuth.detail ?? null, login: gcloudLogin.state() }, view: releaseView, jobs: releases.jobs(), confirm: PROMOTED },
    agents: [...config.agents.slice(0, MAX_WORKERS), 'ceo'].map((name) => {
      const r = runs.get(busy[name]);
      return { name, active: name === 'ceo' || activeAgents().includes(name), ports: name === 'ceo' ? null : machines.ports(agentIndex(name)), run: r ? { id: r.id, kind: r.kind, issue: r.issue, since: r.startedAt } : null };
    }),
    jobs: Object.values(state.jobs).map(({ body, comments, ...j }) => ({ ...j, digest: digests.status(issueTarget(j.issue)), body: String(body ?? '').slice(0, 4000), mergePlan: mergePlan(j).map((p) => `${p.repo}#${p.number}`), qa: j.qa ? { ...j.qa, report: undefined, findings: j.qa.report?.security?.findings ?? [], acceptance: j.qa.report?.acceptance ?? [], problems: j.qa.report?.problems ?? [] } : null })),
    runs: [...runs.values()].sort((a, b) => b.startedAt - a.startedAt).map((r) => ({ id: r.id, kind: r.kind, agent: r.agent, issue: r.issue, startedAt: r.startedAt, endedAt: r.endedAt, ok: r.ok, cost: r.cost, now: r.now, terminal: !!r.term, sessionId: r.handle?.sessionId })),
    chat: state.chat.slice(-40),
    audits: state.audits,
    activity: state.activity.slice(0, 60),
  };
}

const routes = {
  'POST /api/pause': (b) => {
    state.settings.paused = !!b.paused;
    activity(state.settings.paused ? 'paused: no new sessions start' : 'resumed');
  },
  'POST /api/workers': (b) => {
    state.settings.workers = Math.max(1, Math.min(MAX_WORKERS, Number(b.workers) || 1));
    activity(`you set ${state.settings.workers} agent(s) at once`);
  },
  'POST /api/ceo': (b) => {
    if (!String(b.text ?? '').trim()) throw new Error('empty message');
    state.chat.push({ from: 'manager', at: Date.now(), text: String(b.text).trim(), handled: false });
  },
  'POST /api/poll': () => void poll(),
  'POST /api/audit': () => {
    state.pendingAudit = true;
    activity('security audit requested: the next free agent runs it');
  },
  'POST /api/jobs/:n/approve': async (b, job) => {
    if (job.column !== 'needs-you' || job.qa?.verdict !== 'pass') throw new Error('only a job that passed QA can be approved');
    activity(`#${job.issue} approved by you`);
    await mergeAll(job);
    // A refused merge puts the card back where it was, often with the same reason: answer with it so the click shows.
    if (job.column !== 'merged') return { notice: `Merge stopped: ${job.why}${job.column === 'fixing' ? ' (sent back to the developer)' : ''}` };
  },
  'POST /api/jobs/:n/approve-plan': (b, job) => {
    if (job.run || job.column !== 'plan-review') throw new Error('no plan waits for approval');
    activity(`#${job.issue}: plan approved by you`);
    approvePlan(job, 'on the dashboard');
  },
  'POST /api/jobs/:n/revise-plan': (b, job) => {
    // Not once there are pull requests: a new plan would have them rebuilt from scratch on the same branch.
    if (job.run || !job.plan?.text || job.prs.length || !['plan-review', 'needs-you'].includes(job.column)) throw new Error('no plan to revise');
    const note = String(b.note ?? '').trim();
    if (!note) throw new Error('say what to change');
    job.planRequest = { note };
    job.planRetries = 0;
    move(job, 'planning', 'sent back with your note');
  },
  'POST /api/jobs/:n/discuss-plan': (b, job) => {
    if (job.run || !job.plan?.text || job.column !== 'plan-review') throw new Error('no plan to discuss');
    job.planRequest = { discuss: true };
    move(job, 'planning', 'waiting for a free agent to talk the plan through with you');
  },
  'POST /api/jobs/:n/send-back': (b, job) => {
    if (job.run || !job.prs.length) throw new Error('nothing to send back');
    const last = job.qa?.report?.problems?.map((p) => `- ${p.repo ?? ''}: ${p.what}`).join('\n');
    sendToFix(job, `The manager's note: ${b.note || '(none)'}${last ? `\n\nQA's last problems:\n${last}` : ''}`);
  },
  'POST /api/jobs/:n/retry-qa': (b, job) => {
    if (job.run || !job.prs.length) throw new Error('nothing to test');
    job.qaRetries = 0;
    move(job, 'qa', 'QA again, at your request');
  },
  'POST /api/jobs/:n/retry': async (b, job) => {
    if (job.run) throw new Error('a session is running');
    if (job.prs.length) return move(job, 'qa', 'again, at your request');
    if (wantsPlan(job) && !job.plan?.approved) {
      job.planRetries = 0;
      return move(job, 'planning', 'the plan again, at your request');
    }
    // Work committed but never pushed is finished where it is, not rebuilt from main.
    const what = job.agent && job.branch ? await committedWork(job.agent, job.branch) : null;
    if (!what) return move(job, 'ready', 'again, at your request');
    sendToFix(job, `The manager asked you to finish it: ${what}, with no pull request yet.`);
  },
  'POST /api/jobs/:n/stop': (b, job) => {
    runs.get(job.run)?.handle?.kill('stopped by you');
    needsYou(job, 'stopped by you');
  },
  'POST /api/audits/:id/:fid/file': async (b, audit, f) => fileFinding(audit, f, !!b.factory),
  'POST /api/audits/:id/:fid/accept': (b, audit, f) => acceptFinding(f),
  'POST /api/jobs/:n/preview': (b, job) => preview.start(job),
  'POST /api/preview/stop': () => preview.stop(),
  'POST /api/digest': (b) => {
    const { job, target, refs } = prTarget(b);
    digests.start(target, refs, job ? digestContext(job) : {}, { force: !!b.force });
  },
  'POST /api/machines/:name/refresh-db': async (b, name) => {
    if (busy[name]) throw new Error(`${name} is working`);
    await machines.refreshDatabase(name);
    activity(`${name}'s database copied again from ${config.db.source}`);
  },
  'POST /api/shutdown': () => setTimeout(() => shutdown('stopped from the dashboard'), 100),
  'POST /api/agents/:name/open': (b, name) => openMachine(name, b.app === 'terminal' ? 'terminal' : 'folder'),
};

/**
 * Opens an agent's machine (its collie worktree) on this computer, in the system's own file manager or terminal app.
 * From a phone (--lan) it opens on the Mac the factory runs on, which is where the folder is.
 */
function openMachine(name, app) {
  if (!config.agents.includes(name) && name !== 'ceo') throw new Error(`no agent called ${name}`);
  const dir = [machines.workDir(name), machines.machineDir(name)].find((d) => fs.existsSync(d));
  if (!dir) throw new Error(`${name} has no machine yet: it is made when they start their first task`);
  const [cmd, args] = {
    darwin: { folder: ['open', [dir]], terminal: ['open', ['-a', config.terminalApp || 'Terminal', dir]] },
    win32: { folder: ['explorer', [dir]], terminal: ['cmd', ['/c', 'start', '', '/d', dir, 'cmd']] },
  }[process.platform]?.[app] ?? (app === 'folder' ? ['xdg-open', [dir]] : ['x-terminal-emulator', ['--working-directory', dir]]);
  spawn(cmd, args, { cwd: dir, detached: true, stdio: 'ignore' }).on('error', (err) => activity(`✗ could not open ${name}'s machine: ${err.message}`)).unref();
}

async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  // This machine's browser, or (with --lan) a device holding the token; DNS rebinding and cross-site POSTs are refused.
  const refused = gate(req, url);
  if (refused) return res.writeHead(refused.status, refused.headers).end(refused.body);
  const send = (code, body, type = 'application/json') => res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }).end(type === 'application/json' ? JSON.stringify(body) : body);
  try {
    if (req.method === 'GET' && url.pathname === '/') return send(200, fs.readFileSync(path.join(FACTORY, 'dashboard.html')), 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/api/state') return send(200, snapshot());
    // The links with the token, for the Mac to copy and paste on a phone or tablet. Never to a LAN device: it already
    // holds the token in an HttpOnly cookie, and the token stays out of anything a script there can read.
    if (req.method === 'GET' && url.pathname === '/api/lan-link') {
      if (!LAN) return send(404, { error: 'the factory runs without --lan' });
      if (!LOOPBACK.has(req.socket.remoteAddress)) return send(403, { error: 'the link is shown on the Mac only' });
      return send(200, { urls: lanUrls().map((u) => `${u}/?token=${LAN_TOKEN}`) });
    }
    // xterm.js for the agents' terminals and highlight.js for the Changes view, from the factory's own node_modules (no
    // CDN: it works offline and over --lan).
    const vendor = VENDOR[url.pathname];
    if (req.method === 'GET' && vendor) {
      vendor[2] ??= fs.readFileSync(path.join(FACTORY, 'node_modules', vendor[0])); // read once: the versions are pinned
      return res.writeHead(200, { 'content-type': vendor[1], 'cache-control': 'max-age=86400' }).end(vendor[2]);
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
      sse.add(res);
      if (Date.now() - releaseView.at > 10 * 60_000) void refreshReleases();
      return req.on('close', () => sse.delete(res));
    }
    let m = url.pathname.match(/^\/api\/runs\/([\w-]+)\/stream$/);
    if (req.method === 'GET' && m) return streamRun(m[1], req, res);
    m = url.pathname.match(/^\/api\/runs\/([\w-]+)\/terminal$/);
    if (req.method === 'GET' && m) {
      const r = runs.get(m[1]);
      return r?.term ? r.term.attach(res, req) : send(404, { error: 'that session’s terminal is no longer kept' });
    }
    // Claude Code's hooks and status line, from a session on this machine (the token in the URL is the session's).
    m = url.pathname.match(/^\/api\/hooks\/([\w-]+)$/);
    if (req.method === 'POST' && m) {
      if (!LOOPBACK.has(req.socket.remoteAddress)) return send(403, { error: 'hooks come from this machine only' });
      return send(200, handleHook(m[1], await readJson(req)));
    }
    m = url.pathname.match(/^\/api\/evidence\/(\d+)\/(round-\d+|plan-v\d+)\/([\w-]+\.(md|png|jpe?g|webp))$/);
    if (req.method === 'GET' && m) {
      const file = path.join(dirs.evidence, m[1], m[2], m[3]);
      if (!fs.existsSync(file)) return send(404, { error: 'not found' });
      const type = { md: 'text/markdown; charset=utf-8', png: 'image/png', webp: 'image/webp' }[m[4]] ?? 'image/jpeg';
      return send(200, fs.readFileSync(file), type);
    }
    if (req.method === 'GET' && url.pathname === '/api/prs') return send(200, { prs: await openPrList(url.searchParams.has('fresh')) });
    if (req.method === 'GET' && url.pathname === '/api/digest') return send(200, await digestView(Object.fromEntries(url.searchParams)));
    if (req.method === 'GET' && url.pathname === '/api/file') return send(200, await fileAt(Object.fromEntries(url.searchParams)), 'text/plain; charset=utf-8');
    if (req.method !== 'POST') return send(404, { error: 'not found' });
    if (req.headers['x-factory'] !== '1') return send(403, { error: 'missing x-factory header' });
    const body = await readJson(req);
    // Keys and sizes for an agent's terminal: many a second, so they skip the state save the actions below do.
    m = url.pathname.match(/^\/api\/runs\/([\w-]+)\/(input|resize)$/);
    if (m) {
      const r = runs.get(m[1]);
      if (!r?.term) return send(404, { error: 'no such terminal' });
      if (m[2] === 'resize') r.term.resize(body.cols, body.rows);
      else if (!r.term.input(body.data)) return send(409, { error: r.endedAt ? 'that session has ended: its terminal is read-only' : 'Claude Code isn’t running in that terminal yet' });
      return send(200, { ok: true });
    }
    if (/^\/api\/(releases|gcloud)\//.test(url.pathname)) {
      const [code, out] = await releaseRoute(url.pathname, body, LOOPBACK.has(req.socket.remoteAddress));
      return send(code, out);
    }
    for (const [key, fn] of Object.entries(routes)) {
      const [method, pattern] = key.split(' ');
      const rx = new RegExp(`^${pattern.replace(/:\w+/g, '([\\w-]+)')}$`);
      const hit = url.pathname.match(rx);
      if (method !== req.method || !hit) continue;
      const args = hit.slice(1);
      let ctx = [];
      if (pattern.startsWith('/api/jobs/')) {
        const job = state.jobs[args[0]];
        if (!job) return send(404, { error: 'no such job' });
        ctx = [job];
      } else if (pattern.startsWith('/api/audits/')) {
        const audit = state.audits.find((a) => a.id === args[0]);
        const f = audit?.findings.find((x) => x.id === args[1]);
        if (!f) return send(404, { error: 'no such finding' });
        ctx = [audit, f];
      } else ctx = args;
      const out = await fn(body, ...ctx);
      changed();
      setTimeout(tick, 200);
      return send(200, { ok: true, notice: out?.notice }); // a notice: the action ran, but not as you asked
    }
    return send(404, { error: 'not found' });
  } catch (err) {
    return send(400, { error: oneLine(err.message, 300) });
  }
}

const MAX_BODY = 32 * 1024 * 1024;
const VENDOR = {
  '/vendor/xterm.js': ['@xterm/xterm/lib/xterm.js', 'text/javascript; charset=utf-8'],
  '/vendor/xterm.css': ['@xterm/xterm/css/xterm.css', 'text/css; charset=utf-8'],
  '/vendor/addon-fit.js': ['@xterm/addon-fit/lib/addon-fit.js', 'text/javascript; charset=utf-8'],
  '/vendor/highlight.js': ['@highlightjs/cdn-assets/highlight.min.js', 'text/javascript; charset=utf-8'], // the Changes view's syntax colours
};

/** A request's JSON body ({} when empty). Parsed in here, a malformed body would throw outside the caller's try. */
function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8'); // a multi-byte character split across chunks stays whole
    req.on('data', (d) => {
      raw += d;
      // A hook's tool output can be large; anything past this is refused rather than held in memory.
      if (raw.length > MAX_BODY) {
        req.destroy();
        reject(new Error('request body too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
  });
}

/** A session's output: what it printed so far, then live lines; "end" once it has finished. */
function streamRun(id, req, res) {
  const r = runs.get(id);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
  if (!r) {
    const file = path.join(dirs.logs, `${id}.log`);
    const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').slice(-3000).map((t) => ({ k: 'text', t })) : [{ k: 'error', t: 'no such session' }];
    res.write(`event: backlog\ndata: ${JSON.stringify(lines)}\n\n`);
    return res.end('event: end\ndata: {}\n\n');
  }
  res.write(`event: backlog\ndata: ${JSON.stringify(r.log.lines)}\n\n`);
  if (r.endedAt) return res.end('event: end\ndata: {}\n\n');
  const fn = (line) => res.write(`data: ${JSON.stringify(line)}\n\n`);
  r.log.listeners.add(fn);
  const timer = setInterval(() => {
    if (r.endedAt) {
      res.end('event: end\ndata: {}\n\n');
      clearInterval(timer);
    }
  }, 2000);
  req.on('close', () => {
    r.log.listeners.delete(fn);
    clearInterval(timer);
  });
}

// ---------- start and stop ----------

/**
 * Keys only some roles get (config.json → secretEnv: { NAME: [roles] }), e.g. OPENAI_API_KEY for the planner's mockups.
 * From the server's environment (the /factory skill's session has it), else from ~/.collie-factory/env.json (yours,
 * chmod 600, never in the repo). Every other session has them taken out of its environment.
 */
function secretEnv() {
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(path.join(HOME, 'env.json'), 'utf8'));
  } catch {
    // no file: the environment only
  }
  const out = {};
  for (const [name, roles] of Object.entries(config.secretEnv ?? {})) {
    const value = process.env[name] || (typeof file[name] === 'string' ? file[name] : '');
    out[name] = { roles, value };
  }
  return out;
}

/** The env a session of `role` gets for the secret keys: its own keys, null for the rest (sessionEnv drops them). */
const secretsFor = (role) => Object.fromEntries(Object.entries(SECRET_ENV).map(([k, { roles, value }]) => [k, roles.includes(role) && value ? value : null]));

/** impeccable's CLI from the installed Claude Code plugin (the newest version), or `impeccable` on PATH. */
function findImpeccable() {
  const base = path.join(process.env.HOME ?? '', '.claude', 'plugins', 'cache', 'impeccable', 'impeccable');
  const cmp = (a, b) => a.localeCompare(b, undefined, { numeric: true });
  try {
    for (const v of fs.readdirSync(base).sort(cmp).reverse()) {
      const cli = path.join(base, v, 'skills', 'impeccable', 'scripts', 'impeccable');
      if (fs.existsSync(cli)) return cli;
    }
  } catch {
    // no plugin cache
  }
  return 'impeccable';
}

function testAccountSecrets() {
  try {
    const { accounts } = JSON.parse(fs.readFileSync(path.join(HOME, 'test-accounts.json'), 'utf8'));
    return Object.values(accounts).flatMap((a) => [a.password]);
  } catch {
    return [];
  }
}

async function shutdown(why) {
  if (stopping) return;
  stopping = true;
  console.log(`stopping (${why})…`);
  for (const r of runs.values()) r.handle?.kill('the factory stopped');
  await preview.stop('the factory stopped').catch(() => undefined);
  gcloudLogin.cancel();
  if (releases.busy()) console.warn('A deploy was running: its Cloud Build carries on. Check Cloud Run before deploying again.');
  const deadline = Date.now() + 10_000;
  while ([...runs.values()].some((r) => !r.endedAt) && Date.now() < deadline) await new Promise((ok) => setTimeout(ok, 250));
  recoverAfterRestart();
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 1));
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

async function main() {
  const auth = await gh.authStatus();
  if (!auth.ok) {
    console.error(`gh is not signed in:\n${auth.text}\nRun gh auth login, then start the factory again.`);
    process.exit(1);
  }
  health.gh = true;
  for (const t of ['gitleaks', 'osv-scanner', 'trivy', 'pnpm', 'semgrep']) if ((await run('which', [t])).code === 0) health.tools.push(t);
  await preview.cleanup(); // a factory that died may have left a preview running
  if (!DRY) await gh.ensureLabels().catch((err) => console.warn(`labels: ${err.message}`));
  // Always on 127.0.0.1, and with --lan on 0.0.0.0 too. The loopback listener comes first because it is what stops a
  // second factory: macOS lets a 0.0.0.0 and a 127.0.0.1 listener share a port, but not two on 127.0.0.1.
  // A failed listen emits 'error' unhandled, so the process stops here.
  const listen = (host) => new Promise((ok) => http.createServer(handleRequest).listen(config.port, host, ok));
  await listen('127.0.0.1');
  if (LAN) await listen('0.0.0.0');
  console.log(`\n  🏭 collie factory on http://127.0.0.1:${config.port}${DRY ? '   (DRY RUN: no merges, comments, labels or new issues)' : ''}`);
  if (LAN) console.log(`     on your network: ${lanUrls().join(', ') || 'no network address yet'} (a device needs the link with ?token= once; the token is in ${path.join(HOME, 'lan-token')})`);
  console.log(`     issues: ${config.issueRepo} with label "${config.label}" · state: ${STATE_FILE}`);
  console.log(`     collie root: ${COLLIE_ROOT} · machines: ${path.join(HOME, 'machines')}\n`);
  await poll();
  setInterval(poll, config.pollSeconds * 1000);
  setInterval(tick, 10_000);
  void refreshReleases();
  // Rereads Google Cloud (the cache is 2 min), only while a dashboard is open; one that connects later reads on connect.
  setInterval(() => { if (sse.size) void refreshReleases(); }, 10 * 60_000);
  setInterval(() => {
    for (const res of sse) res.write(': ping\n\n');
  }, 25_000);
  tick();
}

main();
