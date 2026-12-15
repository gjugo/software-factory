// A plan approved "together", end to end through project.mjs with a fake gh: the feature branch, the phases' build
// plans, a phase landing on the feature branch, and the feature's PRs once every phase has landed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProject } from './project.mjs';

const FACTORY = path.dirname(fileURLToPath(import.meta.url));
const FEATURE = 'factory/feature-16-gift-cards';
const PLAN = ['### Summary', 'Gift cards.', '', '### Phases', '#### Phase 1: API', 'Goal: store them.', 'Depends on: none', '', '#### Phase 2: UI', 'Goal: show them.', 'Depends on: Phase 1', ''].join('\n');

/** A gh that records every call; `answers[name]` (a function or a value) says what a call returns. */
function fakeGh(answers) {
  const calls = [];
  const gh = new Proxy({}, {
    get: (_, name) => async (...args) => {
      calls.push([name, ...args]);
      const a = answers[name];
      return typeof a === 'function' ? a(...args) : a;
    },
  });
  return { gh, calls, called: (name) => calls.filter((c) => c[0] === name) };
}

/** Waits for the factory's background work (filing phases, opening PRs) until `ok()` holds. */
async function until(ok) {
  for (let i = 0; i < 100 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ok(), 'timed out waiting');
}

function setup(answers = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-feature-'));
  const dir = path.join(home, 'projects', 'shop');
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    jobs: { 16: { id: '16', repo: 'o/api', issue: 16, title: 'Gift cards', body: 'Sell them.', column: 'plan-review', repos: [], prs: [], runs: [], round: 0, createdAt: now, updatedAt: now, ghLabels: ['factory'], plan: { version: 1, text: PLAN, approved: null } } },
  }));
  let issue = 16;
  const fake = fakeGh({
    createIssue: () => (issue += 1),
    openIssues: () => [{ number: 16, title: 'Gift cards', body: 'Sell them.', labels: [{ name: 'factory' }, { name: 'factory:phases' }], comments: [] }],
    openIssueNumbers: () => new Set([16]),
    prsForBranch: () => [],
    openPrs: () => [],
    prState: () => 'OPEN',
    comment: () => 'https://github.com/o/api/issues/16#issuecomment-1',
    prCreate: (repo) => ({ number: 90, url: `https://github.com/${repo}/pull/90` }),
    ...answers,
  });
  const def = { slug: 'shop', name: 'Shop', label: 'factory', issues: { mode: 'one', repo: 'o/api' }, repos: [{ name: 'api', github: 'o/api', defaultBranch: 'main' }, { name: 'web', github: 'o/web', defaultBranch: 'develop' }] };
  const dirs = { logs: path.join(home, 'logs'), runs: path.join(home, 'runs') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const ctx = {
    config: { agents: ['ana', 'bruno'], port: 1, sessionMinutes: {}, maxFixRounds: 3, autoMerge: false, explore: {}, digest: {}, claude: 'false', model: '' },
    FACTORY, HOME: home, DRY: false, dirs, redact: (s) => s, IMPECCABLE: '', health: { tools: [] }, MAX_WORKERS: 4, runs: new Map(), busy: {},
    preview: { current: () => null, stop: async () => undefined, index: 19 },
    stopping: () => false, activeAgents: () => ['ana', 'bruno'], agentIndex: () => 1, changed: () => undefined, scheduleTick: () => undefined,
    trimRuns: () => undefined, secretsFor: () => ({}), takenBases: () => new Set(), setWorkers: () => undefined,
    gh: fake.gh,
  };
  const p = createProject(def, ctx);
  const jobs = () => p.snapshot().jobs;
  const job = (n) => jobs().find((j) => j.issue === n);
  const route = (name, n, body = {}) => p.routes[name](body, p.routeContext('/api/jobs/:n', [String(n)])[0]);
  return { p, fake, job, route, ctx };
}

