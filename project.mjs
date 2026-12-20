// One project's factory: its board (state.json), its GitHub issues and PRs, its CEO, plans, builds, QA, merges,
// audits, digests and setup. The server (server.mjs) owns what all projects share: the agents, the sessions, the
// preview, the dashboard. A job here is one issue: `state.jobs[job.id]`, where the id is the issue number, or
// "<repo>-<number>" when the project reads issues from all its repos (projects.mjs → jobId).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AgentTerminal, hookSettings, RunLog, sessionEnv, startSession, statuslineCommand } from './terminal.mjs';
import { attachmentsSection, chatFile, chatRefs, checkFiles, pickImages, pruneChatFiles, storeFiles } from './chatfiles.mjs';
import { createDigests } from './digest.mjs';
import { createFamily, editLinks, pickChildren, refOf } from './family.mjs';
import { createSource } from './source.mjs';
import { createExplorer } from './explore.mjs';
import { allLanded, approveTogether, builtTogether, baseCheck, baseOf as featureBaseOf, conflictFix, createFeatureBranches, deleteEmptyFeatureBranches, featureBranch, featureInPhases, featureReport, featureVars, openFeaturePrs, phaseFeature, previewAbout, previewRefs, sendBackRefusal, syncFeatureBranches } from './feature.mjs';
import { blockers, checksState, createGithub, isFactoryComment, STATUS_COLUMNS } from './github.mjs';
import { allMerged, namedPrs } from './landed.mjs';
import { gateEnv, gateFailure, gateNames, gatePlan, gatesCurrent, gatesFor, lateNames, laterNames, runGates, sameGate, stillFailing } from './gates.mjs';
import { createMachines } from './machines.mjs';
import { answersComment, answersText, commentsText, intakeIssueBody, MAX_REQUEST, normalizePlan, phaseIssue, phaseMark, planCall, planComment, planFromComment, planComments, planImages, planIntake, phaseMap, planPhases, planQuestions, planReplies, planWhy, recentChat, reviewText, supersededComment, withQuestions } from './plan.mjs';
import { auditTask, buildTask, CEO_SIGNATURE, ceoTask, continueTask, fixTask, gatesBlock, gateSteps, imagesNote, planTask, qaTask, repliesSince, reposBlock, reviewSendBack, rolePrompt, runtimeBlock, SHELL_RULE } from './prompts.mjs';
import { childRepos, dbNames, dbServer, hasRuntime, issueRepos, jobId, layout, localPath, mergeOrder, parentRepo, projectDir, repoBy, RUNTIME_FIELDS, runtimeEnv, saveProject, SOLO_AGENTS, validateRuntime } from './projects.mjs';
import { mergeReview, missingChecks, reviewGate } from './reviewgate.mjs';
import { joinLines, oneLine, parseReport, readReport, slug } from './util.mjs';
import { modelLabel, sessionModel } from './models.mjs';

const TALK_MS = 15 * 60_000; // a plan discussion or the setup talk waits this long for your next message
const TALK_MINUTES = 120; // and lasts at most this long in all
const MAX_CONTINUES = 1; // times a build that stopped before its PR is sent back to finish, before it waits for you
const LAND_WAIT_MS = 30 * 60_000; // a together-phase whose checks still run after QA lands on its own for this long
const SOLO = SOLO_AGENTS;

/** Why a session left no report: how it ended, else what was wrong with the report it wrote, else that it wrote none. */
export const whyNoReport = (res) => res.error || readReport(res.text).error || 'no JSON';

/**
 * def: the project.json. ctx: what the server shares (see server.mjs → ctx).
 */