test('a 2-phase plan approved together: the feature branch in every repo, then its phases, each built from it', async (t) => {
  const { p, fake, job, route } = setup();
  assert.equal(job(16).plan.phases.length, 2); // the approve dialog offers the choice
  assert.equal(job(16).plan.phaseMap.nodes.length, 2); // and the Plan tab draws their build order
  assert.throws(() => route('POST /api/jobs/:n/approve-plan', 16, { together: 'yes' }), /true or false/);
  assert.equal(job(16).column, 'plan-review');
  route('POST /api/jobs/:n/approve-plan', 16, {});
  await until(() => job(18));
  assert.equal(job(16).feature.branch, FEATURE);
  assert.deepEqual(fake.called('createBranch').map((c) => c.slice(1)), [['o/api', FEATURE, 'main'], ['o/web', FEATURE, 'develop']]);
  assert.deepEqual(Object.keys(job(16).feature.repos), ['o/api', 'o/web']);
  assert.match(fake.called('comment').at(-1)[3], /built from the feature branch `factory\/feature-16-gift-cards`/);
  assert.equal(job(16).column, 'phases');
  assert.deepEqual([job(17).column, job(18).column], ['ready', 'blocked']);

  // the phase's build checks out the feature branch in every repo (the session itself is stopped before it starts)
  let plan = null;
  p.machines.prepare = async (agent, pl) => {
    plan = pl;
    throw new Error('no machine in a test');
  };
  p.machines.release = async () => undefined;
  // work left without a PR is counted from where the build started: the feature branch holds the earlier phases
  let bases = null;
  p.machines.aheadOfMain = async (agent, branch, baseOf) => {
    bases = p.def.repos.map((r) => baseOf?.(r) ?? 'origin/<default>');
    return [];
  };
  p.pickWork('ana')();
  await until(() => job(17).column === 'needs-you');
  t.diagnostic(job(17).why);
  assert.deepEqual(plan, { api: { branch: job(17).branch, from: `origin/${FEATURE}` }, web: { branch: job(17).branch, from: `origin/${FEATURE}` } });
  assert.deepEqual(bases, [`origin/${FEATURE}`, `origin/${FEATURE}`]);
});

test('each phase on its own: no feature branch, built from the default branch as before', async () => {
  const { fake, job, route } = setup();
  route('POST /api/jobs/:n/approve-plan', 16, { together: false });
  await until(() => job(18));
  assert.equal(job(16).feature, undefined);
  assert.equal(fake.called('createBranch').length, 0);
});

test('creating the feature branch fails: the plan waits for you, and Try again creates the rest', async () => {
  let fail = true;
  const { fake, job, route } = setup({ createBranch: (repo) => { if (fail && repo === 'o/web') throw new Error('HTTP 403'); } });
  route('POST /api/jobs/:n/approve-plan', 16, {});
  await until(() => job(16).column === 'needs-you');
  assert.match(job(16).why, /could not create the feature branch factory\/feature-16-gift-cards: o\/web: HTTP 403 \(1 of 2 repos have it\)\. Try again creates the rest/);
  assert.equal(fake.called('createIssue').length, 0);
  fail = false;
  await route('POST /api/jobs/:n/retry', 16);
  await until(() => job(18));
  assert.deepEqual(fake.called('createBranch').map((c) => c[1]), ['o/api', 'o/web', 'o/web']);
});

/** A together-plan with both phases filed; phase 17 passed QA with PR o/api#7 and waits to land. */
async function filed(answers) {
  const s = setup(answers);
  s.route('POST /api/jobs/:n/approve-plan', 16, {});
  await until(() => s.job(18));
  const raw = s.p.routeContext('/api/jobs/:n', ['17'])[0];
  Object.assign(raw, { column: 'needs-you', branch: 'factory/issue-17-api', qa: { verdict: 'pass' }, prs: [{ repo: 'o/api', number: 7, url: 'https://github.com/o/api/pull/7', state: 'OPEN' }], qaHeads: { 'o/api#7': 'abc' }, devSummary: 'The API.' });
  return { ...s, raw };
}
const view = (over = {}) => () => ({ state: 'OPEN', baseRefName: FEATURE, mergeable: 'MERGEABLE', headRefOid: 'abc', statusCheckRollup: [], ...over });

test('a phase that passed QA lands on the feature branch, not on main, and its issue closes as landed', async () => {
  const { fake, job, route } = await filed({ prView: view() });
  await route('POST /api/jobs/:n/approve', 17);
  assert.deepEqual(fake.called('prMerge').map((c) => c.slice(1)), [['o/api', 7]]);
  assert.equal(job(17).column, 'merged');
  assert.equal(job(17).landed.branch, FEATURE);
  const [, repo, n, comment] = fake.called('closeIssue').at(-1);
  assert.deepEqual([repo, n], ['o/api', 17]);
  assert.match(comment, /Landed on `factory\/feature-16-gift-cards` \(not on the default branch yet\)/);
});

test('a phase landing is refused as a merge would be: wrong base, a conflict, still-running checks', async () => {
  let s = await filed({ prView: view({ baseRefName: 'main' }) });
  await s.route('POST /api/jobs/:n/approve', 17);
  assert.equal(s.fake.called('prMerge').length, 0);
  assert.match(s.job(17).why, /targets main, not the feature branch/);

  s = await filed({ prView: view({ mergeable: 'CONFLICTING' }) });
  await s.route('POST /api/jobs/:n/approve', 17);
  assert.equal(s.job(17).column, 'fixing');
  assert.match(s.job(17).fixWhy, /conflicts with factory\/feature-16-gift-cards\. Merge origin\/factory\/feature-16-gift-cards into factory\/issue-17-api/);

  s = await filed({ prView: view({ statusCheckRollup: [{ __typename: 'CheckRun', status: 'IN_PROGRESS' }] }) });
  await s.route('POST /api/jobs/:n/approve', 17);
  assert.equal(s.job(17).column, 'needs-you');
  assert.match(s.job(17).why, /lands on factory\/feature-16-gift-cards on its own when they are green/);
  assert.ok(s.job(17).landWait.since);
});

test('a landing waits for its checks only while they run: a red check, or a send-back, ends the wait', async () => {
  const RUNNING = [{ __typename: 'CheckRun', status: 'IN_PROGRESS' }];
  let rollup = RUNNING;
  let s = await filed({ prView: () => view({ statusCheckRollup: rollup })() });
  await s.route('POST /api/jobs/:n/approve', 17);
  assert.ok(s.job(17).landWait.since);
  rollup = [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' }];
  await s.route('POST /api/jobs/:n/approve', 17);
  assert.match(s.job(17).why, /checks failed/);
  assert.equal(s.job(17).landWait, undefined); // no poll retries it (and lands it unasked once the checks are re-run)

  rollup = RUNNING;
  s = await filed({ prView: () => view({ statusCheckRollup: rollup })() });
  await s.route('POST /api/jobs/:n/approve', 17);
  assert.ok(s.job(17).landWait.since);
  s.route('POST /api/jobs/:n/send-back', 17, { note: 'not like this' });
  assert.equal(s.job(17).column, 'fixing');
  assert.equal(s.job(17).landWait, undefined); // back in Needs you with the old pass, it must not land on its own
});

/** GitHub's pull requests as the fake gh keeps them: prCreate opens one, prsForBranch finds it, prReady readies it. */
function prBook() {
  const prs = [];
  return {
    prs,
    answers: {
      prCreate: (repo, o) => {
        const pr = { repo, head: o.head, number: 90 + prs.length, url: `https://github.com/${repo}/pull/${90 + prs.length}`, state: 'OPEN', isDraft: !!o.draft, baseRefName: o.base };
        prs.push(pr);
        return { number: pr.number, url: pr.url };
      },
      prsForBranch: (repo, head) => prs.filter((p) => p.repo === repo && p.head === head),
      prReady: (repo, n) => {
        prs.find((p) => p.repo === repo && p.number === n).isDraft = false;
      },
    },
  };
}
const landPhase18 = (p) => Object.assign(p.routeContext('/api/jobs/:n', ['18'])[0], { column: 'merged', landed: { branch: FEATURE, at: 1 }, prs: [] });

test('from the first landing a draft feature PR per repo ahead; the last landing marks it ready and the plan goes to QA', async () => {
  const book = prBook();
  const { p, fake, job, route } = await filed({ prView: view(), compare: (repo) => (repo === 'o/web' ? 2 : 0), ...book.answers });
  await route('POST /api/jobs/:n/approve', 17);
  await until(() => job(16).prs.length);
  assert.deepEqual(fake.called('prCreate').map((c) => [c[1], c[2].base, c[2].head, c[2].draft]), [['o/web', 'develop', FEATURE, true]]);
  assert.match(fake.called('prCreate')[0][2].body, /1 of 2 phases have landed on `factory\/feature-16-gift-cards`[^]*- #18: phase 2, UI \(not landed yet\)/);
  assert.equal(job(16).column, 'phases'); // still building its phases: no QA yet
  assert.equal(job(16).branch, FEATURE);
  assert.deepEqual(job(16).prs.map((x) => [`${x.repo}#${x.number}`, x.isDraft]), [['o/web#90', true]]);
  assert.deepEqual([job(16).feature.repos['o/web'].ahead, job(16).feature.repos['o/api'].ahead, job(16).feature.drafted], [2, 0, 1]);
  // a poll with nothing new landed opens nothing and compares nothing again (beyond the main sync's own compare per
  // repo, each followed by its merge or fast-forward)
  const compares = fake.called('compare').length;
  await p.poll();
  await until(() => fake.called('mergeInto').length + fake.called('fastForward').length === 2);
  assert.equal(fake.called('compare').length, compares + 2);

  landPhase18(p);
  await p.poll();
  await until(() => job(16).column === 'qa');
  assert.equal(fake.called('prCreate').length, 1); // the draft is marked ready, not opened anew
  assert.deepEqual(fake.called('prReady').map((c) => c.slice(1)), [['o/web', 90]]);
  assert.doesNotMatch(fake.called('prEdit').at(-1)[3], /not landed yet|draft/);
  assert.deepEqual(job(16).prs.map((x) => [`${x.repo}#${x.number}`, x.isDraft]), [['o/web#90', false]]);
  assert.match(job(16).devSummary, /Phase 1 \(#17\): The API\./);
  assert.match(job(16).devReview[0].result, /every phase passed its own adversarial review/);
  // Try again on the whole feature goes back to its QA, not to the phases
  Object.assign(p.routeContext('/api/jobs/:n', ['16'])[0], { column: 'needs-you' });
  await route('POST /api/jobs/:n/retry', 16);
  assert.equal(job(16).column, 'qa');
});

/** A together-plan with its phases filed; the phase builds stop before a session starts (no machine in a test). */
async function building(answers) {
  const s = setup(answers);
  s.route('POST /api/jobs/:n/approve-plan', 16, {});
  await until(() => s.job(18));
  s.p.machines.prepare = async () => {
    throw new Error('no machine in a test');
  };
  s.p.machines.release = async () => undefined;
  s.p.machines.aheadOfMain = async () => [];
  const raw = (n) => s.p.routeContext('/api/jobs/:n', [String(n)])[0];
  return { ...s, raw };
}

test("before a phase builds, the default branch is merged into the feature branch; up to date or merged, it builds", async () => {
  const { p, fake, job } = await building({ compare: () => 1, mergeInto: (repo) => (repo === 'o/web' ? 'merged' : 'up-to-date') });
  p.pickWork('ana')();
  await until(() => job(17).column === 'needs-you'); // went on to build (and stopped at the machine)
  assert.deepEqual(fake.called('mergeInto').map((c) => c.slice(1)), [['o/api', FEATURE, 'main'], ['o/web', FEATURE, 'develop']]);
  assert.ok(job(16).feature.repos['o/api'].syncedAt && job(16).feature.repos['o/web'].syncedAt);
  assert.equal(job(16).column, 'phases');
});

test('a conflict with the default branch sends the plan to a fix on its feature branch, once; the phase waits', async () => {
  const { p, fake, job, raw } = await building({ compare: () => 1, mergeInto: (repo) => (repo === 'o/api' ? 'conflict' : 'up-to-date') });
  p.pickWork('ana')();
  await until(() => job(16).column === 'fixing' && !job(17).run);
  assert.equal(job(17).column, 'ready'); // its build waits for the fix instead
  assert.equal(job(16).branch, FEATURE); // the fix session works on, and may push, the feature branch
  assert.match(job(16).fixWhy, /o\/api: factory\/feature-16-gift-cards conflicts with main\. Merge origin\/main into factory\/feature-16-gift-cards, resolve, run the tests of what the merge touched and push\./);
  assert.ok(job(16).feature.repos['o/api'].conflict.sent);
  // while the plan is being fixed (its session running), its phases in Ready are not started
  raw(16).run = 'fix-session';
  assert.equal(p.pickWork('ana'), null);
  // the fix came back (afterDev: to its phases), and the default branch still conflicts: you, not a second fix
  Object.assign(raw(16), { run: null, column: 'phases' });
  p.pickWork('ana')();
  await until(() => job(16).column === 'needs-you');
  assert.match(job(16).why, /still conflicts with the default branch in o\/api, after a fix/);
  assert.equal(fake.called('mergeInto').filter((c) => c[1] === 'o/api').length, 2);
  // Try again: another fix on the next sync
  await p.routes['POST /api/jobs/:n/retry']({}, raw(16));
  await until(() => job(16).column === 'fixing');
});

test('a phase build waits for a sync already under way, and for the fix that sync sends the plan to', async () => {
  let release;
  const slow = new Promise((r) => {
    release = r;
  });
  const { p, job, route } = await building({ compare: () => 1, mergeInto: async (repo) => (repo === 'o/api' ? slow.then(() => 'conflict') : 'up-to-date') });
  await route('POST /api/jobs/:n/retry', 16); // its sync starts, and waits on GitHub
  p.pickWork('ana')();
  await new Promise((r) => setTimeout(r, 30));
  release();
  await until(() => job(16).column === 'fixing' && !job(17).run);
  assert.equal(job(17).column, 'ready'); // it never built on the branch the sync was changing
});

test("a fix of the bare feature branch goes to anyone free while its last developer is busy: its phases wait on it", async () => {
  const { p, ctx, job, raw } = await building({});
  Object.assign(raw(16), { column: 'fixing', agent: 'ana', branch: FEATURE, fixWhy: 'o/api: it conflicts.' });
  ctx.busy.ana = 'another-run'; // ana is working on something else
  const work = p.pickWork('bruno');
  assert.ok(work, 'bruno takes the fix rather than idling while #17 waits for it');
  work();
  assert.match(job(16).why, /bruno is fixing it/);
  await until(() => !job(16).run);
});

/** The plan's issue with every phase landed and its feature PR open in o/web, in `column`. */
const featureOpen = (raw, column) => Object.assign(raw(16), { column, branch: FEATURE, phases: raw(16).phases.map((x) => ({ ...x, merged: true })), prs: [{ repo: 'o/web', number: 90, url: 'https://github.com/o/web/pull/90', state: 'OPEN' }] });

test('still conflicting after a fix when its QA starts, the whole feature waits for you: not tested, not sent to a second fix', async () => {
  const { p, fake, job, raw } = await building({
    compare: () => 1, mergeInto: (repo) => (repo === 'o/web' ? 'conflict' : 'up-to-date'),
    prView: () => ({ state: 'OPEN', baseRefName: 'develop', mergeable: 'CONFLICTING', headRefOid: 'abc', statusCheckRollup: [] }),
  });
  featureOpen(raw, 'qa');
  raw(16).feature.repos['o/web'].conflict = { at: 1, sent: 2 };
  p.pickWork('bruno')();
  await until(() => !job(16).run);
  assert.equal(job(16).column, 'needs-you');
  assert.match(job(16).why, /still conflicts with the default branch in o\/web, after a fix/);
  assert.equal(fake.called('prView').length, 0);
});

test("QA of the whole feature records its branch's tip as the head it tested, not a PR head GitHub has yet to move", async () => {
  const { p, job, raw } = await building({
    compare: () => 1, mergeInto: () => 'merged', branchTip: () => 'merged-tip',
    prView: () => ({ state: 'OPEN', baseRefName: 'develop', mergeable: 'UNKNOWN', headRefOid: 'before-the-merge', statusCheckRollup: [] }),
  });
  featureOpen(raw, 'qa');
  p.pickWork('bruno')();
  await until(() => !job(16).run);
  assert.deepEqual(raw(16).qaHeads, { 'o/web#90': 'merged-tip' });
});

test('the feature branch is never synced while the plan waits for your approve after its QA passed', async () => {
  const { p, fake, job, raw } = await building({ compare: () => 1, mergeInto: () => 'merged' });
  Object.assign(raw(16), { column: 'needs-you', qa: { verdict: 'pass' }, branch: FEATURE, prs: [{ repo: 'o/web', number: 90, url: 'https://github.com/o/web/pull/90', state: 'OPEN' }] });
  p.pickWork('ana')();
  await until(() => job(17).column === 'needs-you');
  await p.poll();
  assert.equal(fake.called('mergeInto').length, 0);
  assert.equal(job(16).column, 'needs-you');
});

test("approving the whole feature merges its PRs, then deletes its feature branch where it is 0 ahead, by its own name only", async () => {
  const { fake, job, raw, route } = await building({
    prView: () => ({ state: 'OPEN', baseRefName: 'develop', mergeable: 'MERGEABLE', headRefOid: 'abc', statusCheckRollup: [] }),
    // o/web's branch went with its PR (--delete-branch); o/api's no phase changed
    compare: (repo) => {
      if (repo === 'o/web') throw new Error('HTTP 404');
      return 0;
    },
  });
  Object.assign(raw(16), { column: 'needs-you', qa: { verdict: 'pass' }, branch: FEATURE, qaHeads: { 'o/web#90': 'abc' }, prs: [{ repo: 'o/web', number: 90, url: 'https://github.com/o/web/pull/90', state: 'OPEN' }] });
  await route('POST /api/jobs/:n/approve', 16);
  assert.deepEqual(fake.called('prMerge').map((c) => c.slice(1)), [['o/web', 90]]);
  assert.deepEqual(fake.called('deleteBranch').map((c) => c.slice(1)), [['o/api', FEATURE]]);
  assert.ok(job(16).feature.repos['o/api'].deleted);
  assert.equal(job(16).column, 'merged');
});

test('Try it locally on the plan runs its feature branch in every repo, naming the phases landed so far', async () => {
  const book = prBook();
  const { ctx, job, route } = await filed({ prView: view(), compare: (repo) => (repo === 'o/web' ? 2 : 0), ...book.answers });
  let started = null;
  ctx.preview.start = (project, j, refs, about) => {
    started = { issue: j.issue, refs, about };
  };
  assert.throws(() => route('POST /api/jobs/:n/preview', 16), /no phase has landed on factory\/feature-16-gift-cards yet/);
  await route('POST /api/jobs/:n/approve', 17);
  await until(() => job(16).prs.length);
  route('POST /api/jobs/:n/preview', 16);
  assert.deepEqual(started, { issue: 16, refs: { api: `origin/${FEATURE}`, web: `origin/${FEATURE}` }, about: 'phases landed so far: #17 (1 of 2)' });
});

test('a problem found in the preview goes back as a fix on the feature branch, and back to In phases after it', async () => {
  const book = prBook();
  let head = 0;
  const { p, fake, job, route } = await filed({ prView: (repo, n) => (n === 7 ? view()() : { headRefOid: `h${(head += 1)}` }), compare: (repo) => (repo === 'o/web' ? 2 : 0), ...book.answers });
  await route('POST /api/jobs/:n/approve', 17);
  await until(() => job(16).prs.length);
  assert.throws(() => route('POST /api/jobs/:n/retry-qa', 16), /still being built/);
  const raw = p.routeContext('/api/jobs/:n', ['16'])[0];
  Object.assign(p.routeContext('/api/jobs/:n', ['18'])[0], { column: 'ready' });

  route('POST /api/jobs/:n/send-back', 16, { note: 'The cart badge overlaps the logo' });
  assert.equal(job(16).column, 'fixing');
  assert.match(job(16).fixWhy, /The manager's note: The cart badge overlaps the logo/);
  // while its feature branch is being fixed, the phase waiting in Ready waits on
  raw.run = 'elsewhere';
  assert.equal(p.pickWork('ana'), null);
  raw.run = null;

  let plan = null;
  p.machines.prepare = async (agent, pl) => {
    plan = pl;
    throw new Error('no machine in a test');
  };
  p.machines.release = async () => undefined;
  const edits = fake.called('prEdit').length;
  p.pickWork('ana')(); // the fix comes first
  await until(() => job(16).column === 'phases' && !job(16).run);
  assert.deepEqual(plan.web, { branch: FEATURE, from: `origin/${FEATURE}`, keep: false, owner: undefined });
  assert.equal(plan.api.from, `origin/${FEATURE}`);
  assert.match(job(16).why, /fixed on factory\/feature-16-gift-cards; the open phases build on it/);
  await until(() => fake.called('prEdit').length > edits); // its drafts brought up to date
  assert.equal(fake.called('prCreate').length, 1);
  // and now the phase is picked up
  assert.equal(typeof p.pickWork('ana'), 'function');
});

test('send-back on the plan is refused before anything has landed', async () => {
  const { route } = await filed({ prView: view() });
  assert.throws(() => route('POST /api/jobs/:n/send-back', 16, { note: 'x' }), /nothing to send back/);
});

test('a fix sent back while the last phase was landing goes to QA with the whole feature, its drafts marked ready', async () => {
  const book = prBook();
  let head = 0;
  const { p, fake, job, route } = await filed({ prView: (repo, n) => (n === 7 ? view()() : { headRefOid: `h${(head += 1)}` }), compare: (repo) => (repo === 'o/web' ? 2 : 0), ...book.answers });
  await route('POST /api/jobs/:n/approve', 17);
  await until(() => job(16).prs.length);
  route('POST /api/jobs/:n/send-back', 16, { note: 'fix it' });
  landPhase18(p);
  await p.poll();
  assert.equal(job(16).column, 'fixing'); // the feature's PRs wait for the fix
  assert.equal(fake.called('prReady').length, 0);
  p.machines.prepare = async () => {
    throw new Error('no machine in a test');
  };
  p.machines.release = async () => undefined;
  p.pickWork('ana')();
  await until(() => job(16).column === 'qa');
  assert.deepEqual(fake.called('prReady').map((c) => c.slice(1)), [['o/web', 90]]);
});

test('a fix In phases that pushed only to a repo with no draft yet goes back to In phases, and that repo gets its draft', async () => {
  const book = prBook();
  const ahead = { 'o/web': 2, 'o/api': 0 };
  const { p, fake, job, route } = await filed({ prView: (repo, n) => (n === 7 ? view()() : { headRefOid: 'unchanged' }), compare: (repo) => ahead[repo], ...book.answers });
  await route('POST /api/jobs/:n/approve', 17);
  await until(() => job(16).prs.length);
  assert.deepEqual(job(16).prs.map((x) => x.repo), ['o/web']);
  route('POST /api/jobs/:n/send-back', 16, { note: 'The API answers 500' });
  p.machines.prepare = async () => {
    ahead['o/api'] = 1; // the fix pushed to the feature branch in o/api only: o/web's draft head is unchanged
    throw new Error('no machine in a test');
  };
  p.machines.release = async () => undefined;
  p.pickWork('ana')();
  await until(() => job(16).column !== 'fixing' && !job(16).run);
  assert.equal(job(16).column, 'phases', job(16).why);
  await until(() => job(16).prs.length === 2);
  assert.deepEqual(fake.called('prCreate').map((c) => [c[1], c[2].draft]), [['o/web', true], ['o/api', true]]);
});

test('send-back on the plan waits while its feature PRs are being opened or marked ready', async () => {
  const book = prBook();
  const held = [];
  let hold = false;
  const count = (repo) => (repo === 'o/web' ? 2 : 0);
  const compare = (repo) => (hold ? new Promise((r) => held.push(() => r(count(repo)))) : count(repo));
  const { p, job, route } = await filed({ prView: view(), compare, ...book.answers });
  await route('POST /api/jobs/:n/approve', 17);
  await until(() => job(16).prs.length);
  hold = true;
  landPhase18(p);
  await p.poll(); // the last landing: the drafts are being marked ready
  assert.throws(() => route('POST /api/jobs/:n/send-back', 16, { note: 'x' }), /being opened/);
  hold = false;
  for (const go of held) go();
  await until(() => job(16).column === 'qa');
});

test("a phase landing during the plan's fix is not taken for the fix's own push", async () => {
  for (const [extra, column] of [[1, 'needs-you'], [2, 'phases']]) {
    const book = prBook();
    let head = 0;
    const { p, job, route } = await filed({
      prView: (repo, n) => (n === 7 ? view()() : { headRefOid: `h${(head += 1)}` }),
      compare: (repo, base) => (base.startsWith('h') ? extra : repo === 'o/web' ? 2 : 0), // h…: the draft's head before the fix
      ...book.answers,
    });
    await route('POST /api/jobs/:n/approve', 17);
    await until(() => job(16).prs.length);
    route('POST /api/jobs/:n/send-back', 16, { note: 'fix it' });
    const parent = p.routeContext('/api/jobs/:n', ['16'])[0];
    p.machines.prepare = async () => {
      // phase 18 (a PR in o/web) lands while the fix runs: one squash commit on the draft's head
      Object.assign(p.routeContext('/api/jobs/:n', ['18'])[0], { column: 'merged', landed: { branch: FEATURE, at: 1 }, prs: [{ repo: 'o/web', number: 8, url: 'u8', state: 'MERGED' }] });
      parent.phases[1].merged = true;
      throw new Error('no machine in a test');
    };
    p.machines.release = async () => undefined;
    p.pickWork('ana')();
    await until(() => !job(16).run && job(16).column !== 'fixing');
    assert.equal(job(16).column === 'needs-you' ? 'needs-you' : 'phases', column, `${extra} commit(s): ${job(16).why}`);
    if (column === 'needs-you') assert.match(job(16).why, /pushed nothing/);
  }
});