export function createProject(initialDef, ctx) {
  const { config, FACTORY, HOME, DRY } = ctx;
  const project = { def: initialDef, dir: projectDir(HOME, initialDef.slug) };
  const def = () => project.def;
  const SLUG = initialDef.slug;
  const STATE_FILE = path.join(project.dir, 'state.json');
  const CHAT_FILES = path.join(project.dir, 'chat-files'); // the manager's attachments (chatfiles.mjs)
  const dirs = { evidence: path.join(project.dir, 'evidence'), audits: path.join(project.dir, 'audits'), digests: path.join(project.dir, 'digests') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const machines = createMachines({ project, home: HOME, factoryDir: FACTORY });
  const label = () => def().label;
  const gh = ctx.gh ?? createGithub({ label }); // ctx.gh: a test's fake
  const PLAN_LABEL = () => `${label()}:plan`; // plan first: you put it on an issue, or the CEO does at triage
  const NO_PLAN_LABEL = () => `${label()}:no-plan`; // you put it on an issue: built without a plan, whatever the CEO thinks
  const APPROVE_LABEL = () => `${label()}:plan-approved`; // you put it on an issue in Plan review: approved (the factory takes it off)
  const redact = ctx.redact;
  const { runs, busy } = ctx;
  const busyKey = (agent) => (SOLO.has(agent) ? `${agent}:${SLUG}` : agent);
  const footer = (what) => `<sub>${what} by the software factory${def().name ? ` (${def().name})` : ''}</sub>`;

  // ---------- state ----------

  let state = { jobs: {}, chat: [], ceo: { lastRun: 0, failedAt: 0 }, audits: [], pendingAudit: false, activity: [], costUsd: 0, pids: {}, setup: null };
  if (fs.existsSync(STATE_FILE)) state = { ...state, ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) };
  recoverAfterRestart();
  // a crash between storing a message's files and saving the state leaves a folder no message names
  pruneChat();
  let dirty = false;
  let removed = false; // killAll: the project is being taken off the factory

  // the code the Changes view and the Code view read: PRs at their heads, every repo at its default branch
  const source = createSource({ dir: project.dir, def, mainMinutes: config.explore?.mainMinutes ?? 10 });
  const digests = createDigests({
    gh, dir: dirs.digests, system: rolePrompt(FACTORY, 'digest', {}), askSystem: rolePrompt(FACTORY, 'digest-ask', {}), visualSystem: rolePrompt(FACTORY, 'digest-visual', {}),
    source, project: projectLine, claude: config.claude, model: config.model, digest: config.digest,
    env: sessionEnv(process.env, {}), redact,
    onChange: () => changed(),
    onCost: (usd) => (state.costUsd += usd),
    onError: (target, err) => activity(`✗ changes summary for ${target.replace(/^issue:/, '#')}: ${oneLine(err.message, 120)}`),
  });

  // The Code view (explore.mjs): every repo at its default branch, read-only, with Ask, Teach me, Key parts, diagrams,
  // Used in and walkthroughs.
  const explorer = createExplorer({
    source, def, dir: project.dir, project: projectLine, claude: config.claude, model: config.model, explore: { ...config.digest, ...config.explore },
    env: sessionEnv(process.env, {}), redact,
    askSystem: rolePrompt(FACTORY, 'explore-ask', {}), teachSystem: rolePrompt(FACTORY, 'explore-teach', {}), guideSystem: rolePrompt(FACTORY, 'explore-guide', {}),
    visualSystem: rolePrompt(FACTORY, 'explore-visual', {}), tourSystem: rolePrompt(FACTORY, 'explore-tour', {}),
    onCost: (usd) => {
      state.costUsd += usd;
      changed();
    },
  });

  // A hand-written parent PR's children (family.mjs), for its story; you correct a wrong match in state.links.
  const family = createFamily({ gh, childRepos: () => childRepos(def()) });

  /** Save (at the server's next flush) and tell the dashboards. save false: only live data changed. */
  function changed(save = true) {
    if (save) dirty = true;
    ctx.changed();
  }

  /** Writes state.json when something changed since the last flush. */
  function flush(force = false) {
    if (!dirty && !force) return;
    dirty = false;
    // A job's comments are fetched again on every poll, so they aren't saved.
    const jobsWithoutComments = Object.fromEntries(Object.entries(state.jobs).map(([n, { comments, ...j }]) => [n, j]));
    fs.writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify({ ...state, jobs: jobsWithoutComments }, null, 1));
    fs.renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
  }

  function activity(text) {
    state.activity.unshift({ at: Date.now(), text: redact(text) });
    state.activity.length = Math.min(state.activity.length, 150);
    console.log(`${new Date().toISOString().slice(11, 19)} [${SLUG}] ${text}`);
  }

  const ref = (job) => (def().issues.mode === 'all' ? `${job.repo.split('/').pop()}#${job.issue}` : `#${job.issue}`);

  function move(job, column, why) {
    job.column = column;
    job.why = why;
    job.updatedAt = Date.now();
    activity(`${ref(job)} → ${column}${why ? `: ${why}` : ''}`);
    syncLabels(job);
    const p = ctx.preview.current();
    if (['merged', 'closed'].includes(column) && p?.project === SLUG && p.job === job.id) void ctx.preview.stop(`${ref(job)} is ${column}`);
    changed();
  }
  const needsYou = (job, why) => move(job, 'needs-you', why);

  // ---------- GitHub: the status label ----------

  const statusLabel = (column) => (STATUS_COLUMNS[column] ? `${label()}:${column}` : null);
  const statusLabels = () => Object.keys(STATUS_COLUMNS).map(statusLabel);
  const labelQueue = new Map(); // job id → the promise of its last label sync, so edits to one issue run in order

  /** labels with an edit laid over them: its removals gone, its additions on */
  const overlay = (labels, e) => [...labels.filter((l) => !e.add.includes(l) && !e.remove.includes(l)), ...e.add];
  const NO_EDITS = { add: [], remove: [] };
  const MAX_LABEL_FAILS = 3;

  /**
   * Brings the issue's labels on GitHub in line with the board, in one edit: the label of its column (the other status
   * labels off), and the labels the factory was asked for (editLabels). Queued per issue; each sync reads the column
   * when it runs, so a quick succession of moves ends on the last one. A failure is retried by the next poll.
   */
  function syncLabels(job) {
    if (DRY || removed) return;
    queueLabels(job, async () => {
      const want = statusLabel(job.column);
      const have = job.ghLabels ?? [];
      const asked = job.labelEdits ?? NO_EDITS;
      const remove = [...statusLabels().filter((l) => l !== want && have.includes(l)), ...asked.remove];
      const add = [...(want && !have.includes(want) ? [want] : []), ...asked.add];
      try {
        if (add.length || remove.length) await gh.editLabels(job.repo, job.issue, add, remove);
        // what was asked for while this ran waits for the next sync (editLabels queued one), and stays on the board
        const left = job.labelEdits ?? NO_EDITS;
        const rest = { add: left.add.filter((l) => !asked.add.includes(l)), remove: left.remove.filter((l) => !asked.remove.includes(l)) };
        job.ghLabels = overlay(overlay(have, { add, remove }), rest);
        if (rest.add.length || rest.remove.length) job.labelEdits = rest;
        else delete job.labelEdits;
        job.ghStatus = want; // the status label the issue has on GitHub (null: none)
        job.ghStatusAt = Date.now();
        delete job.labelFails;
        changed();
      } catch (err) {
        activity(`${ref(job)}: could not set its labels (${[...add, ...remove.map((l) => `-${l}`)].join(', ')}): ${oneLine(err.message, 160)}`);
        // Pending labels keep the poll from reading GitHub's (see fresh): after a few failures GitHub's count again.
        if (job.labelEdits && (job.labelFails = (job.labelFails ?? 0) + 1) >= MAX_LABEL_FAILS) {
          activity(`${ref(job)}: gave up on its labels after ${MAX_LABEL_FAILS} tries; the board follows the labels on GitHub again`);
          delete job.labelEdits;
          delete job.labelFails;
        }
      }
    });
  }

  /** Runs a label sync after the issue's earlier ones; while any is pending, a poll's labels don't count (see fresh). */
  function queueLabels(job, edit) {
    const next = (labelQueue.get(job.id) ?? Promise.resolve()).then(edit);
    labelQueue.set(job.id, next);
    next.finally(() => labelQueue.get(job.id) === next && labelQueue.delete(job.id));
  }

  /**
   * Asks for labels other than the status one: the board has them at once, GitHub with the next sync. Kept until GitHub
   * has them; in a dry run, for good, laid over the labels GitHub lists (which never get them).
   */
  function editLabels(job, add, remove) {
    remove = remove.filter((l) => (job.ghLabels ?? []).includes(l));
    const was = job.labelEdits ?? NO_EDITS;
    job.labelEdits = { add: overlay(was.add, { add, remove }), remove: overlay(was.remove, { add: remove, remove: add }) };
    job.ghLabels = overlay(job.ghLabels ?? [], { add, remove });
    if (DRY) activity(`dry run: would label ${ref(job)} ${[...add.map((l) => `+${l}`), ...remove.map((l) => `-${l}`)].join(' ')}`);
    syncLabels(job);
  }

  /**
   * Why an issue in Needs info can go back to triage, or null: someone commented after the last comment the CEO read
   * (the CEO reads the thread), or someone took the needs-info label off. Both times are GitHub's, so a comment posted
   * while the CEO was still deciding counts, and the local clock doesn't matter.
   */
  function needsInfoAnswered(j, labels, fresh) {
    const [reply] = repliesSince(j, j.seenUntil ?? j.updatedAt);
    if (reply) return `${reply.author} replied on GitHub`;
    if (!DRY && fresh && j.ghStatus !== null && !labels.includes(statusLabel('needs-info'))) return 'the needs-info label was removed';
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
    if (state.setup?.running) state.setup = { ...state.setup, running: false, error: 'the factory restarted during the setup talk' };
  }

  // ---------- GitHub: the issues ----------

  let polling = false;
  let openIssues = new Map(); // issue repo → every open issue number there, for "Depends on #N"

  /** Ready, or Blocked while an issue it depends on (in the same repo) is still open. */
  function checkBlockers(j) {
    j.waitsFor = blockers(j.body, openIssues.get(j.repo) ?? new Set()).filter((n) => n !== j.issue);
    const col = j.waitsFor.length ? 'blocked' : 'ready';
    if (col !== j.column) move(j, col, j.waitsFor.length ? `waits for ${j.waitsFor.map((n) => `#${n}`).join(', ')}` : 'nothing to wait for any more');
  }

  async function poll() {
    if (polling || removed) return;
    polling = true;
    try {
      const listedAt = Date.now();
      const seen = new Set();
      const next = new Map();
      const lists = await Promise.all(issueRepos(def()).map(async (R) => [R, ...(await Promise.all([gh.openIssues(R), gh.openIssueNumbers(R)]))]));
      for (const [R, issues, numbers] of lists) {
        next.set(R, numbers);
        for (const i of issues) {
          const id = jobId(def(), R, i.number);
          seen.add(id);
          let j = state.jobs[id];
          if (!j) {
            j = state.jobs[id] = { id, repo: R, issue: i.number, column: 'inbox', repos: [], prs: [], runs: [], round: 0, createdAt: Date.now(), updatedAt: Date.now() };
            activity(`${ref(j)} arrived: ${i.title}`);
          }
          Object.assign(j, { title: i.title, body: i.body, url: i.url, author: i.author?.login });
          j.comments = (i.comments ?? []).map((c) => ({ author: c.author?.login ?? '?', at: Date.parse(c.createdAt), body: c.body ?? '', url: c.url, factory: isFactoryComment(c.body ?? '') }));
          const labels = (i.labels ?? []).map((l) => l.name);
          // Only a list fetched after the factory set the labels counts, or a label still being added would read as removed.
          // Labels the factory asked for and GitHub hasn't got yet (a failed edit, or a dry run) hold too.
          const fresh = !labelQueue.has(j.id) && !(j.labelEdits && !DRY) && listedAt > (j.ghStatusAt ?? 0);
          if (fresh) j.ghLabels = overlay(labels, j.labelEdits ?? NO_EDITS);
          if (j.column === 'needs-info') {
            const why = needsInfoAnswered(j, labels, fresh);
            if (why) move(j, 'inbox', why);
          }
          followPlan(j, labels, fresh);
          if (j.column === 'ready' || j.column === 'blocked') checkBlockers(j);
          // The labels on GitHub follow the board: repairs a failed sync, a restart, a label someone changed by hand.
          if ((fresh && statusLabels().some((l) => labels.includes(l) !== (l === statusLabel(j.column)))) || (j.labelEdits && !labelQueue.has(j.id))) syncLabels(j);
        }
      }
      // An issue filed while the lists were on their way (a plan's phases) is open, though they don't have it yet.
      const filedSince = (j) => j.createdAt > listedAt;
      for (const j of Object.values(state.jobs)) if (filedSince(j)) next.get(j.repo)?.add(j.issue);
      openIssues = next;
      retryLandings();
      for (const j of Object.values(state.jobs)) followPhases(j);
      for (const j of Object.values(state.jobs)) {
        // being merged or closed (whileEnding): its merge may close the issue first, and finish moves it
        if (seen.has(j.id) || filedSince(j) || ending.has(j.id) || ['merged', 'closed'].includes(j.column)) continue;
        runs.get(j.run)?.handle?.kill('the issue was closed or lost its label');
        move(j, 'closed', 'closed on GitHub, or the factory label was removed');
        // closed, not just unlabelled: its open phases close too. A full list (openIssueNumbers' 1000) can't tell.
        const open = next.get(j.repo);
        if (j.phases && open && open.size < 1000 && !open.has(j.issue)) void closePhases(j);
      }
      // Finished work leaves the board after a week.
      for (const j of Object.values(state.jobs)) if (['merged', 'closed'].includes(j.column) && Date.now() - j.updatedAt > 7 * 86_400_000) delete state.jobs[j.id];
      health = { ...health, lastPoll: Date.now(), pollError: '' };
      void checkLanded();
      syncFeatures();
    } catch (err) {
      health = { ...health, pollError: oneLine(err.message, 300) };
    } finally {
      polling = false;
      changed();
    }
  }
  let health = { lastPoll: 0, pollError: '' };

  // ---------- work merged by hand on GitHub ----------
  // An issue whose pull requests were all merged outside the factory is done: the factory closes it instead of waiting.
  // It waits on its own PRs, or else on the PRs its title names ("Resolve conflicts on api PR #102"), but only those
  // still open when the factory first looked: a title pointing at an already merged PR is a follow-up, not done.

  const LANDED_EVERY = 5 * 60_000;
  const ending = new Set(); // job ids being merged or closed right now: by approve, by Close issue, or merged by hand
  const answering = new Set(); // job ids whose answers to the plan's questions are being posted right now
  const intaking = new Set(); // plan requests from the chat being filed as issues right now
  /** The plan request a route names ({ id }), or an error. */
  const planMsg = (b) => state.chat.find((x) => x.id === String(b.id ?? '') && x.mode === 'plan') ?? (() => { throw new Error('no such plan request'); })();
  let landedAt = 0;
  let landing = false; // a check still waiting on GitHub after 5 minutes: the next one doesn't start beside it
  const done = (job) => ['merged', 'closed'].includes(job.column);
  const settled = (job) => job.run || ending.has(job.id) || done(job);

  /** Runs fn with the issue marked as ending, so a second approve, close or landed check can't act on it meanwhile. */
  async function whileEnding(job, fn) {
    if (ending.has(job.id)) throw new Error(`${ref(job)} is being merged or closed right now`);
    ending.add(job.id);
    try {
      return await fn();
    } finally {
      ending.delete(job.id);
    }
  }

  /**
   * Runs after a poll, off its path, every 5 minutes: one list of open PRs per repo, then a `gh pr view` only for a
   * watched PR that is not open (merged, closed, or past the list's 100).
   */
  async function checkLanded() {
    if (landing || removed || Date.now() - landedAt < LANDED_EVERY) return;
    landing = true;
    landedAt = Date.now();
    try {
      const jobs = Object.values(state.jobs).filter((j) => !settled(j) && (j.prs.length || j.watchPrs?.length !== 0));
      if (!jobs.length) return;
      const lists = await Promise.all(def().repos.map((r) => gh.openPrs(r.github).then((l) => new Set(l.map((p) => p.number)), () => null)));
      const open = new Map(def().repos.map((r, i) => [r.github, lists[i]]));
      // always a promise: closeIfLanded chains .catch on it
      const stateOf = async (p) => (open.get(p.repo)?.has(p.number) ? 'OPEN' : gh.prState(p.repo, p.number));
      await Promise.all(jobs.map((job) => closeIfLanded(job, stateOf).catch((err) => console.error(`${SLUG} ${ref(job)}: could not check whether its pull requests were merged: ${oneLine(err.message)}`))));
    } finally {
      landing = false;
    }
  }

  async function closeIfLanded(job, stateOf) {
    if (!job.prs.length && !job.watchPrs) {
      const refs = namedPrs(job.title, def().repos);
      // A PR that can't be looked up (a typo, a deleted repo) is not waited on, rather than failing every check.
      const states = await Promise.all(refs.map((r) => stateOf(r).catch(() => null)));
      job.watchPrs = refs.filter((r, i) => states[i] === 'OPEN'); // open ones only, so none of them is merged yet
      return changed();
    }
    const watched = job.prs.length ? job.prs : job.watchPrs;
    if (!allMerged(await Promise.all(watched.map(stateOf))) || settled(job)) return; // settled: it changed while we asked
    const links = watched.map((p) => p.url ?? `https://github.com/${p.repo}/pull/${p.number}`);
    const comment = `Closed by the software factory: every pull request it waited on is merged (${links.join(', ')}), the last of them on GitHub outside the factory.`;
    await whileEnding(job, () => finish(job, 'merged', comment, `merged on GitHub by hand: ${watched.map(refOf).join(', ')}`));
  }

  /** The end of an issue: closed on GitHub with a comment, off the board's open columns, its branches cleaned up. */
  async function finish(job, column, comment, why) {
    if (!DRY) await gh.closeIssue(job.repo, job.issue, comment);
    move(job, column, why);
    queueBranchCleanup(job);
  }

  // ---------- the scheduler: what this project has for a free agent ----------

  /** The next thing `agent` can do here, as a function that starts it; null when there is nothing. */
  function pickWork(agent) {
    if (state.paused || removed) return null;
    // an issue being merged or closed (whileEnding) is not started meanwhile
    const jobs = Object.values(state.jobs).filter((j) => !j.run && !ending.has(j.id));
    const active = ctx.activeAgents();
    const available = (name) => active.includes(name) && !busy[name];
    // 1. Finishing work first. A fix goes to the agent who built it, when they can take it; to anyone, when they can't.
    // A fix with no PR finishes work committed only on its developer's machine: anyone else just while they're off.
    // A plan's feature branch is fixed from GitHub (startFix: never a local branch), as a PR's is.
    const fix = jobs.find((j) => j.column === 'fixing' && (j.agent === agent || (!available(j.agent) && (j.prs.length > 0 || j.feature || !active.includes(j.agent)))));
    if (fix) return () => startFix(fix, agent);
    // 2. QA by someone other than the developer; the developer too, alone or after 10 minutes with nobody else free.
    const qa = jobs.find((j) => j.column === 'qa' && (j.agent !== agent || active.length === 1 || Date.now() - j.updatedAt > 600_000));
    if (qa) return () => startQa(qa, agent);
    // 3. Plans: a revision or a talk goes to the agent who wrote the plan (its session resumes), or anyone when they're off.
    const plan = jobs.find((j) => j.column === 'planning' && (!j.plan?.agent || j.plan.agent === agent || !available(j.plan.agent)));
    if (plan) return () => startPlan(plan, agent);
    if (state.pendingAudit) return () => startAudit(agent);
    // 4. New work: issues others wait for first, then the oldest.
    const waitedOn = (j) => Object.values(state.jobs).filter((o) => o.repo === j.repo && o.waitsFor?.includes(j.issue)).length;
    // An issue that asks for a plan is never built without an approved one, whichever way it reached Ready.
    // A together-phase waits while its plan's feature branch is being fixed: it would build on a branch about to change.
    const parentFixing = (j) => !!featureOf(j) && parentOf(j)?.column === 'fixing';
    const ready = jobs.filter((j) => j.column === 'ready' && (!wantsPlan(j) || j.plan?.approved) && !parentFixing(j)).sort((a, b) => waitedOn(b) - waitedOn(a) || a.createdAt - b.createdAt || a.issue - b.issue)[0];
    if (ready) return () => startBuild(ready, agent);
    return null;
  }

  /** How long the oldest piece of work here has waited (the server serves the project waiting longest first). */
  function oldestWaiting() {
    const waiting = Object.values(state.jobs).filter((j) => !j.run && ['fixing', 'qa', 'planning', 'ready'].includes(j.column));
    return waiting.length ? Math.min(...waiting.map((j) => j.updatedAt)) : Infinity;
  }

  // ---------- sessions ----------

  /** The images pasted into these issues, downloaded for one session (their GitHub links need a login). */
  async function issueImages(jobs, dir, log) {
    const out = [];
    for (const j of jobs) {
      const text = [j.body, ...(j.comments ?? []).filter((c) => !c.factory).map((c) => c.body)].join('\n');
      const got = await gh.downloadAttachments(text, path.join(dir, `issue-${j.id}`)).catch((err) => {
        log.push('error', `✗ could not download ${ref(j)}'s images: ${oneLine(err.message)}`);
        return [];
      });
      if (got.length) log.push('system', `📎 ${ref(j)}: ${got.length} image${got.length > 1 ? 's' : ''} from the issue saved for this session`);
      out.push(...got.map((g) => ({ ...g, issue: j.issue })));
    }
    return out;
  }

  /** A session's record: its log file, its place in the dashboard's session list and in its issue's. */
  function createRun(kind, agent, job) {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
    const id = `${stamp}-${SLUG}-${kind}${job ? `-${job.id}` : ''}-${agent}`;
    const log = new RunLog(path.join(ctx.dirs.logs, `${id}.log`), redact);
    const r = { id, project: SLUG, kind, agent, issue: job?.issue ?? null, job: job?.id ?? null, log, term: null, now: null, handle: null, startedAt: Date.now(), endedAt: null, ok: null, cost: 0 };
    runs.set(id, r);
    job?.runs.push({ id, kind, agent, at: r.startedAt });
    return r;
  }

  const read = (file) => fs.readFileSync(path.join(FACTORY, file), 'utf8').trim();
  /** A project file (brief.md, security.md, security-baseline.md), or the factory's default. */
  const projectFile = (name, fallback) => {
    const f = path.join(project.dir, name);
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : fallback ? read(fallback) : '';
  };

  /** What the role prompts get filled in with, for a session of `agent` on machine `index` working in `cwd`. */
  function promptVars(o, cwd, index, env) {
    const d = def();
    const p = machines.ports(index);
    const feature = o.job && featureOf(o.job);
    const stack = Object.entries(p).map(([k, port]) => `${k} http://localhost:${port}`).join(', ') || 'none: this project has no run setup';
    return {
      AGENT: o.agent, PROJECT: d.name, ISSUE_REPOS: issueRepos(d).join(', '), ISSUE_REPO: o.job?.repo ?? issueRepos(d)[0],
      ISSUE_REF: o.job ? `${o.job.repo}#${o.job.issue}` : '', ISSUE: o.job?.issue ?? '', BRANCH: o.job?.branch ?? '', WORKDIR: cwd, LABEL: label(),
      ...featureVars(feature), // PR_BASE, DIFF_BASE, REVIEW_SCOPE: a together-phase works against its feature branch
      REPOS: reposBlock(d, cwd),
      RUNTIME: runtimeBlock(d, {
        ports: p, db: { ...dbNames(d, o.agent), server: dbServer(d, o.agent, index) }, env: runtimeEnv(d, o.agent, index),
        start: d.runtime?.start ? machines.fill(d.runtime.start, o.agent, index) : '', stop: d.runtime?.stop ? machines.fill(d.runtime.stop, o.agent, index) : '',
        accounts: hasAccounts,
      }),
      WORKERS: ctx.activeAgents().length, MAX_WORKERS: ctx.MAX_WORKERS, TOOLS: ctx.health.tools.join(', ') || 'none found',
      OUT_DIR: env.FACTORY_OUT, IMPECCABLE: ctx.IMPECCABLE, SHELL_RULE, REVIEW: read('review.md'),
      QA_BRIEF: projectFile('brief.md', 'qa-brief.md'), SECURITY_RULES: read('security-rules.md'), SECURITY_BASELINE: projectFile('security-baseline.md', 'security-baseline.md'),
      SECURITY_NOTES: projectFile('security.md') || '(not described yet: work out what the app is from its code)', STACK: stack,
      FILE_WHERE: d.issues.mode === 'all' ? `any of ${issueRepos(d).join(', ')}: give each new issue a "repo" (the one whose code it mostly changes).` : `${d.issues.repo} (every issue goes there).`,
      ...gateSteps(d.runtime?.gates, { later: o.job ? laterOf(o.job) : [], feature, repos: d.repos.map((r) => r.name) }), // QA_GATES, DEV_GATES
      PREVIEW_INDEX: ctx.preview.index, MACHINES: `${ctx.agentIndex(config.agents[0])}–${ctx.agentIndex(config.agents.at(-1))}`, LOCALS: d.repos.map((r) => `${r.name}: ${localPath(r) ?? '(none)'}`).join('; '),
    };
  }

  /**
   * Runs one session on an agent's machine: prepare the worktrees, start Claude Code with the role prompt, the guard
   * hook and (except for the CEO) the Playwright browser, wait for it, stop the machine's stack, then `after`.
   */
  function launch(o) {
    const r = createRun(o.kind, o.agent, o.job);
    // a resumed conversation stays on its model (o.resumeModel), whatever its kind runs on now
    r.session = sessionModel(config, o.kind, o.resume ? o.resumeModel : undefined);
    r.term = new AgentTerminal(redact); // an agent session has a terminal; a preview's output is only its log
    const { id, log } = r;
    const dir = path.join(ctx.dirs.runs, id);
    fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'out'), { recursive: true }); // what the session makes for the factory (the planner's mockups)
    const key = busyKey(o.agent);
    busy[key] = id;
    if (o.job) o.job.run = id;
    activity(`${o.agent} started ${o.kind}${o.job ? ` on ${ref(o.job)}` : ''}`);
    changed();

    (async () => {
      let res = { ok: false, text: '', error: '', costUsd: 0 };
      let report = null;
      let shots = [];
      let aborted = false;
      let cwd = '';
      let pre = '';
      let started = false; // Claude Code was started: only such a run counts in what each model costs
      const index = SOLO.has(o.agent) ? 0 : ctx.agentIndex(o.agent);
      try {
        if (o.before && (await o.before(log))) aborted = true;
        else {
          await cleanBranches(o.agent, log);
          cwd = await machines.prepare(o.agent, o.plan ?? {}, index, (t) => log.push('system', t));
          // Work the factory does itself on the prepared machine before the session (QA: the gates), its output in the
          // session's terminal. true: it ended the run (handled already, as `before` does), { ok: true } when that is
          // all the run had to do; else text for the prompt.
          if (o.prepared) {
            // Stop, a closed issue or the factory stopping kills this work as it would the session
            const stop = new AbortController();
            r.handle = { kill: () => stop.abort() };
            const note = (t, now = t) => {
              log.push('system', t);
              r.term.note(t);
              r.now = { text: now, at: Date.now() };
              changed(false);
            };
            const out = (t) => r.term.write(t.replace(/\r?\n/g, '\r\n'));
            // its commands run in their own process groups: kept with the session's, so a restart after a crash stops them
            const onSpawn = (pid) => {
              state.pids[id] = pid;
              changed();
            };
            try {
              pre = await o.prepared({ cwd, index, log, note, out, onSpawn, signal: stop.signal });
            } finally {
              delete state.pids[id];
              r.handle = null;
              r.now = null;
            }
          }
          if (pre === true || pre?.ok) {
            aborted = true;
            res.ok = pre !== true;
          }
        }
        if (!aborted) {
          const images = await issueImages(o.job ? [o.job] : (o.issues ?? []), path.join(dir, 'issue-images'), log);
          const env = { ...machines.env(o.agent, index), ...ctx.secretsFor(o.role), FACTORY_ROLE: o.role, FACTORY_ISSUE: String(o.job?.issue ?? ''), FACTORY_OUT: path.join(dir, 'out'), FACTORY_BRANCH: o.job?.branch ?? '' };
          const files = { system: path.join(dir, 'system.md'), settings: path.join(dir, 'settings.json'), mcp: path.join(dir, 'mcp.json') };
          fs.writeFileSync(files.system, rolePrompt(FACTORY, o.template, promptVars(o, cwd, index, env)) + (DRY && o.role === 'dev' ? '\n\nDRY RUN: open every pull request as a draft (gh pr create --draft).\n' : ''));
          // Claude Code reports each step to /api/hooks/<token>; the guard checks every tool call before it's approved.
          const token = crypto.randomUUID();
          const hookUrl = `http://127.0.0.1:${config.port}/api/hooks/${token}`;
          const guardCommand = `node ${JSON.stringify(path.join(FACTORY, 'bin', 'guard.mjs'))}`;
          fs.writeFileSync(files.settings, JSON.stringify(hookSettings({ hookUrl, guardCommand, statuslineCommand: statuslineCommand(FACTORY, hookUrl) }), null, 2));
          const browser = !SOLO.has(o.role);
          if (browser) fs.writeFileSync(files.mcp, JSON.stringify({ mcpServers: { playwright: { command: 'npx', args: ['-y', '@playwright/mcp@latest', '--headless', '--isolated', '--output-dir', path.join(dir, 'shots')] } } }, null, 2));
          r.handle = startSession({
            claude: config.claude, cwd, env, prompt: o.prompt + (pre || '') + imagesNote(images, chatImages(o.job)), log, terminal: r.term, token,
            onActivity: (now) => {
              r.now = now;
              changed(false); // only the dashboards need it: nothing in state.json changed
            },
            systemFile: files.system, settingsFile: files.settings, mcpFile: browser ? files.mcp : null,
            resume: o.resume, ...r.session,
            disallowedTools: o.role === 'ceo' ? ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Task', 'Agent'] : o.role === 'setup' ? ['Edit', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch'] : [],
            timeoutMs: (o.minutes ?? config.sessionMinutes[o.kind] ?? 90) * 60_000, talkingMs: o.talkingMs, endOnReport: !!o.talkingMs,
          });
          started = true;
          state.pids[id] = r.handle.pid;
          changed();
          res = { ...(await r.handle.done), model: r.session.model }; // the model a resumed session keeps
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
        if (started) {
          const use = ((state.usage ??= {})[`${o.kind} · ${modelLabel(r.session)}`] ??= { runs: 0, ok: 0, cost: 0 }); // what each model costs, per kind
          use.runs += 1;
          use.ok += res.ok ? 1 : 0;
          use.cost += r.cost;
        }
        busy[key] = null;
        log.close();
        ctx.trimRuns();
      }
      // an issue closed while its session ran (on GitHub, or with its plan) stays closed: nothing moves it back
      if (!aborted && !ctx.stopping() && !removed && !(o.job && done(o.job))) {
        try {
          await o.after(res, report, shots, r);
        } catch (err) {
          activity(`✗ after ${o.kind}${o.job ? ` ${ref(o.job)}` : ''}: ${err.message}`);
          if (o.job) needsYou(o.job, `the factory failed after the ${o.kind}: ${oneLine(err.message)}`);
        }
      }
      if (o.job) o.job.run = null;
      changed();
      ctx.scheduleTick();
    })();
    return r;
  }

  const base = (r) => `origin/${r.defaultBranch}`;
  const allRepos = () => Object.fromEntries(def().repos.map((r) => [r.name, { detach: base(r) }]));
  const repoOf = (github) => repoBy(def(), github);

  // ---------- plan ----------
  // An issue with the <label>:plan label gets a plan before anyone builds it: a read-only session writes it (mockups
  // when the UI changes), the factory posts it on the issue, and it waits in Plan review. A reply on the issue, a note
  // from the dashboard or a talk in the terminal makes a new version; the approve label or the dashboard approves it,
  // and it goes to Ready with the plan for the builder. A plan edited on GitHub after approval waits for you again.

  const labelCall = (j) => planCall(j.ghLabels ?? [], { plan: PLAN_LABEL(), noPlan: NO_PLAN_LABEL() });
  const wantsPlan = (j) => labelCall(j) === true;
  // why an issue that waited for a plan goes on without one
  const noPlanWhy = (j) => (labelCall(j) === false ? `the ${NO_PLAN_LABEL()} label skips the plan` : `the ${PLAN_LABEL()} label was removed`);
  /** The labels' call changed, or you made one: the route the issue had is forgotten with who asked for it. */
  const noPlan = (j, column, why) => {
    delete j.planAsk;
    move(j, column, why);
  };
  // the route can change until a plan is approved or anything is built
  const canReroute = (j, columns) => !j.run && !j.prs.length && !j.plan?.approved && !j.part && columns.includes(j.column); // a phase's plan is its parent's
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
    const approveLabel = fresh && !DRY && labels.includes(APPROVE_LABEL());
    if (approveLabel) {
      // An event, not a state: taken off again, so it can't approve a later version nobody has read. Also while a plan
      // session runs: kept until it ends, it would approve the version that session is about to post.
      editLabels(j, [], [APPROVE_LABEL()]);
      if (j.run || j.column !== 'plan-review') activity(`${ref(j)}: ${APPROVE_LABEL()} ignored: no plan waits for approval`);
    }
    if (j.run) return;
    const gone = fresh && !wantsPlan(j);
    if (j.column === 'plan-review') {
      const edited = currentPlanText(j);
      if (edited !== null) j.plan.text = edited; // your edit on GitHub, if you made one
      if (approveLabel) return approvePlan(j, 'with the label on GitHub');
      const [reply] = repliesSince(j, j.plan.seenUntil);
      if (reply) return move(j, 'planning', `${reply.author} replied on GitHub`);
      if (gone) return noPlan(j, 'ready', `${noPlanWhy(j)}: it is built without the plan`);
      return;
    }
    if (['ready', 'blocked'].includes(j.column) && !j.prs?.length) {
      if (j.plan?.approved) {
        const now = currentPlanText(j);
        if (now !== null && now !== j.plan.text) {
          Object.assign(j.plan, { text: now, approved: null });
          return move(j, 'plan-review', 'the plan was edited after approval: approve it again');
        }
      } else if (fresh && wantsPlan(j)) return move(j, 'planning', `the ${PLAN_LABEL()} label asks for a plan first`);
    }
    if (j.column === 'planning' && gone && !j.plan?.text) noPlan(j, 'ready', noPlanWhy(j));
  }

  function startPlan(job, agent) {
    // What you asked for from the dashboard, if anything: kept until a session answers it, so a retry still has your note.
    const { discuss = false, note = '', answers = '', comments = '', asked = [] } = job.planRequest ?? {};
    const resumed = agent === job.plan?.agent && !!job.plan?.session;
    const seen = newestCommentAt(job); // a later comment is a reply to this version
    move(job, 'planning', discuss ? `${agent} waits for you in the terminal` : `${agent} is ${job.plan?.text ? 'revising' : 'writing'} the plan${resumed ? ' (same session)' : ''}`);
    launch({
      kind: 'plan', role: 'plan', template: 'planner', agent, job, plan: allRepos(), resume: resumed ? job.plan.session : undefined, resumeModel: job.plan?.model,
      prompt: planTask(job, { resumed, discuss, note, answers, comments }), talkingMs: discuss ? TALK_MS : undefined, minutes: discuss ? TALK_MINUTES : undefined,
      after: (res, report, shots, r) => afterPlan(job, agent, res, report, r, { seen, discuss, resumed, asked }),
    });
  }

  async function afterPlan(job, agent, res, report, r, { seen, discuss, resumed, asked = [] }) {
    job.plan ??= {};
    if (res.sessionId) Object.assign(job.plan, { session: res.sessionId, model: res.model });
    job.plan.agent = agent;
    if (discuss) delete job.planRequest; // a talk isn't started again on its own
    if (res.error === 'stopped by you') return; // the stop already put it in Needs you
    if (!report?.plan) {
      if (resumed && !res.ok && !res.text) job.plan.session = null; // couldn't be resumed: a fresh session next time
      // seenUntil stays: a reply on GitHub that the talk didn't settle still asks for a new version.
      if (discuss && job.plan.text) return move(job, 'plan-review', 'the talk ended without a new version: the plan is unchanged');
      job.planRetries = (job.planRetries ?? 0) + 1;
      if (job.planRetries < 2) return move(job, 'planning', `the plan session ended without a plan (${whyNoReport(res)}); trying again`);
      return needsYou(job, `the plan session ended twice without a plan (${whyNoReport(res)})`);
    }
    job.planRetries = 0;
    delete job.planRequest;
    const version = (job.plan.version ?? 0) + 1;
    // The questions as a list (the answer panel's), and the plan's Open questions section written from it.
    const ask = planQuestions(report.questions, redact);
    const written = normalizePlan(redact(String(report.plan)));
    const text = Array.isArray(report.questions) ? withQuestions(written, ask) : written;

    // Images: copied next to the QA evidence (the dashboard and the builder read them there), and uploaded for the comment.
    // One the planner kept from the last version is that version's image again: nothing copied or uploaded twice.
    const folder = `plan-v${version}`;
    const local = path.join(dirs.evidence, job.id, folder);
    fs.mkdirSync(local, { recursive: true });
    const images = [];
    for (const m of planImages(report.images, [path.join(ctx.dirs.runs, r.id), path.join(dirs.evidence, job.id)])) {
      const kept = (job.plan.images ?? []).find((x) => realpath(x.file) === m.file); // m.file is a real path
      if (kept) {
        images.push({ ...kept, caption: redact(m.caption) || kept.caption });
        continue;
      }
      const name = `${String(images.length + 1).padStart(2, '0')}${path.extname(m.file).toLowerCase()}`;
      const file = path.join(local, name);
      fs.copyFileSync(m.file, file);
      const url = DRY ? null : await gh.uploadEvidence(job.repo, `issue-${job.issue}/${folder}/${name}`, fs.readFileSync(file)).catch((err) => {
        activity(`${ref(job)}: could not upload plan image ${name}: ${oneLine(err.message, 160)}`);
        return null;
      });
      images.push({ folder, name, caption: redact(m.caption), file, url });
    }

    const previous = job.plan.commentUrl ? { version: job.plan.version, text: job.plan.text, url: job.plan.commentUrl } : null;
    // Its answers to your questions on passages of the last version (none asked: none kept from an older round).
    const replies = planReplies(report.replies, asked, redact);
    const body = redact(planComment({ version, text, images, agent, approveLabel: APPROVE_LABEL(), mockupsMissing: !!report.mockupsMissing, replies }));
    fs.writeFileSync(path.join(local, 'plan.md'), body);
    let commentUrl = null;
    if (!DRY) {
      commentUrl = await gh.comment(job.repo, job.issue, body);
      if (previous) await gh.editComment(previous.url, redact(supersededComment({ ...previous, newUrl: commentUrl }))).catch((err) => activity(`${ref(job)}: could not mark plan v${previous.version} superseded: ${oneLine(err.message, 160)}`));
    }
    Object.assign(job.plan, {
      // posted: the plan as the comment carries it (cut when long); original: the whole plan it stands for (currentPlanText).
      version, text, original: text, posted: planFromComment(body), images, commentUrl, at: Date.now(), seenUntil: seen, approved: null,
      summary: redact(String(report.summary ?? '')), ask, questions: ask.length, mockupsMissing: !!report.mockupsMissing, replies,
    });
    if (Array.isArray(report.repos)) job.repos = report.repos;
    const q = job.plan.questions;
    move(job, 'plan-review', `plan v${version} ready${q ? `: ${q} open question${q > 1 ? 's' : ''}` : ''}`);
  }

  /**
   * You approved the plan: the text as it stands now (yours, if you edited it on GitHub) is what gets built. A plan of
   * two or more phases is built together on a feature branch (`together`, the default) or each phase on its own.
   */
  function approvePlan(job, how, { together = true, later = null } = {}) {
    if (later) job.later = later;
    job.plan.text = currentPlanText(job) ?? job.plan.text;
    job.plan.approved = { at: Date.now(), how }; // what was approved is job.plan.text: an edit after this clears it
    const phases = planPhases(job.plan.text);
    if (phases.length > 1 && !DRY) {
      job.phases = phases.map(({ n, title, dependsOn }) => ({ n, title, dependsOn, issue: null }));
      if (together) job.feature = { branch: featureBranch(job), at: Date.now(), repos: {} };
      move(job, 'phases', `plan v${job.plan.version} approved ${how}: ${together ? `creating ${job.feature.branch}, then ` : ''}filing its ${phases.length} phases as issues`);
      return void splitPlan(job);
    }
    if (phases.length > 1) activity(`dry run: would file ${ref(job)}'s ${phases.length} phases as issues; it is built as one`);
    if (!DRY) gh.comment(job.repo, job.issue, `Plan v${job.plan.version} approved ${how}. The next free agent builds it.\n\n${footer('Posted')}`).catch((err) => activity(`${ref(job)}: could not post the approval: ${oneLine(err.message, 160)}`));
    move(job, 'ready', `plan v${job.plan.version} approved ${how}`);
    checkBlockers(job);
  }

  // ---------- a plan built in phases ----------
  // An approved plan with two or more phases is filed as one issue per phase ("Part of #N", "Depends on" the phases
  // before it), each built, tested and merged on its own; the plan's issue waits in Blocked and closes when all are merged.

  const splitting = new Set(); // job ids whose phases are being filed right now
  const phaseJob = (j, p) => (p.issue ? state.jobs[jobId(def(), j.repo, p.issue)] ?? null : null);
  const parentOf = (j) => (j.part ? state.jobs[jobId(def(), j.repo, j.part.of)] ?? null : null);
  /** The feature branch a phase builds on and lands on (its plan was approved together), or null. */
  const featureOf = (j) => phaseFeature(j, parentOf(j));
  /** The branch the job's work starts from and its PRs target in repo `r`. */
  const baseOf = (j, r) => featureBaseOf(j, parentOf(j), r);
  /** The branch PR `p` (its prView `v`) goes into: GitHub's word for it, else where it should go. */
  const prBase = (j, p, v) => v.baseRefName || baseOf(j, repoOf(p.repo) ?? { defaultBranch: 'main' });

  /**
   * Files the phases not filed yet, in order (each names the issues of the phases it depends on). Built together, the
   * feature branch comes first, in every repo: a failure waits for you, and Try again creates the rest.
   */
  async function splitPlan(job) {
    if (splitting.has(job.id)) return;
    splitting.add(job.id);
    try {
      if (job.feature) {
        try {
          await createFeatureBranches({ gh, repos: def().repos, feature: job.feature });
        } catch (err) {
          changed();
          return needsYou(job, `could not create the feature branch ${job.feature.branch}: ${oneLine(err.message, 200)}. Try again creates the rest`);
        }
      }
      const phases = planPhases(job.plan.text);
      const total = job.phases.length;
      // what the plan's issue itself waits for ("Depends on #N" on it) holds its first phases back too
      const outside = blockers(job.body, openIssues.get(job.repo) ?? new Set()).filter((n) => n !== job.issue);
      for (const p of job.phases) {
        if (p.issue) continue;
        // filed before, its number never saved (GitHub made it, then the call failed; or a restart): the poll has it
        const before = Object.values(state.jobs).find((o) => o.repo === job.repo && !o.part && !['merged', 'closed'].includes(o.column) && String(o.body ?? '').startsWith(phaseMark(job.issue, p.n)));
        if (before) {
          Object.assign(before, { part: { of: job.issue, n: p.n, total, title: p.title }, repos: job.repos ?? [] });
          p.issue = before.issue;
          if (before.column === 'inbox') move(before, 'ready', `phase ${p.n} of ${total} of ${ref(job)}`);
          checkBlockers(before);
          continue;
        }
        const deps = p.dependsOn.length ? p.dependsOn.map((d) => job.phases.find((x) => x.n === d)?.issue).filter(Boolean) : outside;
        const { title, body } = phaseIssue({ parent: job, phase: phases[p.n - 1], total, deps }); // the plan is frozen once filed
        const column = deps.length ? 'blocked' : 'ready';
        const child = await fileIssue(job.repo, { title, body, labels: [label(), statusLabel(column)], column, repos: job.repos ?? [], part: { of: job.issue, n: p.n, total, title: p.title } });
        p.issue = child.issue;
        checkBlockers(child);
        activity(`${ref(child)} filed: phase ${p.n} of ${total} of ${ref(job)}`);
      }
      const list = job.phases.map((p) => `- #${p.issue}: phase ${p.n}, ${p.title}`).join('\n');
      const how = job.feature
        ? `Each phase is built from the feature branch \`${job.feature.branch}\` (in every repo) and lands there after its own QA, not on the default branch. When every phase has landed, the factory opens one pull request per changed repo from that branch, tests the whole feature once more, and it is merged on your approval. This issue closes then.`
        : 'This issue closes when all of them are merged.';
      gh.comment(job.repo, job.issue, `Plan v${job.plan.version} approved ${job.plan.approved.how}. It is built in ${total} phases, one issue each:\n\n${list}\n\n${how}\n\n${footer('Posted')}`).catch((err) => activity(`${ref(job)}: could not post the phases: ${oneLine(err.message, 160)}`));
      move(job, 'phases', `built in ${total} phases${job.feature ? ` on ${job.feature.branch}` : ''}: ${job.phases.map((p) => `#${p.issue}`).join(', ')}`);
    } catch (err) {
      const filed = job.phases.filter((p) => p.issue).length;
      needsYou(job, `could not file the plan's phases as issues (${filed} of ${job.phases.length} filed): ${oneLine(err.message, 160)}. Try again files the rest`);
    } finally {
      splitting.delete(job.id);
    }
  }

  /** Each poll: a plan's issue follows its phases, and closes when every one of them is merged. */
  function followPhases(j) {
    if (!j.phases || settled(j) || splitting.has(j.id)) return;
    if (j.phases.some((p) => !p.issue)) {
      if (j.column === 'phases' && !DRY) void splitPlan(j); // filing stopped by a restart
      return;
    }
    const kids = j.phases.map((p) => [p, phaseJob(j, p)]);
    for (const [p, k] of kids) if (k?.column === 'merged') p.merged = true; // a merged phase leaves the board after a week
    if (j.feature) {
      // landed on the feature branch: the parent says how far it is, and opens the feature's PRs when all are in
      const landed = j.phases.filter((p) => p.merged).length;
      // all landed: the feature's PRs open (or are open, and the parent is an ordinary job now)
      if (landed === j.phases.length) return j.column === 'phases' ? void openFeature(j) : undefined;
      const status = `${landed} of ${j.phases.length} phases landed on ${j.feature.branch}`;
      if (j.column === 'phases' && landed && j.why !== status) {
        j.why = status;
        changed();
      }
      // a phase landed since the drafts were last opened: a draft feature PR in each repo now ahead (or kept up to date);
      // after a failure, not before draftRetryAt
      if (j.column === 'phases' && landed > (j.feature.drafted ?? 0) && !(j.feature.draftRetryAt > Date.now())) void openFeature(j);
    } else if (kids.every(([p]) => p.merged)) {
      const list = j.phases.map((p) => `#${p.issue}`).join(', ');
      return void whileEnding(j, () => finish(j, 'merged', `Closed by the software factory: every phase of the plan is merged (${list}).`, `every phase is merged: ${list}`)).catch((err) => activity(`${ref(j)}: could not close it: ${oneLine(err.message, 160)}`));
    }
    const lost = kids.find(([p, k]) => !p.merged && (!k || k.column === 'closed'));
    if (!lost) return;
    const [{ n, issue }] = lost;
    // a phase built on it would build on code that never landed: it waits for you too ("Depends on" holds only while open)
    for (const [p, k] of kids) if (k && !k.run && ['ready', 'blocked'].includes(k.column) && p.dependsOn.includes(n)) needsYou(k, `phase ${n} (#${issue}), which it builds on, was closed without being merged`);
    if (j.column === 'phases') needsYou(j, `phase ${n} (#${issue}) was closed without being merged, so the plan can't finish: close this issue to end it here (its open phases close with it)`);
  }

  const opening = new Set(); // parents whose feature PRs are being opened right now
  const reopen = new Set(); // …and asked for again meanwhile (a fix pushed, the last phase landed): once more after it
  const DRAFT_RETRY_MS = 10 * 60_000; // a failed draft is tried again after this, not on every poll

  /**
   * A phase of a plan built together has landed, and some are still open: a draft PR per repo whose feature branch is ahead of its
   * default branch, so the Changes tab and Try it locally show the feature so far; the parent stays In phases. Every
   * phase has landed: the drafts are marked ready (and one opens for a repo that has none), and the parent becomes an
   * ordinary job in QA: the whole feature tested once, then approved and merged like any issue. PRs already open are
   * found, never opened twice.
   */
  async function openFeature(j) {
    if (DRY) return;
    // the call in progress may have compared before what asked again: it runs once more when it ends
    if (opening.has(j.id)) return void reopen.add(j.id);
    // not beside a sync of its branch: a conflict it finds would send the parent to a fix while its PRs open (the next
    // poll's followPhases asks again)
    if (syncing.has(j.id)) return;
    const draft = !allLanded(j);
    opening.add(j.id);
    try {
      const phases = j.phases.map((p) => {
        const k = phaseJob(j, p);
        // reviewMissing: what its adversarial review still left out at QA; byHand: merged on GitHub, not landed after QA
        return { ...p, prs: k?.prs ?? [], summary: k?.devSummary ?? '', reviewMissing: k?.reviewMissing ?? [], byHand: !!k && k.column === 'merged' && !k.landed };
      });
      const landed = phases.filter((p) => p.merged).length;
      const branch = j.feature.branch;
      if (draft) {
        const before = new Set(j.prs.map(refOf));
        const prs = await openFeaturePrs({ gh, def: def(), parent: j, phases, draft: true });
        if (done(j)) return;
        Object.assign(j, { branch, prs });
        j.feature.drafted = landed;
        delete j.feature.draftError;
        delete j.feature.draftRetryAt;
        const added = prs.filter((p) => !before.has(refOf(p)));
        if (added.length) activity(`${ref(j)}: ${landed} of ${j.phases.length} phases landed on ${branch}; draft ${added.map(refOf).join(', ')} opened`);
        return changed();
      }
      const prs = await openFeaturePrs({ gh, def: def(), parent: j, phases });
      if (j.column !== 'phases') return; // closed or stopped meanwhile
      if (!prs.length) return needsYou(j, `every phase landed on ${branch}, but it has no commits ahead of the default branch in any repo: nothing to merge. Close this issue`);
      Object.assign(j, { branch, prs, ...featureReport(phases), round: 0, qa: null, qaRetries: 0, reviewMissing: [], fixKind: null, assumptions: [], decisions: [], mergeOrder: null });
      activity(`${ref(j)}: every phase landed on ${branch}; opened ${prs.map(refOf).join(', ')}`);
      move(j, 'qa', `every phase landed on ${branch}: the whole feature waits for QA`);
      startDigest(j);
    } catch (err) {
      // a draft that failed is tried again on the next poll (said once, not every minute); the phases go on meanwhile
      if (draft) {
        const why = oneLine(err.message, 200);
        if (j.feature.draftError !== why) activity(`${ref(j)}: could not open the feature's draft pull requests: ${why}`);
        j.feature.draftError = why;
        j.feature.draftRetryAt = Date.now() + DRAFT_RETRY_MS;
        return;
      }
      if (j.column === 'phases') needsYou(j, `every phase landed on ${j.feature.branch}, but its pull requests could not be opened: ${oneLine(err.message, 200)}. Try again opens the rest`);
    } finally {
      opening.delete(j.id);
      if (reopen.delete(j.id) && j.column === 'phases') void openFeature(j);
    }
  }

  const SYNC_EVERY = 10 * 60_000;
  let syncedAt = 0;
  const syncing = new Map(); // parent id → the sync of its feature branches under way right now

  /**
   * Merges each repo's default branch into a together-plan's feature branch on GitHub (feature.mjs →
   * syncFeatureBranches). A conflict sends the parent to a fix on the feature branch, once; still conflicting after
   * that fix, it waits for you. Only while the parent is In phases or about to be tested (QA), never beside a session
   * on it (`own`: the QA session whose `before` calls it), and so never while it waits in Needs you after a passing QA:
   * it would change the heads QA tested (mergeAll still catches a real conflict at approve). A call while a sync is
   * under way waits for that one (a build or QA must not start on a branch it may still change) and gets its outcome.
   * Returns true when it sent the parent to Fixing.
   */
  function syncFeature(j, { own = false, log } = {}) {
    if (syncing.has(j.id)) return syncing.get(j.id);
    // not while its PRs are being opened: the feature's QA syncs it before testing
    if (!j.feature || !j.phases || DRY || !['phases', 'qa'].includes(j.column) || (j.run && !own) || ending.has(j.id) || opening.has(j.id)) return Promise.resolve(false);
    // not while a phase lands on the branch: GitHub refuses a merge whose base moved under it
    if (j.phases.some((p) => ending.has(phaseJob(j, p)?.id))) return Promise.resolve(false);
    const sync = (async () => {
      const conflicts = await syncFeatureBranches({ gh, repos: def().repos, feature: j.feature });
      // a plan filed before feature.repos was kept has none
      for (const [repo, x] of Object.entries(j.feature.repos ?? {})) if (x.syncError) log?.push('error', `✗ could not merge the default branch into ${j.feature.branch} in ${repo}: ${x.syncError}`);
      changed();
      if (!conflicts.length || done(j) || !['phases', 'qa'].includes(j.column)) return false;
      const names = conflicts.map((r) => r.github).join(', ');
      log?.push('system', `${j.feature.branch} conflicts with the default branch in ${names}: back to a fix first`);
      const recs = conflicts.map((r) => j.feature.repos[r.github].conflict);
      if (recs.every((c) => c.sent)) {
        needsYou(j, `${j.feature.branch} still conflicts with the default branch in ${names}, after a fix: resolve it on GitHub, or Try again for another fix`);
        return false;
      }
      for (const c of recs) c.sent = Date.now();
      j.branch = j.feature.branch; // the fix works on the feature branch itself (its PRs may not be open yet)
      sendToFix(j, conflictFix(j.feature, conflicts));
      return true;
    })().finally(() => syncing.delete(j.id));
    syncing.set(j.id, sync);
    return sync;
  }

  /** After a poll, every 10 minutes: the together-plans In phases get their default branches merged in. */
  function syncFeatures() {
    if (removed || Date.now() - syncedAt < SYNC_EVERY) return;
    syncedAt = Date.now();
    for (const j of Object.values(state.jobs)) {
      if (j.feature && j.column === 'phases') syncFeature(j).catch((err) => console.error(`${SLUG} ${ref(j)}: could not sync its feature branch: ${oneLine(err.message)}`));
    }
  }

  /**
   * A plan's issue closed before every phase merged (by you, here or on GitHub): its open phases close with it, their
   * sessions stopped. Their pull requests stay open: the factory merges and closes no PR. Called where it closes, once:
   * a phase that fails to close says so in the activity, and you close it by hand.
   */
  async function closePhases(j) {
    const kids = j.phases.map((p) => phaseJob(j, p)).filter((k) => k && !done(k) && !ending.has(k.id));
    await Promise.all(kids.map((k) => {
      const prs = k.prs.map((p) => p.url).join(', ');
      // closed first, then its session stopped: the session's end finds it closed and leaves it there
      return whileEnding(k, async () => {
        await finish(k, 'closed', `Closed by the software factory: #${j.issue}, the plan this issue is a phase of, was closed${prs ? `. Its pull requests stay open (${prs})` : ''}.`, `#${j.issue}, the plan it is a phase of, was closed`);
        runs.get(k.run)?.handle?.kill(`${ref(j)}, the plan it is a phase of, was closed`);
      }).catch((err) => activity(`${ref(k)}: could not close it with its plan ${ref(j)}: ${oneLine(err.message, 160)}`));
    }));
    if (kids.length) activity(`${ref(j)} closed: its open phases closed with it (${kids.map((k) => `#${k.issue}`).join(', ')})`);
    changed();
  }

  // ---------- build ----------

  function startBuild(job, agent) {
    Object.assign(job, { branch: `factory/issue-${job.id}-${slug(job.title)}`, agent, devSession: null, prs: [], round: 0, qa: null, timeouts: job.timeouts ?? 0, continues: 0, devReview: null, reviewMissing: [], fixKind: null, recheck: false, gates: null, baseSentBack: false });
    delete job.landWait;
    delete job.lateRun;
    move(job, 'building', `${agent} is building it`);
    launch({
      kind: 'build', role: 'dev', template: 'dev', agent, job, prompt: buildTask(job, parentOf(job)),
      plan: Object.fromEntries(def().repos.map((r) => [r.name, { branch: job.branch, from: `origin/${baseOf(job, r)}` }])),
      // a together-phase builds on a feature branch with the default branch merged in; one that conflicts is fixed first
      before: async (log) => {
        const parent = featureOf(job) && parentOf(job);
        if (!parent) return false;
        // a sync that failed is no reason not to build: the branch is as it was
        await syncFeature(parent, { log }).catch((err) => log.push('error', `✗ could not sync ${parent.feature.branch}: ${oneLine(err.message)}`));
        if (parent.column !== 'fixing') return false;
        move(job, 'ready', `waits: ${parent.feature.branch} is being fixed`);
        return true;
      },
      after: (res, report) => afterDev(job, agent, res, report, 'build'),
    });
  }

  async function findPrs(job) {
    const lists = await Promise.all(def().repos.map((r) => gh.prsForBranch(r.github, job.branch)));
    return def().repos.flatMap((r, i) => lists[i].filter((p) => p.state === 'OPEN' || p.state === 'MERGED').map((p) => ({ repo: r.github, number: p.number, url: p.url, isDraft: p.isDraft, state: p.state, base: p.baseRefName })));
  }

  /** After a build or a fix: what did the developer leave behind? */
  async function afterDev(job, agent, res, report, kind) {
    if (res.sessionId) Object.assign(job, { devSession: res.sessionId, devModel: res.model });
    job.agent = agent;
    if (report?.summary) job.devSummary = report.summary;
    if (report?.assumptions) job.assumptions = report.assumptions;
    // a fix round (dev.md) or a send-back may report only the checks it ran: the build's other entries still stand
    if (Array.isArray(report?.review)) job.devReview = kind === 'fix' ? mergeReview(job.devReview, report.review) : report.review;
    if (Array.isArray(report?.mergeOrder)) job.mergeOrder = report.mergeOrder;
    if (Array.isArray(report?.decisions)) job.decisions = report.decisions;
    const before = job.prHeads ?? {};
    job.prs = await findPrs(job);
    if (!res.ok && res.error === 'timeout') job.timeouts = (job.timeouts ?? 0) + 1;
    if (res.error === 'stopped by you') return; // the stop already put it in Needs you
    const ended = res.error ? ` (${res.error})` : '';
    const heads = kind === 'fix' ? await prHeads(job) : {};
    const pushed = kind === 'fix' && (await fixMoved(job, before, heads));
    if (kind === 'fix' && job.resumed && !res.ok && !res.text && !pushed) {
      job.devSession = null; // the session couldn't be resumed: a fresh one takes over
      return move(job, 'fixing', 'resuming the session failed; a fresh session takes over');
    }
    // A fix on a together-plan's feature branch before any draft PR is open (the default branch merged in): back to its
    // phases. The next sync checks the merge; followPhases opens the PRs. With drafts, fixedInPhases below does it.
    if (builtTogether(job) && !job.prs.length) {
      move(job, 'phases', `fixed on ${job.feature.branch}: back to its phases`);
      return followPhases(job);
    }

    if (!job.prs.length) {
      // Commits but no pull request: the session stopped early. A round on the same machine finishes them.
      const what = await committedWork(agent, job);
      if (!what) {
        if (res.error === 'timeout' && job.timeouts < 2) return move(job, 'ready', 'the build ran out of time without a PR; starting again');
        return needsYou(job, `no pull request was opened${ended}`);
      }
      const continues = job.continues ?? 0;
      if (continues >= MAX_CONTINUES) return needsYou(job, `no pull request was opened${ended}, but ${what}. Try again finishes it`);
      job.continues = continues + 1;
      return sendToFix(job, `The session ended${ended} before opening a pull request: ${what}.`, 'continue');
    }
    // a plan built together, its phases still open: its PRs are the factory's drafts, and the fix goes back to In phases
    const inPhases = featureInPhases(job);
    if (!DRY && (report?.done === false || (!inPhases && job.prs.some((p) => p.isDraft)))) return needsYou(job, 'draft PRs: the developer could not finish (their PRs say what is left)');
    // a review send-back may only have run checks that changed nothing; a fix In phases may have pushed only to a repo
    // with no draft yet (the factory opens it next)
    // Sent back by a red gate, the developer reports there is nothing to fix (and left no unpushed commit): the gates run
    // once more and the round doesn't count. Red again, it is yours (qaGates).
    if (pushed) job.recheck = false;
    if (kind === 'fix' && !pushed && job.fixKind === 'gates' && res.ok && report?.done === true && !inPhases && !(await machines.aheadOfMain(agent, job.branch, () => `origin/${job.branch}`)).length) {
      job.round = Math.max(0, job.round - 1);
      job.recheck = true;
      return move(job, 'qa', `${agent} found nothing to fix: the gates run again`);
    }
    if (kind === 'fix' && !pushed && job.fixKind !== 'review' && !(inPhases && (await featureGrew(job)))) return needsYou(job, 'the fix session pushed nothing');
    // The adversarial review (review.md) before QA: an incomplete one goes back to the developer once.
    const gated = job.prs.every((p) => gatesFor(def().runtime, new Set([repoOf(p.repo)?.name])).length);
    const gate = reviewGate(job, kind, { gated });
    if (gate) job.reviewMissing = gate.missing;
    // a QA fix round isn't gated, but a check it reports is no longer missing
    else if (job.reviewMissing?.length) job.reviewMissing = job.reviewMissing.filter((m) => missingChecks(job.devReview, { gated }).includes(m));
    // A together-phase's PRs go to the feature branch: one aimed elsewhere goes back once (with the review's send-back,
    // if it has one), then waits for you. It never reaches QA, which would land it on the wrong branch.
    const feature = featureOf(job);
    const based = feature ? baseCheck(job, feature) : null;
    if (based?.needsYou) return needsYou(job, based.needsYou);
    if (based?.sendBack) {
      job.baseSentBack = true;
      return sendToFix(job, joinLines([based.sendBack, ...(gate?.sendBack ? ['', reviewSendBack(gate.missing)] : [])]), 'review');
    }
    if (gate?.sendBack) return sendToFix(job, reviewSendBack(gate.missing), 'review');
    if (inPhases) return fixedInPhases(job);
    move(job, 'qa', kind === 'fix' ? 'fixed; waiting for QA' : 'PRs open; waiting for QA');
    startDigest(job); // alongside QA: ready by the time it reaches Needs you
  }

  /**
   * Whether a fix moved its PRs' heads. On a plan built together a phase landing during the fix moves them too (one
   * squash commit each): there a head counts only when it gained more commits than the phases that landed in its repo.
   */
  async function fixMoved(job, before, heads) {
    const moved = job.prs.filter((p) => heads[refOf(p)] && before[refOf(p)] && heads[refOf(p)] !== before[refOf(p)]);
    const since = builtTogether(job) && job.fixLanded ? job.phases.filter((p) => p.merged && !job.fixLanded.includes(p.issue)) : [];
    if (!since.length) return Object.entries(heads).some(([k, head]) => head !== before[k]);
    for (const p of moved) {
      const landings = since.filter((x) => phaseJob(job, x)?.prs?.some((q) => q.repo === p.repo)).length;
      if ((await gh.compare(p.repo, before[refOf(p)], heads[refOf(p)])) > landings) return true;
    }
    return false;
  }

  /** A plan built together: a repo with no PR yet whose feature branch is further ahead than last counted (a fix pushed there). */
  async function featureGrew(j) {
    const withPr = new Set(j.prs.map((p) => p.repo));
    const repos = def().repos.filter((r) => !withPr.has(r.github) && j.feature.repos?.[r.github]?.created);
    const counts = await Promise.all(repos.map((r) => gh.compare(r.github, r.defaultBranch, j.feature.branch)));
    return repos.some((r, i) => counts[i] > (j.feature.repos[r.github].ahead ?? 0));
  }

  /**
   * The feature branch of a plan built together was fixed while its phases were still being built: back to In phases,
   * with no QA now (the feature's QA tests the fix with the rest at the end; Try it locally shows it at once). With every
   * phase landed by now, its drafts are marked ready and it moves to QA.
   */
  function fixedInPhases(j) {
    const b = j.feature.branch;
    move(j, 'phases', allLanded(j) ? `fixed on ${b}, and every phase has landed: the whole feature goes to QA` : `fixed on ${b}; the open phases build on it, and the feature's QA tests it at the end`);
    // not followPhases: it waits while the fix session is still on the job. A repo the fix changed first gets its draft.
    void openFeature(j);
  }

  // ---------- the Changes view (digest.mjs) ----------
  // digest.mjs owns each digest's status; a target is an issue's PRs (`issue:<id>`) or a PR written by hand.

  /** What the project is, as a summary and a question read it. */
  function projectLine() {
    return `${def().name}: ${def().repos.map((r) => r.github).join(', ')}`;
  }
  /** What the change was for, as the digest reads it. */
  const digestContext = (job) => ({
    issue: { number: job.issue, title: job.title, body: job.body },
    plan: job.plan?.approved ? job.plan.text : '',
    devSummary: job.devSummary,
    assumptions: job.assumptions,
    decisions: job.decisions,
  });
  const prRefs = (prs) => prs.map((p) => ({ repo: p.repo, number: p.number }));
  const issueTarget = (id) => `issue:${id}`;
  const jobForPr = (repo, number) => Object.values(state.jobs).find((j) => j.prs?.some((p) => p.repo === repo && p.number === number));

  /** Makes the digest of the issue's PRs in the background. It never moves the job: a failure only shows in the view. */
  function startDigest(job, force = false) {
    if (job.prs?.length) digests.start(issueTarget(job.id), prRefs(job.prs), digestContext(job), { force });
  }

  /**
   * The target a request names: a factory issue, a PR of one (which means the whole issue), or a PR written by hand. A
   * hand-written PR in the parent repo (projects.mjs → parentRepo) brings its children (`children`, each with why it
   * was picked), for the story. `lenient`: reading the child repos' PRs may fail without failing the request (the view
   * and questions show the last summary).
   */
  async function prTarget(q, { lenient = false } = {}) {
    let job;
    if (q.issue != null) {
      job = state.jobs[String(q.issue)];
      if (!job) throw new Error('no such issue');
    } else {
      const repo = String(q.repo ?? '');
      const number = Number(q.number);
      if (!repoOf(repo) || !Number.isInteger(number) || number < 1) throw new Error('unknown repository or PR number');
      job = jobForPr(repo, number);
      if (!job) {
        const target = refOf({ repo, number });
        if (repo !== parentRepo(def())) return { job: null, target, refs: [{ repo, number }] };
        const [[parent], candidates] = await Promise.all([digests.prs([{ repo, number }]), family.candidates().catch((err) => (lenient ? [] : Promise.reject(err)))]);
        const children = pickChildren({ repo, number, headRef: parent.headRef, body: parent.body }, candidates, state.links?.[target]);
        return { job: null, target, refs: prRefs([{ repo, number }, ...children]), children, grouped: { repo, number } };
      }
    }
    if (!job.prs?.length) throw new Error('that issue has no pull requests yet');
    return { job, target: issueTarget(job.id), refs: prRefs(job.prs) };
  }

  /** The digest view; `have` is `<key>.<generatedAt>` of the digest the browser holds, so an unchanged one isn't sent
   * again. The key alone is not enough: *Summarise again* writes a new digest under the same key (the same heads). */
  async function digestView(q) {
    const { job, target, refs, children } = await prTarget(q, { lenient: true });
    const v = await digests.view(target, refs);
    const unchanged = !!v.digest && q.have === `${v.digest.key}.${v.digest.generatedAt}`;
    // `vhave` is the browser's `visualsAt`: the diagrams, polled with the rest, come only when they changed
    return { ...v, digest: unchanged ? undefined : v.digest, unchanged, ...(unchanged && q.vhave === v.visualsAt && { visuals: undefined }), issue: job?.id ?? null, children: children ?? null };
  }

  /** You add or remove a child of a hand-written parent PR; a summary already made is made again for the new set. */
  async function changeLinks(b) {
    const repo = String(b.repo ?? '');
    const number = Number(b.number);
    if (!repo || repo !== parentRepo(def()) || !Number.isInteger(number) || number < 1) throw new Error(`only a pull request of ${parentRepo(def()) ?? 'the parent repository'} has children`);
    if (jobForPr(repo, number)) throw new Error('a factory issue’s pull requests are linked by the factory');
    const target = refOf({ repo, number });
    const add = b.add != null;
    const ref = family.parseRef(add ? b.add : b.remove);
    if (add) await gh.prInfo(ref.repo, ref.number); // throws for a PR that doesn't exist
    (state.links ??= {})[target] = editLinks(state.links[target], ref, add);
    changed();
    // made again only when there is a summary: before the first one, fixing a wrong match must not pay for one
    if (!digests.status(target)) return;
    const t = await prTarget({ repo, number });
    digests.start(t.target, t.refs, {}, { grouped: t.grouped });
  }

  let prList = { at: 0, data: null };
  /** Open PRs in every repo, newest first, each marked with the factory issue it belongs to. Cached for 30 s. */
  async function openPrList(fresh) {
    if (!fresh && prList.data && Date.now() - prList.at < 30_000) return prList.data;
    const repos = def().repos;
    const lists = await Promise.all(repos.map((r) => gh.openPrs(r.github)));
    const all = repos.flatMap((r, i) =>
      lists[i].map((p) => {
        const job = jobForPr(r.github, p.number);
        const status = digests.status(job ? issueTarget(job.id) : `${r.github}#${p.number}`)?.status ?? null;
        return { repo: r.github, number: p.number, title: p.title, author: p.author?.login ?? '', branch: p.headRefName, url: p.url, updatedAt: p.updatedAt, isDraft: p.isDraft, additions: p.additions, deletions: p.deletions, issue: job?.id ?? null, issueNumber: job?.issue ?? null, digest: status };
      }),
    );
    all.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    prList = { at: Date.now(), data: all };
    return all;
  }

  const fileCache = new Map(); // `${repo}@${ref}:${path}` → text; refs are commits, so an entry never goes stale
  /** A file at a commit, for "show more context". Only the project's repos, a full commit SHA, a relative path. */
  async function fileAt(q) {
    const repo = String(q.repo ?? '');
    const sha = String(q.ref ?? '');
    const p = String(q.path ?? '');
    if (!repoOf(repo)) throw new Error('unknown repository');
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('ref must be a commit SHA');
    if (!p || p.length > 500 || p.startsWith('/') || p.split('/').some((s) => s === '..' || s === '.' || s === '')) throw new Error('bad path');
    const k = `${repo}@${sha}:${p}`;
    if (!fileCache.has(k)) {
      if (fileCache.size > 200) fileCache.delete(fileCache.keys().next().value);
      fileCache.set(k, redact(await gh.fileAt(repo, sha, p)));
    }
    return fileCache.get(k);
  }

  /**
   * What a session committed on the job's branch in `agent`'s machine and never got into a PR, in words; null when
   * nothing. Counted from where its build started (a together-phase's feature branch already holds earlier phases).
   */
  async function committedWork(agent, job) {
    const left = await machines.aheadOfMain(agent, job.branch, (r) => `origin/${baseOf(job, r)}`).catch(() => []);
    if (!left.length) return null;
    return `${left.map((l) => `${l.commits} commit${l.commits > 1 ? 's' : ''} in ${l.repo}`).join(', ')}, only on ${agent}'s machine`;
  }

  async function prHeads(job) {
    const views = await Promise.all(job.prs.map((p) => gh.prView(p.repo, p.number)));
    return Object.fromEntries(job.prs.map((p, i) => [`${p.repo}#${p.number}`, views[i].headRefOid]));
  }

  // ---------- fix ----------

  /** `kind`: what the fix is for when it is part of the build ('continue', 'review'); null for a fix after it. */
  function sendToFix(job, why, kind = null) {
    job.fixWhy = why;
    job.fixKind = kind;
    // sent back (by you, QA or a gate): a landing that waited for its checks waits no more, or it would land on its own
    // when the job is back in Needs you with the earlier QA's pass
    delete job.landWait;
    delete job.lateRun;
    move(job, 'fixing', oneLine(why, 120));
  }

  function startFix(job, agent) {
    job.resumed = agent === job.agent && !!job.devSession;
    move(job, 'fixing', `${agent} is fixing it${job.resumed ? ' (same session)' : ''}`);
    launch({
      kind: 'fix', role: 'dev', template: 'dev', agent, job, resume: job.resumed ? job.devSession : undefined, resumeModel: job.devModel,
      // a plan's feature branch (job.feature) is fixed on the branch itself, with or without its PRs
      prompt: (job.prs.length || job.feature ? fixTask : continueTask)(job, job.fixWhy, job.resumed, parentOf(job)),
      // A repo with no PR yet: its work may be only the local branch, so that is checked out as it is (from the
      // developer's machine, when someone else takes it over).
      plan: Object.fromEntries(def().repos.map((r) => [r.name, { branch: job.branch, from: `origin/${job.branch}`, keep: !job.feature && !job.prs.some((p) => p.repo === r.github), owner: job.agent }])),
      before: async () => {
        job.prHeads = await prHeads(job);
        // a plan built together: the phases landed when its fix starts (one landing meanwhile moves the heads too)
        if (builtTogether(job)) job.fixLanded = job.phases.filter((p) => p.merged).map((p) => p.issue);
        return false;
      },
      after: (res, report) => afterDev(job, agent, res, report, 'fix'),
    });
  }

  // ---------- QA ----------

  function startQa(job, agent) {
    job.qaAgent = agent;
    move(job, 'qa', job.lateRun ? `the factory is running the tests left for the end` : `${agent} is testing it`);
    const withPr = new Set(job.prs.map((p) => repoOf(p.repo)?.name));
    launch({
      kind: 'qa', role: 'qa', template: 'qa', agent, job, prompt: qaTask(job, parentOf(job)),
      plan: Object.fromEntries(def().repos.map((r) => [r.name, withPr.has(r.name) ? { branch: `qa/${job.branch}`, from: `origin/${job.branch}` } : { detach: `origin/${baseOf(job, r)}` }])),
      // A PR that conflicts with its base goes back for a merge before anyone tests it.
      before: async (log) => {
        // the whole feature is tested with the default branch merged in; sent to a fix, or to you (still conflicting
        // after a fix), it is not tested
        const feature = job.feature && job.phases;
        // the feature's PRs head its branch, which the sync below may move: GitHub can take a moment to move a PR's head
        // after that, so the branch's own tip is what QA tests
        const tips = async () => (feature ? Object.fromEntries(await Promise.all(job.prs.map(async (p) => [`${p.repo}#${p.number}`, await gh.branchTip(p.repo, job.branch)]))) : prHeads(job));
        const passedOn = (heads) => job.qa?.verdict === 'pass' && JSON.stringify(job.qaHeads) === JSON.stringify(heads);
        // the tests left for the end are for the commits QA passed: pushed to since, this is an ordinary QA
        if (job.lateRun && !passedOn(await tips())) {
          delete job.lateRun;
          if (job.column === 'qa') job.why = `${agent} is testing it`;
        }
        // (not before the tests left for the end: QA passed these commits, and a sync would move them)
        if (feature && !job.lateRun && ((await syncFeature(job, { own: true, log })) || job.column !== 'qa')) return true;
        for (const p of job.prs) {
          const v = await gh.prView(p.repo, p.number);
          if (v.mergeable === 'CONFLICTING') {
            const b = prBase(job, p, v);
            log.push('system', `${p.repo}#${p.number} conflicts with ${b}: back to the developer first`);
            sendToFix(job, `${p.repo}#${p.number} conflicts with ${b}. Merge origin/${b} into ${job.branch}, resolve the conflicts, run the tests of what the merge touched and push.`);
            return true;
          }
        }
        const heads = await tips();
        // a pass is for the commits it tested: left standing while these are tested, a Stop would leave it to approve them
        if (job.qa?.verdict === 'pass' && !passedOn(heads)) job.qa = null;
        job.qaHeads = heads;
        return false;
      },
      prepared: (m) => qaGates(job, agent, { ...m, dir: path.join(ctx.dirs.runs, job.run, 'gates') }),
      after: (res, report, shots) => afterQa(job, agent, res, report, shots),
    });
  }

  /**
   * The gates of the changed repos, run by the factory on QA's checkout (the commits in job.qaHeads) before its session.
   * Red: back to the developer with the output, and no QA session (true ends the run). Green: their results for QA's
   * task. What passed on the same commits before (a QA retry) isn't run again. The gates you left for later (laterOf)
   * are skipped; with job.lateRun (queueLate) this run is for those alone, and ends without a session either way
   * ({ ok: true } when they passed).
   */
  async function qaGates(job, agent, { cwd, index, dir, log, note, out, onSpawn, signal }) {
    // stopped, closed or taken off the factory while its machine was prepared (nothing to kill then): it stays where
    // whoever did that put it, as after a session (launch → after)
    const moved = () => job.column !== 'qa' || removed || ctx.stopping();
    if (moved()) return true;
    const rt = def().runtime;
    const gates = gatesFor(rt, new Set(job.prs.map((p) => repoOf(p.repo)?.name)));
    // QA's pass holds for the commits it tested: pushed to since, the change is tested again from the start
    const late = !!job.lateRun && job.qa?.verdict === 'pass' && gatesCurrent(job.gates, job.qaHeads);
    if (!late) delete job.lateRun;
    if (!gates.length) {
      job.gates = null; // taken out of the run setup: one still left for later would hold the merge back for good
      return late ? lateDone(job) : '';
    }
    // one that failed stays in the rounds until it passes, or the next fix would go through a whole QA to learn it is
    // still broken; not for a phase that lands on a feature branch, which never needs it
    const failing = job.gates?.failing ?? [];
    const { kept, todo, skipped } = gatePlan(gates, job.gates, job.qaHeads, late ? [] : laterOf(job).filter((n) => featureOf(job) || !failing.some((g) => g.name === n)));
    if (skipped.length) log.push('system', `── gates left for later: ${gateNames(skipped)}`);
    const green = () => (late ? lateDone(job) : gatesBlock(job.gates, !todo.length && kept.length > 0));
    if (!todo.length) {
      if (kept.length) log.push('system', '── gates: they passed on these same commits before, not run again');
      job.gates = { heads: job.qaHeads, at: kept.length ? job.gates.at : Date.now(), ok: true, results: kept, skipped, failing };
      return green();
    }
    job.why = late ? `the factory is running the tests left for the end: ${gateNames(todo)}` : `the factory is running the gates, then ${agent} tests it`;
    const logs = gateLogs(dir);
    const run = await runGates({ rt, gates: todo, logFor: logs.of, work: cwd, rel: layout(def()).rel, before: job.gates?.results, signal, out, onSpawn, note: (t) => note(t, 'Running the gates'), env: gateEnv(process.env, machines.env(agent, index)) }).finally(logs.close);
    if (run.stopped || moved()) return true; // whoever stopped it has moved the job
    // a test's name that holds a secret isn't kept, and a list without it would be wrong: that gate then runs in full
    const clean = ({ tests, ...x }) => ({ ...x, tail: redact(x.tail), ...(tests?.every((n) => redact(n) === n) && { tests }) });
    // their install failed: what passed still stands, and Try again runs only these once more
    if (late && run.error) {
      needsYou(job, `the tests left for the end couldn't run: ${redact(run.error)}`);
      return true;
    }
    job.gates = { heads: job.qaHeads, at: Date.now(), ok: run.ok, skipped, failing: stillFailing(failing, run.results), error: run.error ? redact(run.error) : undefined, tail: run.tail ? redact(run.tail) : undefined, results: [...kept, ...run.results.map(clean)] };
    const again = job.recheck; // whatever the commits: the default branch may have been merged in meanwhile
    job.recheck = false; // once: your own Try again starts over
    if (run.ok) return green();
    const red = gateNames(run.results.filter((x) => !x.ok));
    activity(`the gates failed on ${ref(job)}: ${run.error ?? red}`);
    // an earlier round's pass was for other commits: left standing, Approve (or a landing waiting for its checks) would
    // merge these, which failed their gates and were never tested
    if (job.qa?.verdict === 'pass') job.qa = null;
    delete job.lateRun; // with no pass left to finish, the next QA is an ordinary one
    // an install step that failed tested nothing: most often the machine (a registry it can't reach, a token gates
    // don't get), which the developer can't fix from their session, so it is yours and costs them no round
    if (run.error) needsYou(job, `the gates couldn't run: ${job.gates.error}`);
    else if (again) needsYou(job, `the gates failed again (${red}), and ${job.agent} found nothing to fix in the change`);
    else failedRound(job, 'the gates failed', gateFailure(job.gates), 'gates');
    return true;
  }

  /**
   * The names of the gates a job's rounds leave out: the ones you unticked, or the run setup's `late` ones. A plan's
   * whole feature has no say of its own (its choice was for its phases, which go by it until they have their own):
   * everything runs but the `late` ones.
   */
  function laterOf(job) {
    const rt = def().runtime;
    const later = job.phases ? null : job.later ?? parentOf(job)?.later;
    if (!later) return lateNames(rt);
    return later.filter((n) => (rt?.gates ?? []).some((g) => g.name === n)); // one gone from the run setup since
  }

  /**
   * Gates left for later have no result on the commits QA passed: they run now, before the default branch gets the
   * change. A phase landing on a feature branch leaves them to the whole feature's QA. True when they are queued.
   */
  function queueLate(job) {
    if (!job.gates?.skipped?.length || featureOf(job)) return false;
    job.lateRun = true;
    move(job, 'qa', `QA passed; before the merge, the tests left for the end: ${gateNames(job.gates.skipped)}`);
    return true;
  }

  /** The gates left for the end passed too: the run ends here, with no session. */
  async function lateDone(job) {
    delete job.lateRun;
    await qaPassed(job).catch((err) => needsYou(job, `QA passed, but the merge failed: ${oneLine(err.message, 200)}`));
    return { ok: true };
  }

  /** QA passed and no gate is left: merged now (autoMerge), or yours to approve. */
  async function qaPassed(job) {
    if (config.autoMerge && !DRY) return mergeAll(job);
    needsYou(job, 'QA passed: approve to merge');
  }

  /** The most of a gate's output its file keeps: nothing deletes the files, and a test stuck in a loop prints for as long as it may run. */
  const GATE_LOG_MAX = 20_000_000;
  /** The files in `dir` that keep each gate's whole output (up to GATE_LOG_MAX), secrets taken out line by line. */
  function gateLogs(dir) {
    const open = new Map();
    const of = (g) => {
      if (!open.has(g)) {
        const file = path.join(dir, `${open.size + 1}-${slug(`${g.repo}-${g.name}`)}.log`);
        const log = new RunLog(file, redact);
        let size = 0;
        const write = (text) => {
          if (size > GATE_LOG_MAX) return;
          size += text.length;
          log.write(size > GATE_LOG_MAX ? `\n── output cut here: over ${GATE_LOG_MAX / 1e6} MB\n` : text);
        };
        open.set(g, { file, write, close: () => log.close() });
      }
      return open.get(g);
    };
    return { of, close: () => open.forEach((l) => l.close()) };
  }

  /** A failed round (QA's verdict or a red gate): back to the developer, or to you after config.maxFixRounds of them. */
  function failedRound(job, what, why, kind = null) {
    job.round += 1;
    if (job.round > config.maxFixRounds) needsYou(job, `${what}: ${job.round} failed rounds`);
    else sendToFix(job, why, kind);
  }

  async function afterQa(job, agent, res, report, shots) {
    if (res.error === 'stopped by you') return; // the stop already put it in Needs you
    if (!report || !['pass', 'fail'].includes(report.verdict)) {
      job.qaRetries = (job.qaRetries ?? 0) + 1;
      if (job.qaRetries < 2) return move(job, 'qa', `QA ended without a report (${whyNoReport(res)}); trying again`);
      return needsYou(job, `QA ended twice without a report (${whyNoReport(res)})`);
    }
    job.qaRetries = 0;
    const findings = report.security?.findings ?? [];
    const blocking = findings.filter((f) => f.introducedByChange && f.status === 'confirmed' && ['Critical', 'High'].includes(f.severity));
    const verdict = report.verdict === 'pass' && blocking.length ? 'fail' : report.verdict;
    const round = (job.qaRound = (job.qaRound ?? 0) + 1);

    // Evidence: kept locally for the dashboard, uploaded to the evidence branch for the issue and PR comments.
    const local = path.join(dirs.evidence, job.id, `round-${round}`);
    fs.mkdirSync(local, { recursive: true });
    const kept = shots.slice(-8);
    const captions = (report.screenshots ?? []).map((s) => s.caption ?? '');
    const evidence = [];
    for (const [i, s] of kept.entries()) {
      const name = `${String(i + 1).padStart(2, '0')}${path.extname(s.file).toLowerCase()}`;
      fs.copyFileSync(s.file, path.join(local, name));
      const caption = captions[shots.length - kept.length + i] ?? '';
      const url = DRY ? null : await gh.uploadEvidence(job.repo, `issue-${job.issue}/round-${round}/${name}`, fs.readFileSync(s.file)).catch(() => null);
      evidence.push({ name, caption, url });
    }

    job.qa = { verdict, round, agent, at: Date.now(), summary: report.summary ?? '', report, evidence, blocking: blocking.map((f) => f.id), counts: severityCounts(findings) };
    const body = redact(qaComment(job, report, verdict, evidence, blocking));
    fs.writeFileSync(path.join(local, 'report.md'), body);
    if (!DRY) {
      job.qa.commentUrl = await gh.comment(job.repo, job.issue, body);
      // The same report on every PR, where it is reviewed and merged; the issue's copy keeps a multi-repo change in one place.
      const onPr = `${body}\n\n<sub>Also on ${job.repo}#${job.issue}: ${job.qa.commentUrl}</sub>`;
      for (const p of job.prs) await gh.prComment(p.repo, p.number, onPr).catch(() => undefined);
    }

    if (verdict === 'pass') {
      // a together-phase lands on its feature branch without you; the gates refuse it as they would a merge
      if (featureOf(job) && !DRY) {
        delete job.landWait; // a new pass waits its own 30 minutes for its checks
        return landPhase(job);
      }
      return queueLate(job) ? undefined : qaPassed(job);
    }
    const problems = (report.problems ?? []).map((p) => `- ${p.repo ?? ''}: ${p.what}${p.fix ? ` → ${p.fix}` : ''}`);
    const sec = blocking.map((f) => `- [${f.severity}] ${f.title} (${f.location}): ${f.fix ?? ''}\n  Reproduction: ${f.reproduction ?? ''}`);
    failedRound(job, 'QA failed', [`QA round ${round} failed: ${report.summary ?? ''}`, problems.length ? `Problems:\n${problems.join('\n')}` : '', sec.length ? `Blocking security findings:\n${sec.join('\n')}` : '', `The full report: ${path.join(local, 'report.md')}`].filter(Boolean).join('\n\n'));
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
    if (job.reviewMissing?.length) lines.push('', `**Missing from the adversarial review** (after one send-back): ${job.reviewMissing.join(', ')}`);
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
    lines.push('', `${footer('Posted')} · QA by ${job.qa?.agent ?? ''}`);
    return joinLines(lines);
  }

  // ---------- approve and merge (you, from the dashboard) ----------

  /** The order approve merges in: the developer's merge order first, then the project's. The dashboard shows it too. */
  function mergePlan(job) {
    const order = mergeOrder(def());
    const named = (job.mergeOrder ?? []).map((r) => job.prs.find((p) => p.repo === r || repoOf(p.repo)?.name === r)).filter(Boolean);
    const rest = job.prs.filter((p) => !named.includes(p)).sort((a, b) => order.indexOf(repoOf(a.repo)?.name) - order.indexOf(repoOf(b.repo)?.name));
    return [...named, ...rest];
  }
  /**
   * Merges the job's PRs in order, each only while still mergeable, unchanged since QA and green, then closes the issue.
   * A together-phase's PRs are merged into the feature branch only (it *lands*): the default branch gets the feature
   * as a whole, from the parent.
   */
  async function mergeAll(job) {
    const feature = featureOf(job);
    // the default branch never gets a change some gate hasn't passed, whoever asks for the merge
    if (queueLate(job)) return;
    // a sync of the feature branch under way first: GitHub refuses a merge whose base moved under it
    if (feature) await syncing.get(parentOf(job)?.id)?.catch(() => undefined);
    // a landing waits on (retryLandings) only while its checks run: any other stop, or an error, ends the wait
    const wait = job.landWait;
    delete job.landWait;
    for (const p of mergePlan(job)) {
      const v = await gh.prView(p.repo, p.number);
      const key = `${p.repo}#${p.number}`;
      if (v.state === 'MERGED') continue;
      if (v.state !== 'OPEN') return needsYou(job, `${key} is ${v.state.toLowerCase()}`);
      if (feature && v.baseRefName !== feature) return needsYou(job, `${key} targets ${v.baseRefName}, not the feature branch ${feature}: retarget it on GitHub, then retry QA`);
      const b = prBase(job, p, v);
      if (v.mergeable === 'CONFLICTING') return sendToFix(job, `${key} conflicts with ${b}. Merge origin/${b} into ${job.branch}, resolve, run the tests of what the merge touched and push.`);
      if (job.qaHeads?.[key] && job.qaHeads[key] !== v.headRefOid) return needsYou(job, `${key} changed after QA tested it: retry QA`);
      const checks = checksState(v);
      if (checks === 'pending') return feature ? waitForChecks(job, key, wait) : needsYou(job, `checks still running on ${key}: approve again when they are green`);
      if (checks === 'red') return needsYou(job, `checks failed on ${key}: send it back, or fix the checks`);
      if (DRY) return needsYou(job, `dry run: would merge ${key} now`);
      await gh.prMerge(p.repo, p.number);
      activity(`${feature ? `landed ${key} on ${feature}` : `merged ${key}`}`);
    }
    const urls = job.prs.map((p) => p.url).join(', ');
    if (job.feature && job.phases) await cleanFeature(job);
    if (!feature) return finish(job, 'merged', `Merged by the software factory after QA and the manager's approval: ${urls}`, 'merged and closed');
    job.landed = { branch: feature, at: Date.now() };
    const parent = parentOf(job);
    await finish(job, 'merged', `Landed on \`${feature}\` (not on the default branch yet) by the software factory after QA: ${urls}. The whole feature reaches the default branch with ${parent ? `#${parent.issue}` : 'its plan'}, once every phase has landed.`, `landed on ${feature}`);
    if (parent) followPhases(parent); // its draft PRs (or, with the last phase, the feature's QA) now, not at the next poll
  }

  /**
   * A together-plan's feature merged into the default branches: its feature branch goes in each repo where it has
   * nothing of its own (no phase changed that repo). The ones with PRs went with their merge (--delete-branch). Only
   * ever the parent's own branch (feature.branch); a failure is only reported: the merge is done.
   */
  async function cleanFeature(job) {
    const { deleted, failed } = await deleteEmptyFeatureBranches({ gh, repos: def().repos, feature: job.feature });
    for (const r of deleted) job.feature.repos[r].deleted = Date.now();
    if (deleted.length) activity(`${ref(job)}: deleted ${job.feature.branch} in ${deleted.join(', ')} (no commits of its own)`);
    if (failed.length) activity(`${ref(job)}: could not delete ${job.feature.branch}: ${failed.join('; ')}`);
  }

  /** A together-phase passed QA: it lands on the feature branch now, or waits where mergeAll's gates put it. */
  function landPhase(job) {
    return whileEnding(job, () => mergeAll(job));
  }

  /**
   * A together-phase passed QA, but its checks still run: it lands on its own when they turn green (each poll tries
   * again, see retryLandings), for up to 30 minutes; after that it waits for your Approve. `wait`: the wait so far.
   */
  function waitForChecks(job, key, wait) {
    job.landWait = wait ?? { since: Date.now() };
    if (Date.now() - job.landWait.since < LAND_WAIT_MS) {
      const why = `checks still running on ${key}: it lands on ${featureOf(job)} on its own when they are green`;
      return job.column === 'needs-you' && job.why === why ? undefined : needsYou(job, why); // each poll asks again: one line, not one a minute
    }
    delete job.landWait;
    return needsYou(job, `checks still running on ${key} after 30 minutes: approve to land it when they are green`);
  }

  /** Each poll: together-phases waiting for their checks try to land again. */
  function retryLandings() {
    for (const j of Object.values(state.jobs)) {
      if (!j.landWait || j.column !== 'needs-you' || j.qa?.verdict !== 'pass' || settled(j)) continue;
      landPhase(j).catch((err) => activity(`${ref(j)}: could not land it: ${oneLine(err.message, 160)}`));
    }
  }

  // ---------- finished branches ----------
  // GitHub deletes a merged PR's branch; the agents' clones keep their local copies (the dev branch, QA's qa/ branch, in
  // every repo the session checked out) until this removes them. A busy machine is cleaned before its next session.

  function queueBranchCleanup(job) {
    if (!job.branch) return;
    const dir = path.join(project.dir, 'machines');
    const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => fs.statSync(path.join(dir, n)).isDirectory()) : [];
    state.branchCleanup ??= {};
    for (const n of names) state.branchCleanup[n] = [...new Set([...(state.branchCleanup[n] ?? []), job.branch, `qa/${job.branch}`])];
    changed();
    for (const n of names) if (!busy[busyKey(n)]) void cleanBranches(n);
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
    if (state.paused || removed || busy[busyKey('ceo')] || Date.now() - state.ceo.failedAt < 5 * 60_000) return;
    const inbox = Object.values(state.jobs).filter((j) => j.column === 'inbox');
    const chat = state.chat.filter((c) => c.from === 'manager' && !c.handled);
    // Nothing new: the CEO looks at the board now and then, and only while there is a board to look at.
    const open = Object.values(state.jobs).some((j) => !['merged', 'closed'].includes(j.column));
    if (!inbox.length && !chat.length && (!open || Date.now() - state.ceo.lastRun < config.ceoEveryMinutes * 60_000)) return;
    // The newest comment the CEO is shown: anything later is a reply it hasn't read (see needsInfoAnswered).
    for (const j of inbox) j.seenUntil = newestCommentAt(j);
    const files = chatRefs(chat, CHAT_FILES); // "m1.1" → the file, for the task and for the report's attachments
    launch({
      kind: 'ceo', role: 'ceo', template: 'ceo', agent: 'ceo', plan: allRepos(), issues: inbox,
      prompt: ceoTask({ inbox, chat, files, board: boardSummary(), workers: ctx.activeAgents().length, maxWorkers: ctx.MAX_WORKERS }),
      after: (res, report) => afterCeo(res, report, inbox, chat, files),
    });
  }

  /**
   * The chat images an issue is filed with, uploaded to the evidence branch of `R` (chat/<message id>/<file>) for its
   * body. Returns [{ name, path, url }]: `url` null when the upload failed (an activity line; the image stays local).
   */
  async function uploadChatImages(R, title, images) {
    const out = [];
    for (const a of images) {
      const fail = (why) => activity(`could not attach ${a.name} to "${oneLine(title, 80)}": ${oneLine(why, 160)}`);
      // read through the GET route's lookup: still on a kept message, a plain file, no symlink on the way
      const file = chatFile(CHAT_FILES, state.chat, a.id, a.file);
      if (!file) {
        fail('its message left the chat');
        continue;
      }
      // the read too: a file that can't be read is this image's failure, never the whole filing's
      let url = null;
      try {
        url = await gh.uploadEvidence(R, `chat/${a.id}/${a.file}`, fs.readFileSync(file));
      } catch (err) {
        fail(err.message);
      }
      out.push({ name: a.name, path: file, url });
    }
    return out;
  }

  /** In a dry run nothing is uploaded or filed: the line that says what would have been attached. */
  const wouldAttach = (title, images) => images.length && activity(`dry run: would attach ${images.length} image${images.length > 1 ? 's' : ''} to "${title}"`);

  /** Copies a filed issue's chat images to evidence/<job id>/chat/ (they outlive the chat) and records them on the job. */
  function keepChatImages(job, images) {
    if (!images.length) return;
    try {
      const dir = path.join(dirs.evidence, job.id, 'chat');
      fs.mkdirSync(dir, { recursive: true });
      job.attachments = images.map((m, i) => {
        const file = path.join(dir, `${String(i + 1).padStart(2, '0')}${path.extname(m.path)}`);
        fs.copyFileSync(m.path, file);
        return { name: m.name, file, url: m.url };
      });
    } catch (err) {
      activity(`${ref(job)}: could not keep its chat images for its sessions: ${oneLine(err.message, 160)}`);
    }
  }

  /** The chat images a session gets: its job's, and a phase's those of the plan's issue. */
  const chatImages = (job) => (job ? [...(job.attachments ?? []), ...(parentOf(job)?.attachments ?? [])] : []);

  /** Files an issue with chat images: uploaded, linked at the end of the body (redacted whole), kept for its sessions. */
  async function fileWithImages(R, images, { body, ...o }) {
    const up = await uploadChatImages(R, o.title, images);
    const j = await fileIssue(R, { ...o, body: redact(body + attachmentsSection(up)) });
    keepChatImages(j, up);
    return j;
  }

  function boardSummary() {
    const jobs = Object.values(state.jobs).filter((j) => !['merged', 'closed'].includes(j.column));
    if (!jobs.length) return '(empty)';
    const free = ctx.activeAgents().filter((a) => !busy[a]).length;
    return [...jobs.map((j) => `- [${j.id}] ${ref(j)} ${j.title} — ${j.column}${j.agent ? ` (${j.agent})` : ''}${j.why ? `: ${j.why}` : ''}`), `Free agents right now (shared by every project): ${free}.`].join('\n');
  }

  /** Files an issue on GitHub and puts it on the board, in `column`, with `extra` fields; returns the job. */
  async function fileIssue(R, { title, body, labels, column, ...extra }) {
    const num = await gh.createIssue(R, { title, body, labels });
    const id = jobId(def(), R, num);
    const now = Date.now();
    state.jobs[id] = { id, repo: R, issue: num, title, body, column, ghLabels: labels, prs: [], runs: [], round: 0, createdAt: now, updatedAt: now, url: `https://github.com/${R}/issues/${num}`, ...extra };
    if (!openIssues.has(R)) openIssues.set(R, new Set());
    openIssues.get(R).add(num);
    changed();
    return state.jobs[id];
  }

  async function afterCeo(res, report, inbox, chat, files) {
    state.ceo.lastRun = Date.now();
    if (!report) {
      state.ceo.failedAt = Date.now();
      state.chat.push({ from: 'ceo', at: Date.now(), text: `(The CEO session ended without a report: ${whyNoReport(res)}. Trying again in 5 minutes.)` });
      return;
    }
    for (const c of chat) c.handled = true;
    // Plan requests: the CEO's questions wait in the chat for your answers (none drafted: you can still file it).
    for (const c of chat.filter((x) => x.mode === 'plan' && !x.dropped)) c.intake = planIntake((Array.isArray(report.intake) ? report.intake : []).find((i) => String(i?.request) === c.id), c.text, redact);
    for (const t of report.triage ?? []) {
      const j = state.jobs[String(t.issue)];
      if (!j || j.column !== 'inbox') continue;
      if (t.decision === 'ready') {
        Object.assign(j, { repos: t.repos ?? [], triageNote: t.note ?? '' });
        // Your labels decide; without one, the CEO's call ("plan": why), which puts the plan label on for you to see.
        const call = labelCall(j);
        const why = planWhy(t.plan, t.note);
        if (call === true) {
          move(j, 'planning', `triaged; the ${PLAN_LABEL()} label asks for a plan first`);
          continue;
        }
        if (call === null && why) {
          j.planAsk = { by: 'ceo', why };
          editLabels(j, [PLAN_LABEL()], []);
          move(j, 'planning', `triaged; the CEO wants a plan first: ${why}`);
          continue;
        }
        move(j, 'ready', why ? `triaged; the ${NO_PLAN_LABEL()} label skips the plan the CEO wanted (${why})` : 'triaged');
        checkBlockers(j);
      } else if (t.decision === 'needs-info') {
        if (!DRY) await gh.comment(j.repo, j.issue, `${t.comment}\n\n<sub>${CEO_SIGNATURE}. Reply on this issue, or remove the \`${statusLabel('needs-info')}\` label, and it is looked at again.</sub>`);
        move(j, 'needs-info', oneLine(t.comment, 120));
      }
    }
    // New work only when you asked for it in this run (the original factory's rule).
    if (chat.some((c) => c.mode !== 'plan') && report.newIssues?.length) {
      const refs = {}; // the CEO's ref → { repo, number } of the issue filed for it
      const repos = issueRepos(def());
      for (const n of report.newIssues.slice(0, 8)) {
        const R = repos.includes(n.repo) ? n.repo : repos.find((r) => repoBy(def(), r)?.name === n.repo) ?? repos[0];
        // "Depends on #N" only reads within one repo: a dependency filed in another repo is left to the note.
        const deps = (n.dependsOn ?? []).map((d) => (String(d).startsWith('#') ? Number(String(d).slice(1)) : refs[d]?.repo === R ? refs[d].number : null)).filter(Boolean);
        const body = `${deps.length ? `Depends on ${deps.map((d) => `#${d}`).join(', ')}\n\n` : ''}${n.body}\n\n<sub>Filed by the software factory's CEO at the manager's request.</sub>`;
        // the images the CEO tied to it: only refs to images of this run's messages
        const { images, dropped } = pickImages(files, n.attachments);
        if (dropped.length) activity(`"${oneLine(n.title, 80)}": left out attachments that aren't images of the messages the CEO read: ${dropped.join(', ')}`);
        if (DRY) {
          activity(`dry run: would file "${n.title}" in ${R}`);
          wouldAttach(n.title, images);
          continue;
        }
        // a bigger one is filed for a plan first, with the plan label on it like a triaged one
        const why = planWhy(n.plan);
        // filed with the labels it ends up with: the move below has nothing left to label
        const j = await fileWithImages(R, images, { title: n.title, body, labels: [label(), ...(why ? [PLAN_LABEL(), statusLabel('planning')] : [])], column: why ? 'inbox' : 'ready', repos: n.repos ?? [], ...(why && { planAsk: { by: 'ceo', why } }) });
        refs[n.ref] = { repo: R, number: j.issue };
        if (why) move(j, 'planning', `filed by the CEO for a plan first: ${why}`);
        else checkBlockers(j);
        activity(`${ref(j)} filed by the CEO: ${n.title}`);
      }
    }
    for (const d of report.setDependencies ?? []) {
      const j = state.jobs[String(d.issue)];
      if (!j || DRY) continue;
      const kept = String(j.body ?? '').split('\n').filter((l) => !/^\s*(depends\s+on|blocked\s+by)\b/i.test(l)).join('\n').trim();
      j.body = `${d.dependsOn.length ? `Depends on ${d.dependsOn.map((n) => `#${n}`).join(', ')}\n\n` : ''}${kept}`;
      await gh.editBody(j.repo, j.issue, j.body);
    }
    if (Number.isInteger(report.workers)) ctx.setWorkers(report.workers, `${def().name}'s CEO`);
    state.chat.push({ from: 'ceo', at: Date.now(), text: report.message || res.text.replace(/```json[\s\S]*```/, '').trim() });
    state.chat = recentChat(state.chat, 80);
    pruneChat();
  }

  // ---------- security audit ----------

  function startAudit(agent) {
    state.pendingAudit = false;
    launch({
      kind: 'audit', role: 'audit', template: 'security-audit', agent, plan: allRepos(), prompt: auditTask(def().name),
      after: (res, report) => {
        if (!report) return activity(`security audit by ${agent} ended without a report (${whyNoReport(res)})`);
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
      '', `**Recommended fix:** ${f.fix ?? ''}`, '', `<sub>From the software factory's security audit of ${def().name}, ${new Date(audit.at).toISOString().slice(0, 10)}.</sub>`,
    ].join('\n');
    const R = issueRepos(def())[0];
    const n = await gh.createIssue(R, { title: `[security] ${f.title}`, body: redact(body), labels: ['security', ...(forFactory ? [label()] : [])] });
    f.decision = { filed: n, repo: R };
  }

  function acceptFinding(f) {
    const file = path.join(project.dir, 'security-baseline.md');
    const text = (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : read('security-baseline.md')).replace(/^\(none yet\)\n?/m, '');
    fs.writeFileSync(file, `${text.trimEnd()}\n- [${f.severity}] ${f.title} — ${f.location ?? ''} — accepted ${new Date().toISOString().slice(0, 10)}\n`);
    f.decision = 'accepted';
  }

  // ---------- setup: the agent that works out how to run the project ----------

  function startSetup() {
    if (busy[busyKey('setup')]) throw new Error('the setup agent is already talking to you');
    const r = launch({
      kind: 'setup', role: 'setup', template: 'setup', agent: 'setup', plan: allRepos(), talkingMs: TALK_MS, minutes: TALK_MINUTES,
      prompt: def().runtime
        ? `The project already has a run setup; the manager wants to go over it again. Read the repos, compare, and propose changes. Its current setup:\n\n${JSON.stringify(def().runtime, null, 2)}`
        : 'Work out how to run this project, as your instructions describe. Start by reading the repos.',
      after: (res, report) => {
        state.setup = { ...state.setup, running: false, endedAt: Date.now() };
        if (!report?.runtime) {
          state.setup.error = res.error === 'stopped by you' ? 'stopped' : `the setup talk ended without a proposal (${whyNoReport(res)})`;
          return;
        }
        const runtime = sanitizeRuntime(report.runtime);
        state.setup = { ...state.setup, error: null, proposal: { runtime, brief: redact(String(report.brief ?? '')), security: redact(String(report.security ?? '')), summary: redact(String(report.summary ?? '')) }, errors: validateRuntime(runtime, def(), ctx.takenBases(SLUG)) };
        activity(`setup: a run setup is proposed${state.setup.errors.length ? ` (${state.setup.errors.length} problems to fix)` : ''}: review it in the project's settings`);
      },
    });
    state.setup = { running: true, runId: r.id, startedAt: Date.now(), proposal: state.setup?.proposal ?? null, error: null };
    changed();
  }

  /** Only the runtime's known fields, in their expected shapes (the agent's JSON is data). */
  function sanitizeRuntime(rt) {
    if (!rt || typeof rt !== 'object') return {};
    return Object.fromEntries(Object.entries(rt).filter(([k, v]) => RUNTIME_FIELDS.includes(k) && v != null && v !== ''));
  }

  /** Saves a run setup (yours, or the proposal you edited) and the project's QA and security notes. */
  function saveRuntime({ runtime, brief, security }) {
    const next = { ...def() };
    if (runtime && Object.keys(runtime).length) next.runtime = sanitizeRuntime(runtime);
    else delete next.runtime;
    // The other projects' ports: the agents are shared, so their machines must not collide (saveProject can't see them).
    const clash = next.runtime ? validateRuntime(next.runtime, next, ctx.takenBases(SLUG)).filter((x) => x.includes('another project')) : [];
    if (clash.length) throw new Error(clash.join('; '));
    // The machines' own servers are on the old base port, which another project may now take: they stop, and the next
    // session replaces them. Not while a session or preview runs, also when it is first set: they would be told of a
    // server that their start didn't make.
    const port = def().runtime?.db?.port;
    const moved = port !== next.runtime?.db?.port;
    if (moved && ([...runs.values()].some((r) => r.project === SLUG && !r.endedAt) || ctx.preview.current()?.project === SLUG)) throw new Error('change db.port while no session or preview runs on this project');
    setDef(next); // validates
    if (moved && port != null) machines.stopServers().catch((err) => activity(`✗ could not stop the machines' old Postgres containers: ${oneLine(err.message)}`));
    for (const [name, text] of [['brief.md', brief], ['security.md', security]]) if (typeof text === 'string') fs.writeFileSync(path.join(project.dir, name), `${text.trim()}\n`);
    readNotes();
    if (state.setup) state.setup = { ...state.setup, proposal: null, errors: [] };
    activity('run setup saved');
    changed();
  }

  /** The project's definition changed (settings): GitHub calls use the new label, machines the new layout. */
  function setDef(next) {
    saveProject(HOME, next);
    project.def = next;
    changed();
  }

  // The QA brief, security notes and whether test accounts exist: read on load and when saved, not on every broadcast.
  let notes = {};
  let hasAccounts = false;
  function readNotes() {
    const text = (n) => (fs.existsSync(path.join(project.dir, n)) ? fs.readFileSync(path.join(project.dir, n), 'utf8') : '');
    notes = { brief: text('brief.md'), security: text('security.md') };
    hasAccounts = fs.existsSync(path.join(project.dir, 'test-accounts.json'));
  }
  readNotes();

  // ---------- the dashboard ----------

  /**
   * A plan waiting for review, with what the dashboard shows of its phases: them and featureBranch (the approve dialog offers
   * "together" for 2+) and, for 2+, their build order.
   */
  function planView(j) {
    if (!j.plan?.text || j.column !== 'plan-review') return {};
    const phases = planPhases(j.plan.text).map(({ body, ...p }) => p);
    return { plan: { ...j.plan, phases, featureBranch: featureBranch(j), ...(phases.length > 1 && { phaseMap: phaseMap(phases) }) } };
  }

  /** The gates by name, for choosing which run in every round: { name, repos, ms: how long they last took, or null }. */
  function testsView() {
    const gates = def().runtime?.gates ?? [];
    const runs = Object.values(state.jobs).filter((j) => j.gates?.results).sort((a, b) => b.gates.at - a.gates.at);
    // a whole run only: not one of just the failed tests, nor one cut short by a failure
    const took = (g) => runs.flatMap((j) => j.gates.results).find((x) => sameGate(x, g) && x.ok && !x.again && !x.only)?.ms;
    return [...new Set(gates.map((g) => g.name))].map((name) => {
      const own = gates.filter((g) => g.name === name);
      const ms = own.map(took).filter(Number.isFinite);
      return { name, repos: own.map((g) => g.repo), ms: ms.length ? ms.reduce((a, b) => a + b) : null };
    });
  }

  function snapshot() {
    const d = def();
    return {
      project: { ...d, issueRepos: issueRepos(d), childRepos: childRepos(d).map((r) => r.name), hasRuntime: hasRuntime(d), notes, accounts: hasAccounts, dir: project.dir },
      repos: d.repos.map((r) => r.github),
      tests: testsView(),
      pollHealth: health, costUsd: state.costUsd, usage: state.usage ?? {}, pendingAudit: state.pendingAudit, paused: !!state.paused, setup: state.setup,
      jobs: Object.values(state.jobs).map(({ body, comments, ...j }) => ({ ...j, later: laterOf(j), ...planView(j), ...(j.phases && { phaseMap: phaseMap(j.phases) }), digest: digests.status(issueTarget(j.id)), body: String(body ?? '').slice(0, 4000), mergePlan: mergePlan(j).map((p) => `${p.repo}#${p.number}`), inPhases: featureInPhases(j), qa: j.qa ? { ...j.qa, report: undefined, findings: j.qa.report?.security?.findings ?? [], acceptance: j.qa.report?.acceptance ?? [], problems: j.qa.report?.problems ?? [] } : null })),
      chat: recentChat(state.chat, 40),
      audits: state.audits,
      activity: state.activity.slice(0, 60),
    };
  }

  /** Counts for the project switcher. */
  function summary() {
    const jobs = Object.values(state.jobs);
    const count = (cols) => jobs.filter((j) => cols.includes(j.column)).length;
    return { slug: SLUG, name: def().name, repos: def().repos.length, open: jobs.filter((j) => !['merged', 'closed'].includes(j.column)).length, needsYou: count(['needs-you', 'plan-review', 'needs-info']), working: count(['building', 'qa', 'fixing', 'planning']), hasRuntime: hasRuntime(def()), paused: !!state.paused };
  }

  /** The dashboard's actions on this project: 'METHOD /path' → (body, ...ctx). Jobs and audit findings are looked up. */
  const routes = {
    'POST /api/project/pause': (b) => {
      state.paused = !!b.paused;
      activity(state.paused ? 'paused: no new sessions start on this project' : 'resumed');
    },
    'POST /api/ceo': (b) => {
      const text = String(b.text ?? '').trim();
      const files = checkFiles(b.files); // before anything is written: a refused message stores nothing
      if (!text && !files.length) throw new Error('empty message');
      if (text.length > MAX_REQUEST) throw new Error(`the message is longer than ${MAX_REQUEST} characters`);
      const id = crypto.randomUUID();
      const stored = files.length ? { files: storeFiles(CHAT_FILES, id, files) } : {};
      // Plan mode: the CEO drafts questions instead of filing issues, and the answers become an issue with a plan first.
      state.chat.push({ id, ...(b.mode === 'plan' && { mode: 'plan' }), from: 'manager', at: Date.now(), text, handled: false, ...stored });
    },
    'POST /api/ceo/intake': async (b) => {
      const c = planMsg(b);
      if (c.dropped) throw new Error('this plan request was dropped');
      if (c.intake?.filed) throw new Error('this plan request is filed already');
      if (!c.intake || intaking.has(c.id)) throw new Error('no questions wait for this request');
      const { title, summary, questions } = c.intake;
      const answers = redact(answersText(questions, b.answers ?? {}, String(b.note ?? ''), 'the recommendation').trim());
      const body = intakeIssueBody({ request: redact(c.text), summary, answers, asked: questions.length > 0 });
      const R = issueRepos(def())[0];
      // every image of the request goes with it: one request, one issue, nothing to choose
      const images = chatRefs([c], CHAT_FILES).filter((a) => a.image);
      if (DRY) {
        c.intake.filed = { dry: true, at: Date.now() };
        activity(`dry run: would file "${title}" in ${R} for a plan`);
        wouldAttach(title, images);
        return;
      }
      intaking.add(c.id);
      try {
        // Straight to Planning: you asked for the plan, and your answers are its triage.
        const j = await fileWithImages(R, images, { title, body, labels: [label(), PLAN_LABEL(), statusLabel('planning')], column: 'inbox', triageNote: summary, planAsk: { by: 'you' } });
        c.intake.filed = { id: j.id, issue: j.issue, at: Date.now() };
        move(j, 'planning', 'asked for in plan mode: a planner writes the plan');
        return { notice: `Filed ${ref(j)}: a planner writes the plan`, issue: j.id };
      } finally {
        intaking.delete(c.id);
      }
    },
    // A plan request you no longer want: nothing is filed, and the CEO doesn't draft its questions if it hasn't yet.
    'POST /api/ceo/intake/drop': (b) => {
      const c = planMsg(b);
      if (c.intake?.filed || intaking.has(c.id)) throw new Error('this plan request is filed already');
      c.dropped = true;
      c.handled = true; // the CEO drafts no questions for it
    },
    'POST /api/poll': () => void poll(),
    'POST /api/audit': () => {
      state.pendingAudit = true;
      activity('security audit requested: the next free agent runs it');
    },
    'POST /api/jobs/:n/approve': async (b, job) => {
      if (job.column !== 'needs-you' || job.qa?.verdict !== 'pass') throw new Error('only a job that passed QA can be approved');
      await whileEnding(job, async () => {
        activity(`${ref(job)} approved by you`);
        await mergeAll(job);
      });
      // A refused merge puts the card back where it was, often with the same reason: answer with it so the click shows.
      if (job.column !== 'merged') return { notice: `Merge stopped: ${job.why}${job.column === 'fixing' ? ' (sent back to the developer)' : ''}` };
    },
    // together (a plan of 2+ phases): built on one feature branch and merged as one (true, the default), or each phase
    // on its own (false)
    'POST /api/jobs/:n/approve-plan': (b, job) => {
      const together = approveTogether(b);
      const later = b?.later === undefined ? null : laterNames(b.later, def().runtime);
      if (job.run || job.column !== 'plan-review') throw new Error('no plan waits for approval');
      activity(`${ref(job)}: plan approved by you${together ? '' : ', each phase on its own'}`);
      approvePlan(job, 'on the dashboard', { together, later });
    },
    // which gates wait for the end (later: their names); the next QA start goes by it. A choice among the saved run
    // setup's gates: it makes the factory run nothing new, so it isn't Mac-only
    'POST /api/jobs/:n/tests': (b, job) => {
      const later = laterNames(b.later, def().runtime);
      if (done(job)) throw new Error('it is finished: nothing is left to test');
      if (job.phases) throw new Error('its phases each have their own choice, and the whole feature gets every test');
      job.later = later;
      activity(`${ref(job)}: ${later.length ? `left for the end: ${later.join(', ')}` : 'every test runs in every round'}`);
    },
    'POST /api/jobs/:n/revise-plan': (b, job) => {
      // Not once there are pull requests: a new plan would have them rebuilt from scratch on the same branch.
      if (job.run || !job.plan?.text || job.prs.length || job.phases || !['plan-review', 'needs-you'].includes(job.column)) throw new Error('no plan to revise');
      const note = String(b.note ?? '').trim();
      if (!note) throw new Error('say what to change');
      // Answers a failed session never delivered stay: their comment is the factory's, so no later session reads it.
      const { discuss, ...kept } = job.planRequest ?? {};
      job.planRequest = { ...kept, note };
      job.planRetries = 0;
      move(job, 'planning', 'sent back with your note');
    },
    // One round of your review: your answers to the plan's open questions (if it has any) and your comments on passages
    // you selected (a question to answer, a change to make), posted as one comment; the planner writes the next version.
    'POST /api/jobs/:n/review-plan': async (b, job) => {
      const waiting = () => !job.run && job.column === 'plan-review' && !!job.plan?.text;
      if (!waiting() || answering.has(job.id)) throw new Error('no plan waits for your review');
      // The questions' ids are positions (q1, q2…): answers to another version would read as answers to this one.
      const version = job.plan.version;
      if (Number(b.version) !== version) throw new Error(`plan v${version} is not the one you reviewed: reload the plan`);
      // kept redacted: the planner's answers show your questions again
      const asked = planComments(b.comments).map((c) => ({ ...c, quote: redact(c.quote), text: redact(c.text) }));
      const hasQuestions = job.plan.ask?.length > 0;
      const note = String(b.note ?? '');
      if (!hasQuestions && !asked.length) throw new Error('nothing to send: select a passage to comment on it');
      // the note ends your answers, or your comments when no question is open
      const answers = hasQuestions ? redact(answersText(job.plan.ask, b.answers ?? {}, note)) : '';
      const comments = asked.length ? redact(commentsText(asked, hasQuestions ? '' : note)) : '';
      const text = reviewText({ answers, comments });
      answering.add(job.id);
      try {
        // Posted before the move: a comment that failed leaves the plan where it was, and your review in the form.
        if (!DRY) await gh.comment(job.repo, job.issue, `${answersComment({ version, text, review: asked.length > 0 })}\n\n${footer('Posted')}`);
      } finally {
        answering.delete(job.id);
      }
      // Approved, replied to or revised while the comment was posted: that move stands.
      if (!waiting() || job.plan.version !== version) throw new Error(`plan v${version} moved on while your review was posted; it is on the issue`);
      job.planRequest = { answers, comments, asked };
      job.planRetries = 0;
      move(job, 'planning', `your ${asked.length ? 'review' : 'answers'} of plan v${version}`);
    },
    // Your call on the CEO's (or a label's): the labels change on the issue too, so GitHub and the board agree.
    'POST /api/jobs/:n/skip-plan': (b, job) => {
      if (!canReroute(job, ['planning', 'plan-review'])) throw new Error('no plan to skip');
      editLabels(job, [NO_PLAN_LABEL()], [PLAN_LABEL()]);
      delete job.planRequest;
      noPlan(job, 'ready', `built without a plan, at your request${job.plan?.text ? ` (plan v${job.plan.version} is not used)` : ''}`);
      checkBlockers(job);
    },
    'POST /api/jobs/:n/plan-first': (b, job) => {
      if (!canReroute(job, ['ready', 'blocked'])) throw new Error('only an issue waiting to be built can be planned first');
      editLabels(job, [PLAN_LABEL()], [NO_PLAN_LABEL()]);
      job.planAsk = { by: 'you' };
      job.planRetries = 0;
      move(job, 'planning', 'a plan first, at your request');
    },
    'POST /api/jobs/:n/discuss-plan': (b, job) => {
      if (job.run || !job.plan?.text || job.column !== 'plan-review') throw new Error('no plan to discuss');
      job.planRequest = { discuss: true };
      move(job, 'planning', 'waiting for a free agent to talk the plan through with you');
    },
    // also a plan built together while In phases, once a phase has landed: a fix on its feature branch
    'POST /api/jobs/:n/send-back': (b, job) => {
      const refused = sendBackRefusal(job);
      if (refused) throw new Error(refused);
      // its feature PRs being opened or marked ready: the fix would end on PRs whose state the job doesn't hold yet
      if (opening.has(job.id)) throw new Error("its feature's pull requests are being opened: try again in a moment");
      // a sync's merge commit would land under the fix (counted as its push, or refusing it)
      if (syncing.has(job.id)) throw new Error('the default branch is being merged into its feature branch: try again in a moment');
      const last = job.qa?.report?.problems?.map((p) => `- ${p.repo ?? ''}: ${p.what}`).join('\n');
      sendToFix(job, `The manager's note: ${b.note || '(none)'}${last ? `\n\nQA's last problems:\n${last}` : ''}`);
    },
    'POST /api/jobs/:n/retry-qa': (b, job) => {
      if (job.run || !job.prs.length) throw new Error('nothing to test');
      if (featureInPhases(job)) throw new Error('its phases are still being built: the whole feature is tested once every phase has landed');
      job.qaRetries = 0;
      delete job.lateRun; // all of it again, not only the gates left for the end
      move(job, 'qa', 'QA again, at your request');
    },
    'POST /api/jobs/:n/retry': async (b, job) => {
      if (job.run) throw new Error('a session is running');
      if (job.qa?.verdict === 'pass' && queueLate(job)) return; // only the tests left for the end: QA passed
      if (job.phases) {
        // a conflict with the default branch that one fix didn't solve gets another fix on the next sync
        for (const x of Object.values(job.feature?.repos ?? {})) delete x.conflict;
        // the feature's PRs are open: they are what is tested (QA of the whole feature)
        if (job.feature && job.prs.length && !featureInPhases(job)) return move(job, 'qa', 'the whole feature again, at your request');
        // a plan built in phases is never built itself: filing the rest, or waiting for them again
        move(job, 'phases', 'its phases again, at your request');
        followPhases(job);
        return void syncFeature(job).catch((err) => activity(`${ref(job)}: could not sync its feature branch: ${oneLine(err.message, 160)}`));
      }
      if (job.prs.length) return move(job, 'qa', 'again, at your request');
      if (wantsPlan(job) && !job.plan?.approved) {
        job.planRetries = 0;
        return move(job, 'planning', 'the plan again, at your request');
      }
      // Work committed but never pushed is finished where it is, not rebuilt from the default branch.
      const what = job.agent && job.branch ? await committedWork(job.agent, job) : null;
      if (!what) return move(job, 'ready', 'again, at your request');
      sendToFix(job, `The manager asked you to finish it: ${what}, with no pull request yet.`, 'continue');
    },
    // For work that landed some other way (merged by hand on GitHub) or isn't wanted: the factory merges nothing.
    'POST /api/jobs/:n/close': async (b, job) => {
      if (job.run || job.column !== 'needs-you') throw new Error('only an issue that waits for you, with no session running, can be closed');
      const prs = job.prs.map((p) => p.url).join(', ');
      await whileEnding(job, () => finish(job, 'closed', `Closed by the manager from the factory dashboard; the factory merged nothing${prs ? ` (its pull requests: ${prs})` : ''}${job.phases ? '. Its open phases close with it' : ''}.`, 'closed by you'));
      if (job.phases) await closePhases(job);
    },
    'POST /api/jobs/:n/stop': (b, job) => {
      runs.get(job.run)?.handle?.kill('stopped by you');
      needsYou(job, 'stopped by you');
    },
    'POST /api/audits/:id/:fid/file': async (b, audit, f) => fileFinding(audit, f, !!b.factory),
    'POST /api/audits/:id/:fid/accept': (b, audit, f) => acceptFinding(f),
    // the PR branches, or for a plan built together every phase landed so far (its feature branch)
    'POST /api/jobs/:n/preview': (b, job) => ctx.preview.start(api, job, previewRefs(job, def().repos), previewAbout(job)),
    'POST /api/digest': async (b) => {
      const { job, target, refs, grouped } = await prTarget(b);
      digests.start(target, refs, job ? digestContext(job) : {}, { force: !!b.force, grouped });
    },
    'POST /api/digest/links': (b) => changeLinks(b),
    // A question about one group of the Changes view: answered before the reply, which carries the digest's threads.
    'POST /api/digest/ask': async (b) => {
      const { target, refs } = await prTarget(b, { lenient: true });
      return { data: await digests.ask(target, refs, { group: String(b.group ?? ''), question: b.question, hunk: b.hunk ? String(b.hunk) : null, selection: b.selection, simple: !!b.simple }) };
    },
    // A diagram of one group of the Changes view (or the whole change): drawn before the reply, which carries them all.
    'POST /api/digest/visualize': async (b) => {
      const { target, refs } = await prTarget(b, { lenient: true });
      return { data: await digests.visualize(target, refs, { group: String(b.group ?? ''), lens: String(b.lens ?? ''), force: !!b.force }) };
    },
    // A question (or Teach me) about a file in the Code view: answered before the reply, which carries the file's thread.
    'POST /api/code/ask': async (b) => ({ data: await explorer.ask({ repo: String(b.repo ?? ''), path: b.path, question: b.question, selection: b.selection, teach: !!b.teach }) }),
    // A file's key parts: kept until the file changes, so a second press is instant.
    'POST /api/code/guide': async (b) => ({ data: await explorer.guide({ repo: String(b.repo ?? ''), path: b.path, force: !!b.force }) }),
    // A diagram of a file or some of its lines: drawn before the reply, kept until the file changes.
    'POST /api/code/visualize': async (b) => ({ data: await explorer.visualize({ repo: String(b.repo ?? ''), path: b.path, lens: String(b.lens ?? ''), selection: b.selection, force: !!b.force }) }),
    // A walkthrough of a repo: started now, written in the background (minutes), kept until written again.
    'POST /api/code/tour': async (b) => ({ data: await explorer.writeTour({ repo: String(b.repo ?? ''), topic: String(b.topic ?? ''), force: !!b.force }) }),
    'POST /api/machines/:name/refresh-db': async (b, name) => {
      if (!config.agents.includes(name)) throw new Error(`${name} is not one of the agents`);
      if (busy[busyKey(name)]) throw new Error(`${name} is working`);
      if (!def().runtime?.db) throw new Error('this project has no database to copy');
      await machines.refreshDatabase(name, ctx.agentIndex(name));
      activity(`${name}'s database copied again from ${def().runtime.db.source}`);
    },
    'POST /api/setup/stop': () => runs.get(state.setup?.runId)?.handle?.kill('stopped by you'),
    'POST /api/setup/discard': () => {
      if (state.setup) state.setup = { ...state.setup, proposal: null, errors: [] };
    },
  };

  /** Looks up a route's job or audit finding: [ctx args] or null when there is no such thing. */
  function routeContext(pattern, args) {
    if (pattern.startsWith('/api/jobs/')) {
      const job = state.jobs[args[0]];
      return job ? [job] : null;
    }
    if (pattern.startsWith('/api/audits/')) {
      const audit = state.audits.find((a) => a.id === args[0]);
      const f = audit?.findings.find((x) => x.id === args[1]);
      return f ? [audit, f] : null;
    }
    return args;
  }

  /** A file of an issue's evidence (QA screenshots, plan mockups), or null. */
  function evidenceFile(id, folder, name) {
    if (/^\.+$/.test(id) || (!state.jobs[id] && !fs.existsSync(path.join(dirs.evidence, id)))) return null;
    const file = path.join(dirs.evidence, id, folder, name);
    return fs.existsSync(file) ? file : null;
  }

  /** Deletes the attachments of messages no longer in the chat; a failure is an activity line, never a crash. */
  function pruneChat() {
    try {
      pruneChatFiles(CHAT_FILES, state.chat);
    } catch (err) {
      activity(`✗ could not delete old chat attachments: ${oneLine(err.message, 120)}`);
    }
  }

  /**
   * The project leaves the factory: kill its sessions; the server waits for them, then saves and moves the folder. A
   * session's after step (GitHub comments, labels, evidence files) is skipped from here on, since it would run against
   * a project that is gone and recreate its folder.
   */
  function killAll(why) {
    removed = true;
    for (const r of runs.values()) if (r.project === SLUG) r.handle?.kill(why);
  }

  const api = {
    get def() {
      return project.def;
    },
    dir: project.dir,
    slug: SLUG,
    machines,
    busyKey, poll, pickWork, maybeCeo, oldestWaiting, startSetup, saveRuntime, snapshot, summary, routes, routeContext, evidenceFile, flush, killAll, setDef, activity,
    /** Jobs still on the board (not merged or closed). */
    openJobs: () => Object.values(state.jobs).filter((j) => !['merged', 'closed'].includes(j.column)).length,
    previewLog: (job) => {
      const r = createRun('preview', 'you', job);
      changed();
      return { id: r.id, log: r.log, end: (ok) => { Object.assign(r, { endedAt: Date.now(), ok }); r.log.close(); ctx.trimRuns(); changed(); } };
    },
    digestView, openPrList, fileAt,
    /** A stored attachment of a message still in the chat (chatfiles.mjs), or null. */
    chatFile: (id, file) => chatFile(CHAT_FILES, state.chat, id, file),
    // The Code view's reads (explore.mjs): GET path → its JSON body, from the query (URLSearchParams).
    codeGets: {
      '/api/code/tree': (q) => explorer.tree(q.has('fresh')),
      '/api/code/file': (q) => explorer.file(q.get('repo'), q.get('path')),
      '/api/code/usages': (q) => explorer.usages(q.get('repo'), q.get('path')),
      '/api/code/tours': (q) => explorer.tours(q.get('repo')),
      '/api/code/tour': async (q) => ({ tour: await explorer.tour({ repo: q.get('repo'), topic: q.get('topic') }) }),
    },
    recover: () => {
      recoverAfterRestart();
      flush(true);
    },
    testAccountSecrets: () => {
      try {
        const { accounts } = JSON.parse(fs.readFileSync(path.join(project.dir, 'test-accounts.json'), 'utf8'));
        return Object.values(accounts).flatMap((a) => [a.password]);
      } catch {
        return [];
      }
    },
    ensureLabels: async () => {
      for (const R of issueRepos(def())) await gh.ensureLabels(R);
    },
  };
  return api;
}
