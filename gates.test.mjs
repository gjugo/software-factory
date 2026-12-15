// The run setup's gates: run by the factory before QA (gates.mjs), and how QA's start uses them (project.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gateEnv, gateFailure, gateLines, gatePlan, gatesFor, laterNames, runCommand, runGates, stillFailing } from './gates.mjs';
import { createProject } from './project.mjs';
import { handleHook } from './terminal.mjs';
import { validateRuntime } from './projects.mjs';
import { gatesBlock, gateSteps } from './prompts.mjs';

const FACTORY = path.dirname(fileURLToPath(import.meta.url));
const tmp = (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-gates-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

test('a run setup’s gates: a repo of the project, a command, a folder inside the repo, 1–120 minutes', () => {
  const def = { repos: [{ name: 'api', github: 'o/api' }] };
  assert.deepEqual(validateRuntime({ gates: [{ repo: 'api', name: 'unit', run: 'npm test', cwd: 'server', minutes: 20 }] }, def), []);
  const e = validateRuntime({
    gates: [
      { repo: 'web', name: 'unit', run: 'npm test' },
      { repo: 'api', name: 'up', run: 'npm test', cwd: '../elsewhere' },
      { repo: 'api', name: 'abs', run: 'npm test', cwd: '/etc' },
      { repo: 'api', name: 'slow', run: 'npm test', minutes: 500 },
      { repo: 'api', name: 'empty', run: '  ' },
      { repo: 'api', name: 'odd', run: 'npm test', shell: 'zsh' },
      { repo: 'api', name: 'up', run: 'npm test' },
      { repo: 'o/api', name: 'slug', run: 'npm test' },
    ],
  }, def).join('\n');
  assert.match(e, /web is not one of the repositories/);
  assert.match(e, /o\/api is not one of the repositories/, 'by name: a gate named by its GitHub repo would never run');
  assert.match(e, /cwd "\.\.\/elsewhere" must be a path inside the repo/);
  assert.match(e, /cwd "\/etc" must be a path inside the repo/);
  assert.match(e, /minutes between 1 and 120/);
  assert.match(e, /api · empty: needs a command/);
  assert.match(e, /unknown field "shell"/);
  assert.match(e, /api · up: two gates have this name/);
  assert.deepEqual(validateRuntime({ gates: 'npm test' }, def), ['gates: a list']);
  const gate = (more) => validateRuntime({ gates: [{ repo: 'api', name: 'unit', run: 'npm test', ...more }] }, def).join('\n');
  assert.equal(gate({ failed: 'ls failed', rerun: 'npm test $FACTORY_FAILED_TESTS' }), '');
  assert.match(gate({ failed: 'ls failed' }), /"failed" and "rerun" go together/);
  assert.match(gate({ failed: 'ls failed', rerun: 'npm test' }), /rerun must use \$FACTORY_FAILED_TESTS/, 'or it would run everything, or nothing');
  assert.match(gate({ failed: 3, rerun: 'x $FACTORY_FAILED_TESTS' }), /failed must be a command/);
});

test('a command’s exit code and the end of its output; a timeout kills it', async () => {
  const ok = await runCommand('for i in $(seq 1 100); do echo line $i; done; echo err >&2');
  assert.equal(ok.code, 0);
  assert.equal(ok.tail.split('\n').length, 80);
  assert.match(ok.tail, /line 100\nerr$/);
  const bad = await runCommand('echo nope; exit 3');
  assert.deepEqual([bad.code, bad.tail, bad.timedOut], [3, 'nope', false]);
  const slow = await runCommand('sleep 5', { timeoutMs: 100 });
  assert.match((await runCommand('true', { cwd: '/nonexistent/x' })).tail, /the folder \/nonexistent\/x doesn't exist/);
  assert.ok(slow.timedOut && slow.code !== 0 && slow.ms < 3000);
});

test('what a command leaves running goes with it, and the result doesn’t wait for it', async () => {
  const r = await runCommand('sleep 30 & echo started', { timeoutMs: 15_000 });
  assert.deepEqual([r.code, r.tail, r.timedOut], [0, 'started', false]);
  assert.ok(r.ms < 10_000, `took ${r.ms} ms`);
});

test('install first, then each gate in its repo’s folder; a gate failing once only is flaky', async (t) => {
  const work = tmp(t);
  fs.mkdirSync(path.join(work, 'web', 'app'), { recursive: true });
  const rt = { install: [{ run: 'touch installed' }] };
  const gates = [
    { repo: 'api', name: 'where', run: 'test -f installed && pwd' }, // the root repo is the work folder itself
    { repo: 'web', name: 'flaky', cwd: 'app', run: 'if [ -f once ]; then exit 0; fi; touch once; exit 1' },
  ];
  const notes = [];
  const pids = [];
  const run = await runGates({ rt, gates, work, rel: { api: '', web: 'web' }, env: process.env, note: (l) => notes.push(l), onSpawn: (pid) => pids.push(pid) });
  assert.equal(run.ok, true);
  assert.equal(pids.filter(Number.isInteger).length, 4, 'every command’s process group is reported: install, where, flaky twice');
  assert.deepEqual(run.results.map((x) => [x.name, x.ok, x.flaky]), [['where', true, false], ['flaky', true, true]]);
  assert.ok(notes.some((l) => /web · flaky: passed on a second run \(flaky\) in \d+s/.test(l)));

  const broken = await runGates({ rt: { install: [{ run: 'echo no network; exit 7' }] }, gates, work, rel: {}, env: process.env });
  assert.deepEqual([broken.ok, broken.results.length], [false, 0]);
  assert.match(gateFailure(broken), /could not test your change: the install step "echo no network; exit 7" failed \(exit 7\)[\s\S]*no network/);
});

// A suite of three tests, in bash: `run` runs a, b and c, `rerun` those named; a test fails while broken/<name> is there.
const suite = (over = {}) => ({
  repo: 'api', name: 'unit',
  run: 'echo full >> log; rm -rf failed; mkdir failed; for x in a b c; do [ ! -e broken/$x ] || touch failed/$x; done; [ -z "$(ls failed)" ]',
  failed: 'ls failed',
  rerun: 'echo "only $FACTORY_FAILED_TESTS" >> log; for x in $FACTORY_FAILED_TESTS; do [ ! -e broken/$x ] || exit 1; done',
  ...over,
});
const suiteDir = (t, ...broken) => {
  const work = tmp(t);
  fs.mkdirSync(path.join(work, 'broken'));
  for (const b of broken) fs.writeFileSync(path.join(work, 'broken', b), '');
  const run = (gates, before) => runGates({ rt: {}, gates, work, rel: { api: '' }, env: process.env, before });
  return { work, run, log: () => fs.readFileSync(path.join(work, 'log'), 'utf8').trim().split('\n'), fix: (b) => fs.rmSync(path.join(work, 'broken', b)) };
};

test('a red gate runs only its failed tests again, and after a fix those come first', async (t) => {
  const { run, log, fix } = suiteDir(t, 'a', 'c');
  const red = await run([suite()]);
  assert.deepEqual(log(), ['full', 'only a c']);
  assert.deepEqual([red.ok, red.results[0].tests, red.results[0].only], [false, ['a', 'c'], undefined]);
  assert.match(gateFailure(red), /Failed: a, c\. The output ends[\s\S]*run those tests yourself until they pass/);

  fix('a'); // half a fix: the full suite doesn't run
  const still = await run([suite()], red.results);
  assert.deepEqual(log().slice(2), ['only a c', 'only a c']);
  assert.deepEqual([still.ok, still.results.length, still.results[0].only], [false, 1, 2]);
  assert.match(gateFailure(still), /ran the tests that failed in the last round, before the full gates, on your pushed commit and one failed/);

  fix('c'); // fixed: they pass, and then everything runs
  const green = await run([suite()], still.results);
  assert.deepEqual(log().slice(4), ['only a c', 'full']);
  assert.deepEqual([green.ok, green.results.length, green.results[0].only, green.results[0].flaky], [true, 1, undefined, false]);
});

test('a fix that breaks another test is still caught: the full gate follows', async (t) => {
  const { work, run, log, fix } = suiteDir(t, 'a');
  const red = await run([suite()]);
  fix('a');
  fs.writeFileSync(path.join(work, 'broken', 'b'), '');
  const r = await run([suite()], red.results);
  assert.deepEqual(log().slice(2), ['only a', 'full', 'only b']);
  assert.deepEqual([r.ok, r.results[0].tests], [false, ['b']]);
});

test('a failed test that passes on its own is flaky, and QA is told', async (t) => {
  const { run } = suiteDir(t, 'a');
  const r = await run([suite({ rerun: 'true "$FACTORY_FAILED_TESTS"' })]);
  assert.deepEqual([r.ok, r.results[0].flaky, r.results[0].tests], [true, true, undefined]);
  assert.match(gateLines(r.results), /passed once its failed tests \(1\) ran again on their own \(flaky\)/, 'not that the whole gate passed');
});

test('a test that fails once in the first pass is flaky too, though the full gate then passes', async (t) => {
  const { run, log } = suiteDir(t);
  const once = suite({ rerun: 'echo "only $FACTORY_FAILED_TESTS" >> log; [ -e tried ] || { touch tried; exit 1; }' });
  const r = await run([once], [{ repo: 'api', name: 'unit', ok: false, tests: ['a'] }]);
  assert.deepEqual(log(), ['only a', 'only a', 'full']);
  assert.deepEqual([r.ok, r.results[0].flaky, r.results[0].again], [true, true, 1]);
});

test('a failed test the fix renamed or deleted doesn’t fail forever: a second round running, the full gates follow', async (t) => {
  const { run, log } = suiteDir(t);
  const gate = suite({ rerun: 'echo "only $FACTORY_FAILED_TESTS" >> log; echo no such test; exit 1' });
  const red = await run([gate], [{ repo: 'api', name: 'unit', ok: false, tests: ['gone'] }]);
  assert.deepEqual([red.ok, log()], [false, ['only gone', 'only gone']]);
  assert.match(gateFailure(red), /only because you renamed or deleted it: the full gates run then/);
  const r = await run([gate], red.results);
  assert.deepEqual(log().slice(2), ['only gone', 'only gone', 'full']);
  assert.deepEqual([r.ok, r.results.length, r.results[0].only], [true, 1, undefined]);
});

test('a whole path in the checkout is kept relative to the gate’s folder: the next round may be on another machine', async (t) => {
  const { work, run, log } = suiteDir(t, 'a');
  const paths = [path.join(work, 'src/x.test.ts:12'), path.join(fs.realpathSync(work), '../y.test.ts'), path.join(fs.realpathSync(work), 'z.test.ts'), '/api/orders'];
  const r = await run([suite({ failed: `printf '%s\\n' ${paths.map((p) => `'${p}'`).join(' ')}`, rerun: 'echo "only $FACTORY_FAILED_TESTS" >> log; exit 1' })]);
  assert.deepEqual(r.results[0].tests, ['src/x.test.ts:12', path.join(fs.realpathSync(work), '../y.test.ts'), 'z.test.ts', '/api/orders'], 'one outside it stays as it is');
  assert.equal(log()[1], `only ${r.results[0].tests.join(' ')}`);
});

test('what `failed` says on stderr isn’t a test, and names are whatever the runner calls them', async (t) => {
  const { run, log } = suiteDir(t, 'a');
  await run([suite({ failed: 'echo "Picked up JAVA_TOOL_OPTIONS: -Xmx1g" >&2; printf "\\033[31mtests/test_a.py::test_x[1]\\033[0m\\nmod::it_works\\nsrc/routes/+page.test.ts:12\\n"' })]);
  assert.deepEqual(log(), ['full', 'only tests/test_a.py::test_x[1] mod::it_works src/routes/+page.test.ts:12']);
});

test('when the failed tests can’t be told for sure, the whole gate runs again', async (t) => {
  for (const failed of ['true', 'echo a; exit 1', 'echo a; echo "warning: no such file"', 'echo -Dx=y', 'echo "a;b"', 'echo a,b', 'seq 1 41', 'yes b | head -20000; echo a', '{ echo a; exit 1; } | sort']) {
    const { run, log } = suiteDir(t, 'a');
    const r = await run([suite({ failed })]);
    assert.deepEqual(log(), ['full', 'full'], failed);
    assert.deepEqual([r.ok, r.results[0].tests], [false, undefined], failed);
  }
});

test('a red gate’s output goes back to the developer, fenced so its backticks can’t end the block', async (t) => {
  const run = await runGates({ rt: {}, gates: [{ repo: 'api', name: 'unit', run: 'echo "expected \\`\\`\\`1\\`\\`\\` got 2"; exit 1' }], work: tmp(t), rel: { api: '' }, env: process.env });
  assert.equal(run.ok, false);
  assert.equal(run.results[0].exit, 1);
  const why = gateFailure(run);
  assert.match(why, /api · unit: `echo .*` exited 1/);
  assert.match(why, /````\nexpected ```1``` got 2\n````/);
});

test('a stopped run kills the gate at once and says so', async (t) => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 100);
  const started = Date.now();
  const run = await runGates({ rt: {}, gates: [{ repo: 'api', name: 'long', run: 'sleep 20' }], work: tmp(t), rel: { api: '' }, env: process.env, signal: stop.signal });
  assert.equal(run.stopped, true);
  assert.ok(Date.now() - started < 5000);
});

test('a gate gets no credential the factory holds, and the machine’s own variables', () => {
  const env = gateEnv({ PATH: '/bin', JAVA_HOME: '/jdk', GH_TOKEN: 'g', GITHUB_TOKEN: 'g', ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', AWS_SECRET_ACCESS_KEY: 's', NPM_TOKEN: 'n', DB_PASSWORD: 'p', SSH_AUTH_SOCK: '/agent', GIT_ASKPASS: '/ask', SSH_ASKPASS: '/ask' }, { FACTORY_TEST_DB: 'shop-test-ana' });
  assert.deepEqual(env, { PATH: '/bin', JAVA_HOME: '/jdk', FACTORY_TEST_DB: 'shop-test-ana', CI: 'true' });
});

test('the gates of the changed repos; the same green commits are not run again', () => {
  const rt = { gates: [{ repo: 'api', name: 'a' }, { repo: 'web', name: 'w' }] };
  assert.deepEqual(gatesFor(rt, new Set(['web'])).map((g) => g.name), ['w']);
  assert.deepEqual(gatesFor({}, new Set(['web'])), []);
  const passed = { ok: true, heads: { 'o/api#7': 'abc' }, results: [{ repo: 'api', name: 'a', ok: true }] };
  const todo = (last, head) => gatePlan([rt.gates[0]], last, { 'o/api#7': head }).todo.length;
  assert.deepEqual([todo(passed, 'abc'), todo(passed, 'def'), todo({ ...passed, ok: false }, 'abc'), todo(null, 'abc')], [0, 1, 1, 1]);
});

test('with gates, neither QA nor the developer is told to run them in full; without, both run the repos’ gates', () => {
  const none = gateSteps(undefined);
  assert.match(none.QA_GATES, /Run each changed repo's gates/);
  assert.match(none.DEV_GATES, /run each changed repo's gates on the final code/);
  const some = gateSteps([{ repo: 'api', name: 'unit', run: 'npm test' }]);
  assert.match(some.QA_GATES, /The factory ran the project's gates \(api · unit: npm test\)[\s\S]*Don't run them again/);
  assert.match(some.DEV_GATES, /the factory runs the project's gates \(api · unit: npm test\) on your pushed commit before QA/);
});

// ---------- QA's start, through project.mjs with a fake gh and a fake claude ----------

function qaSetup(t, gateRun, { job: extra = {}, prepare, install, waits, others = {}, config = {} } = {}) {
  const home = tmp(t);
  const work = path.join(home, 'work');
  fs.mkdirSync(path.join(work, 'api'), { recursive: true }); // repos side by side: api/ in the work folder
  const dir = path.join(home, 'projects', 'shop');
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    jobs: { 7: { id: '7', repo: 'o/api', issue: 7, title: 'Gift cards', body: 'Sell them.', column: 'qa', branch: 'factory/issue-7-gift-cards', agent: 'ana', repos: ['api'], prs: [{ repo: 'o/api', number: 9, url: 'https://github.com/o/api/pull/9', state: 'OPEN' }], runs: [], round: 0, createdAt: now, updatedAt: now, ghLabels: ['factory'], ...extra }, ...others },
  }));
  // claude: writes down that it ran, with its prompt, and exits (no report: QA tries again)
  const claude = path.join(home, 'claude');
  const ran = path.join(home, 'claude-ran');
  fs.writeFileSync(claude, `#!/bin/sh\nfor a; do last="$a"; done\nprintf '%s' "$last" > ${JSON.stringify(ran)}\n${waits ? 'exec sleep 30\n' : ''}`, { mode: 0o755 });
  const calls = [];
  const gh = new Proxy({}, { get: (_, name) => async (...args) => {
    calls.push(name);
    if (name === 'prView') return { state: 'OPEN', mergeable: 'MERGEABLE', headRefOid: 'abc', baseRefName: 'main' };
    if (name === 'prsForBranch') return [{ number: 9, url: 'https://github.com/o/api/pull/9', state: 'OPEN', isDraft: false, baseRefName: 'main' }];
    if (['downloadAttachments', 'openIssues', 'openPrs'].includes(name)) return [];
    return undefined;
  } });
  const def = { slug: 'shop', name: 'Shop', label: 'factory', issues: { mode: 'one', repo: 'o/api' }, repos: [{ name: 'api', github: 'o/api', defaultBranch: 'main' }], runtime: { gates: [gateRun].flat().map((g) => (typeof g === 'string' ? { repo: 'api', name: 'unit', run: g } : g)), ...(install && { install }) } };
  const dirs = { logs: path.join(home, 'logs'), runs: path.join(home, 'runs'), evidence: path.join(home, 'evidence') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const ctx = {
    config: { agents: ['ana', 'bruno'], port: 1, sessionMinutes: {}, maxFixRounds: 3, autoMerge: false, explore: {}, digest: {}, claude, model: '', ...config },
    FACTORY, HOME: home, DRY: false, dirs, redact: (s) => s.replaceAll('hunter2', '[redacted]'), IMPECCABLE: '', health: { tools: [] }, MAX_WORKERS: 4, runs: new Map(), busy: {},
    preview: { current: () => null, stop: async () => undefined, index: 19 },
    stopping: () => false, activeAgents: () => ['ana', 'bruno'], agentIndex: () => 2, changed: () => undefined, scheduleTick: () => undefined,
    trimRuns: () => undefined, secretsFor: () => ({}), takenBases: () => new Set(), setWorkers: () => undefined, gh,
  };
  const p = createProject(def, ctx);
  Object.assign(p.machines, { prepare: async () => (prepare?.(p), work), release: async () => undefined, env: () => ({}) });
  const job = () => p.snapshot().jobs.find((j) => j.issue === 7);
  return { p, job, ran, work, ctx, calls };
}

async function until(ok, ms = 10_000) {
  for (const end = Date.now() + ms; !ok() && Date.now() < end;) await new Promise((r) => setTimeout(r, 20));
  assert.ok(ok(), 'timed out waiting');
}

test('a red gate sends the change back to the developer with its output, and no QA session starts', async (t) => {
  const { p, job, ran } = qaSetup(t, 'echo "expected 2, got 3 (password hunter2)"; exit 1');
  p.pickWork('bruno')();
  await until(() => job().column === 'fixing' && !job().run);
  assert.match(job().fixWhy, /ran the project's gates on your pushed commit and one failed[\s\S]*api · unit: .* exited 1[\s\S]*expected 2, got 3 \(password \[redacted\]\)/);
  assert.equal(job().round, 1, 'a red gate counts as a failed round');
  assert.equal(job().gates.ok, false);
  assert.deepEqual(job().gates.heads, { 'o/api#9': 'abc' });
  assert.equal(fs.existsSync(ran), false, 'claude never started');
});

test('the next QA start runs the tests that failed in the last round first', async (t) => {
  const last = { ok: false, at: 1, heads: { 'o/api#9': 'old' }, results: [{ repo: 'api', name: 'unit', ok: false, tests: ['a'] }] };
  const { p, job, work } = qaSetup(t, suite({ rerun: 'echo "only $FACTORY_FAILED_TESTS" >> log; exit 1' }), { job: { gates: last, round: 1 } });
  p.pickWork('bruno')();
  await until(() => job().column === 'fixing' && !job().run);
  assert.equal(fs.readFileSync(path.join(work, 'api', 'log'), 'utf8'), 'only a\nonly a\n', 'the full gate never ran');
  assert.deepEqual([job().round, job().gates.results[0].only], [2, 1]);
});

test('a build that starts over doesn’t carry the failed tests of the one before', async (t) => {
  const last = { ok: false, at: 1, heads: { 'o/api#9': 'old' }, results: [{ repo: 'api', name: 'unit', ok: false, tests: ['a'] }] };
  const { p, job } = qaSetup(t, suite(), { job: { column: 'ready', prs: [], gates: last } });
  p.pickWork('ana')();
  assert.deepEqual([job().column, job().gates], ['building', null]);
  await until(() => !job().run);
});

test('a failed test whose name holds a secret isn’t kept: that gate runs in full next time', async (t) => {
  const { p, job } = qaSetup(t, suite({ run: 'exit 1', failed: 'echo a; echo hunter2', rerun: 'exit 1 # $FACTORY_FAILED_TESTS' }));
  p.pickWork('bruno')();
  await until(() => job().column === 'fixing' && !job().run);
  assert.equal(job().gates.results[0].tests, undefined);
  assert.doesNotMatch(JSON.stringify(job()), /hunter2/);
});

test('a red gate after an earlier pass leaves nothing to approve: that pass was for other commits', async (t) => {
  const { p, job } = qaSetup(t, 'exit 1', { job: { qa: { verdict: 'pass', round: 1, agent: 'ana', summary: 'fine', report: {} }, qaHeads: { 'o/api#9': 'old' } } });
  p.pickWork('bruno')();
  await until(() => job().column === 'fixing' && !job().run);
  assert.equal(job().qa, null);
  const [real] = p.routeContext('/api/jobs/:n/approve', ['7']);
  real.column = 'needs-you';
  await assert.rejects(p.routes['POST /api/jobs/:n/approve']({}, real), /only a job that passed QA can be approved/);
});

test('an install step that fails tested nothing: it is yours, and costs the developer no round', async (t) => {
  const { p, job, ran, work } = qaSetup(t, 'echo run >> gate-runs', { install: [{ run: 'echo 401 from the registry; exit 1' }] });
  p.pickWork('bruno')();
  await until(() => job().column === 'needs-you' && !job().run);
  assert.match(job().why, /^the gates couldn't run: the install step "echo 401 from the registry; exit 1" failed \(exit 1\)/);
  assert.equal(job().round, 0);
  assert.match(job().gates.tail, /401 from the registry/);
  assert.equal(fs.existsSync(path.join(work, 'api', 'gate-runs')), false, 'no gate ran');
  assert.equal(fs.existsSync(ran), false, 'claude never started');
});

test('stopped while its machine was prepared: no gate runs and the job stays where you put it', async (t) => {
  const stopIt = (p) => {
    const [real] = p.routeContext('/api/jobs/:n/stop', ['7']);
    p.routes['POST /api/jobs/:n/stop']({}, real);
  };
  const { p, job, ran, work } = qaSetup(t, 'echo run >> gate-runs; exit 1', { prepare: stopIt });
  p.pickWork('bruno')();
  await until(() => !job().run);
  assert.deepEqual([job().column, job().why, job().round], ['needs-you', 'stopped by you', 0]);
  assert.equal(fs.existsSync(path.join(work, 'api', 'gate-runs')), false, 'the gate never ran');
  assert.equal(fs.existsSync(ran), false, 'claude never started');
});

test('green gates go into QA’s task, and a retry on the same commits doesn’t run them again', async (t) => {
  const { p, job, ran, work, ctx } = qaSetup(t, 'echo run >> gate-runs; echo all good');
  p.pickWork('bruno')();
  await until(() => fs.existsSync(ran) && !job().run);
  const prompt = fs.readFileSync(ran, 'utf8');
  assert.match(prompt, /The factory ran the gates on the commits you test, and they passed:\n- api · unit \(`echo run >> gate-runs; echo all good`\): passed in \d+s/);
  const [runDir] = fs.readdirSync(ctx.dirs.runs);
  assert.match(fs.readFileSync(path.join(ctx.dirs.runs, runDir, 'system.md'), 'utf8'), /3\. The factory ran the project's gates \(api · unit: .*\) on the commits you test/);
  assert.equal(job().gates.ok, true);
  // the session left no report: QA starts again on the same commits
  assert.equal(job().column, 'qa');
  fs.rmSync(ran);
  p.pickWork('bruno')();
  await until(() => fs.existsSync(ran) && !job().run);
  assert.match(fs.readFileSync(ran, 'utf8'), /on an earlier QA start: the commits haven't changed since/);
  assert.equal(fs.readFileSync(path.join(work, 'api', 'gate-runs'), 'utf8'), 'run\n', 'the gate ran once');
});

/** ana's fix session starts, and ends with this message: its Stop hook, as Claude Code calls it. */
async function fixEnds(p, ctx, ran, message) {
  p.pickWork('ana')();
  await until(() => fs.existsSync(ran));
  const dir = fs.readdirSync(ctx.dirs.runs).find((d) => fs.existsSync(path.join(ctx.dirs.runs, d, 'settings.json')));
  const token = /hooks\/([\w-]+)/.exec(fs.readFileSync(path.join(ctx.dirs.runs, dir, 'settings.json'), 'utf8'))[1];
  handleHook(token, { hook_event_name: 'Stop', last_assistant_message: message });
}

test('a red gate the developer finds nothing to fix in runs once more, costs no round, and then is yours', async (t) => {
  const { p, job, work, ran, ctx } = qaSetup(t, 'echo run >> gate-runs; exit 1', { waits: true });
  const go = async (agent, column) => {
    p.pickWork(agent)();
    await until(() => job().column === column && !job().run);
  };
  await go('bruno', 'fixing');
  assert.equal(job().round, 1);
  await fixEnds(p, ctx, ran, 'It passes here.\n```json\n{"summary":"nothing to fix","done":true}\n```');
  await until(() => job().column === 'qa' && !job().run);
  assert.match(job().why, /ana found nothing to fix: the gates run again/);
  assert.equal(job().round, 0, 'the round is given back');
  // the default branch merged in meanwhile moves the heads: still once
  p.routeContext('/api/jobs/:n/approve', ['7'])[0].gates.heads = { 'o/api#9': 'older' };
  await go('bruno', 'needs-you');
  assert.match(job().why, /^the gates failed again \(api · unit\), and ana found nothing to fix/);
  assert.equal(job().round, 0);
  assert.equal(fs.readFileSync(path.join(work, 'api', 'gate-runs'), 'utf8'), 'run\n'.repeat(4), 'twice per start (a red gate is retried)');
  // your own Try again starts over: red, it goes to the developer as any other
  p.routeContext('/api/jobs/:n/approve', ['7'])[0].column = 'qa';
  await go('bruno', 'fixing');
  assert.equal(job().round, 1);
});

test('a fix that is there but not pushed, or a session with no report, is not "nothing to fix"', async (t) => {
  for (const [message, ahead] of [['```json\n{"summary":"fixed","done":true}\n```', [{ repo: 'o/api', commits: 1 }]], ['I ran out of ideas.', []]]) {
    const { p, job, ran, ctx } = qaSetup(t, 'exit 1', { waits: true });
    p.machines.aheadOfMain = async (agent, branch, baseOf) => (assert.equal(baseOf(), `origin/${branch}`), ahead);
    p.pickWork('bruno')();
    await until(() => job().column === 'fixing' && !job().run);
    await fixEnds(p, ctx, ran, message);
    await until(() => job().column === 'needs-you' && !job().run);
    assert.match(job().why, /pushed nothing/);
    assert.equal(job().round, 1);
  }
});

test('while the gates run, the dashboard can tell since when', async (t) => {
  const { p, job, ctx } = qaSetup(t, 'sleep 1');
  p.pickWork('bruno')();
  const now = () => [...ctx.runs.values()][0]?.now;
  await until(() => now()?.text === 'Running the gates');
  assert.ok(Math.abs(Date.now() - now().at) < 5000, `at: ${now().at}`);
  await until(() => !job().run);
});

test('db.port changed: the machines\' old servers stop, but not under a session that uses them', async (t) => {
  const { p, job, ctx } = qaSetup(t, 'sleep 1');
  let stops = 0;
  p.machines.stopServers = async () => void (stops += 1);
  const save = (port) => p.saveRuntime({ runtime: { ...p.def.runtime, db: { kind: 'postgres-docker', container: 'pg', user: 'u', source: 'shop', dev: 'shop_{{agent}}', ...(port && { port }) } } });
  save(5432);
  save(5432);
  assert.equal(stops, 0, 'turned on, or saved again as it was: nothing to stop');
  save(null);
  p.pickWork('bruno')();
  assert.throws(() => save(5432), /while no session/, 'first set under a session: it would be told of a server nobody made');
  await until(() => !job().run);
  save(5432);
  stops = 0;
  Object.assign(p.routeContext('/api/jobs/:n/approve', ['7'])[0], { column: 'qa', qaRetries: 0, gates: null });
  p.pickWork('bruno')();
  assert.throws(() => save(5433), /while no session or preview runs/);
  assert.equal(p.def.runtime.db.port, 5432, 'not saved');
  await until(() => !job().run);
  save(5433);
  save(null);
  assert.equal(stops, 2);
  assert.equal(p.def.runtime.db.port, undefined);
  assert.ok(ctx.runs.size);
});

// ---------- gates left for later ----------

const UNIT = { repo: 'api', name: 'unit', run: 'echo unit >> log' };
const INTEGRATION = { repo: 'api', name: 'integration', run: 'echo integration >> log; [ ! -e red ]' };
const PASSED = { verdict: 'pass', round: 1, agent: 'bruno', summary: 'fine', report: {} };
const HEADS = { 'o/api#9': 'abc' };
/** A job whose QA passed on abc with integration left for later. */
const passedWithout = (over = {}) => ({
  column: 'needs-you', later: ['integration'], qa: PASSED, qaHeads: HEADS,
  gates: { heads: HEADS, at: 1, ok: true, results: [{ repo: 'api', name: 'unit', ok: true, ms: 1 }], skipped: [{ repo: 'api', name: 'integration' }] }, ...over,
});
const ranIn = (work) => (fs.existsSync(path.join(work, 'api', 'log')) ? fs.readFileSync(path.join(work, 'api', 'log'), 'utf8').trim().split('\n') : []);
const act = (p, action, body = {}) => p.routes[`POST /api/jobs/:n/${action}`](body, p.routeContext('/api/jobs/:n', ['7'])[0]);

test('which gates run: those left for later are skipped, and one that has no result on these commits still runs', () => {
  const gates = [UNIT, INTEGRATION];
  const names = ({ kept, todo, skipped }) => [kept, todo, skipped].map((l) => l.map((g) => g.name));
  assert.deepEqual(names(gatePlan(gates, null, HEADS, ['integration'])), [[], ['unit'], ['integration']]);
  const last = { ok: true, heads: HEADS, results: [{ repo: 'api', name: 'unit', ok: true }] };
  assert.deepEqual(names(gatePlan(gates, last, HEADS, ['integration'])), [['unit'], [], ['integration']]);
  assert.deepEqual(names(gatePlan(gates, last, HEADS)), [['unit'], ['integration'], []], 'ticked again: only that one');
  assert.deepEqual(names(gatePlan(gates, last, { 'o/api#9': 'new' })), [[], ['unit', 'integration'], []], 'new commits: everything');
  assert.throws(() => laterNames(['integration', 'rm -rf'], { gates }), /names of the project's gates/);
  assert.throws(() => laterNames('unit', { gates }), /names of the project's gates/);
});

test('late and full in a run setup: true or false, and a pattern that can be used', () => {
  const gate = (more) => validateRuntime({ gates: [{ repo: 'api', name: 'unit', run: 'npm test', ...more }] }, { repos: [{ name: 'api', github: 'o/api' }] }).join('\n');
  assert.equal(gate({ late: true, full: 'npm test$' }), '');
  assert.match(gate({ late: 'yes' }), /late must be true or false/);
  for (const full of ['([', '', '.*', 'a\nb', 3]) assert.match(gate({ full }), /full must be a regular expression/, String(full));
});

test('QA starts without the gates left for later, and is told so; the developer too', async (t) => {
  const { p, job, work, ran } = qaSetup(t, [UNIT, INTEGRATION], { job: { later: ['integration'] } });
  p.pickWork('bruno')();
  await until(() => fs.existsSync(ran) && !job().run);
  assert.deepEqual(ranIn(work), ['unit']);
  assert.deepEqual(job().gates.skipped, [{ repo: 'api', name: 'integration' }]);
  assert.match(fs.readFileSync(ran, 'utf8'), /Left for later, at the manager's choice: api · integration/);
  const steps = gateSteps([UNIT, INTEGRATION], { later: ['integration'], feature: 'factory/feature-1-x' });
  assert.match(steps.DEV_GATES, /gates \(api · unit: [^)]*\)[\s\S]*Left for later[^.]*api · integration[\s\S]*when the whole feature is tested on factory\/feature-1-x/);
  assert.match(steps.QA_GATES, /Don't run those suites or report them as missing/);
  assert.match(gatesBlock({ results: [], skipped: [UNIT] }, false), /none runs in this round[\s\S]*Left for later/);
});

test('Approve with a gate left for later merges nothing: it runs first, alone, and then the change is yours again', async (t) => {
  const { p, job, work, ran, calls, ctx } = qaSetup(t, [UNIT, INTEGRATION], { job: passedWithout() });
  await act(p, 'approve');
  assert.equal(job().column, 'qa');
  assert.ok(!calls.includes('prMerge'), 'nothing merged');
  p.pickWork('bruno')();
  await until(() => job().column === 'needs-you' && !job().run);
  assert.equal(job().why, 'QA passed: approve to merge');
  assert.deepEqual(ranIn(work), ['integration'], 'unit passed on these commits already');
  assert.equal(fs.existsSync(ran), false, 'no session');
  assert.equal(ctx.runs.get(job().runs.at(-1).id).ok, true, 'a finished run, not a failed one');
  assert.deepEqual([job().gates.skipped, job().gates.results.map((x) => x.name), job().qa.verdict], [[], ['unit', 'integration'], 'pass']);
  await act(p, 'approve');
  assert.ok(calls.includes('prMerge'));
  assert.equal(job().column, 'merged');
});

test('a gate left for later that fails goes to the developer, and stays in the rounds until it passes', async (t) => {
  const { p, job, work } = qaSetup(t, [UNIT, INTEGRATION], { job: passedWithout({ column: 'qa', lateRun: true }) });
  fs.writeFileSync(path.join(work, 'api', 'red'), '');
  p.pickWork('bruno')();
  await until(() => job().column === 'fixing' && !job().run);
  assert.match(job().fixWhy, /api · integration: .* exited 1/);
  assert.deepEqual([job().qa, job().round, job().lateRun], [null, 1, undefined]);
  // the next round: both run, before a QA session
  p.routeContext('/api/jobs/:n', ['7'])[0].column = 'qa';
  fs.rmSync(path.join(work, 'api', 'log'));
  p.pickWork('bruno')();
  await until(() => job().column === 'fixing' && !job().run);
  assert.deepEqual(ranIn(work), ['unit', 'integration', 'integration']);
});

test('commits pushed after QA passed: the change is tested from the start, not only the gates left over', async (t) => {
  const { p, job, work, ran } = qaSetup(t, [UNIT, INTEGRATION], { job: passedWithout({ column: 'qa', lateRun: true, qaHeads: { 'o/api#9': 'old' }, gates: { ...passedWithout().gates, heads: { 'o/api#9': 'old' } } }) });
  p.pickWork('bruno')();
  await until(() => fs.existsSync(ran) && !job().run);
  assert.deepEqual([ranIn(work), job().lateRun], [['unit'], undefined]);
});

test('their install fails: the pass stands, and Try again runs only them', async (t) => {
  const { p, job, work } = qaSetup(t, [UNIT, INTEGRATION], { install: [{ run: '[ -e ok ]' }], job: passedWithout({ column: 'qa', lateRun: true }) });
  p.pickWork('bruno')();
  await until(() => job().column === 'needs-you' && !job().run);
  assert.match(job().why, /the tests left for the end couldn't run: the install step/);
  assert.equal(job().gates.skipped.length, 1);
  fs.writeFileSync(path.join(work, 'ok'), '');
  await act(p, 'retry');
  p.pickWork('bruno')();
  await until(() => job().why === 'QA passed: approve to merge' && !job().run);
  assert.deepEqual(ranIn(work), ['integration']);
});

test('a gate left for later and then taken out of the run setup holds nothing back', async (t) => {
  const { p, job, calls } = qaSetup(t, [UNIT, INTEGRATION], { job: passedWithout() });
  p.def.runtime = {};
  await act(p, 'approve');
  p.pickWork('bruno')();
  await until(() => job().column === 'needs-you' && !job().run);
  await act(p, 'approve');
  assert.deepEqual([job().column, calls.filter((c) => c === 'prMerge').length], ['merged', 1]);
});

test('sent back and nothing pushed: Try again still runs only the gates left for later', async (t) => {
  const { p, job, work, ran } = qaSetup(t, [UNIT, INTEGRATION], { job: passedWithout() });
  await act(p, 'retry'); // no lateRun on the job: the send-back took it off
  p.pickWork('bruno')();
  await until(() => job().why === 'QA passed: approve to merge' && !job().run);
  assert.deepEqual([ranIn(work), fs.existsSync(ran)], [['integration'], false]);
});

test('one that failed stays in the rounds also after a round that ended with no result for it', async (t) => {
  const { p, job, work } = qaSetup(t, [UNIT, INTEGRATION], { install: [{ run: '[ -e ok ]' }], job: { later: ['integration'], gates: { heads: { 'o/api#9': 'old' }, at: 1, ok: false, results: [], skipped: [], failing: [{ repo: 'api', name: 'integration' }] } } });
  p.pickWork('bruno')();
  await until(() => job().column === 'needs-you' && !job().run);
  assert.match(job().why, /the gates couldn't run: the install step/);
  fs.writeFileSync(path.join(work, 'ok'), '');
  await act(p, 'retry');
  p.pickWork('bruno')();
  await until(() => ranIn(work).includes('unit') && !job().run);
  assert.deepEqual([ranIn(work), job().gates.failing], [['unit', 'integration'], []]);
  assert.deepEqual(stillFailing([UNIT, INTEGRATION], [{ ...UNIT, ok: true }]).map((g) => g.name), ['integration']);
});

test('the whole feature pushed to since QA passed: the default branch is merged in before it is tested again', async (t) => {
  const FEATURE = 'factory/feature-7-x';
  const whole = { branch: FEATURE, feature: { branch: FEATURE, repos: { 'o/api': { created: true } } }, phases: [{ n: 1, title: 'A', dependsOn: [], issue: 8, merged: true }, { n: 2, title: 'B', dependsOn: [1], issue: 9, merged: true }] };
  // the fake branch tip is undefined, so the commits QA passed are no longer there
  const moved = qaSetup(t, [UNIT, { ...INTEGRATION, late: true }], { job: passedWithout({ ...whole, column: 'qa', lateRun: true }) });
  moved.p.pickWork('bruno')();
  await until(() => fs.existsSync(moved.ran) && !moved.job().run);
  assert.ok(moved.calls.includes('mergeInto'), 'synced first');
  // the same commits: only the gates left, and the branch stays as QA tested it
  const heads = {};
  const same = qaSetup(t, [UNIT, { ...INTEGRATION, late: true }], { job: passedWithout({ ...whole, column: 'qa', lateRun: true, qaHeads: heads, gates: { ...passedWithout().gates, heads } }) });
  same.p.pickWork('bruno')();
  await until(() => same.job().column === 'needs-you' && !same.job().run);
  assert.deepEqual([same.calls.includes('mergeInto'), ranIn(same.work), same.job().why], [false, ['integration'], 'QA passed: approve to merge']);
});

test('auto-merge waits for the gates left for later too', async (t) => {
  const { p, job, calls } = qaSetup(t, [UNIT, INTEGRATION], { config: { autoMerge: true }, job: passedWithout({ column: 'qa', lateRun: true }) });
  p.pickWork('bruno')();
  await until(() => job().column === 'merged' && !job().run);
  assert.equal(calls.filter((c) => c === 'prMerge').length, 1);
});

test('a phase lands on its feature branch without them; the whole feature runs everything but the late ones', async (t) => {
  const FEATURE = 'factory/feature-5-x';
  const parent = { id: '5', repo: 'o/api', issue: 5, title: 'X', body: '', column: 'phases', repos: [], prs: [], runs: [], round: 0, createdAt: 1, updatedAt: 1, ghLabels: ['factory'], later: ['integration'], feature: { branch: FEATURE, repos: {} }, phases: [{ n: 1, title: 'A', dependsOn: [], issue: 7 }, { n: 2, title: 'B', dependsOn: [1], issue: 8 }] };
  const { p, job, calls } = qaSetup(t, [UNIT, INTEGRATION, { repo: 'api', name: 'e2e', run: 'true', late: true }], { job: passedWithout({ part: { of: 5, n: 1, total: 2, title: 'A' } }), others: { 5: parent } });
  const whole = p.snapshot().jobs.find((j) => j.issue === 5);
  assert.deepEqual(whole.later, ['e2e'], 'its own choice was for its phases');
  p.routeContext('/api/jobs/:n', ['7'])[0].prs[0].url = 'https://github.com/o/api/pull/9';
  await act(p, 'approve');
  assert.notEqual(job().column, 'qa', 'not queued for the gates left over');
  assert.match(job().why, /targets main, not the feature branch/, 'it went on to land (the fake PR aims at main)');
  assert.ok(!calls.includes('prMerge'));
});

test('choosing the tests of an issue: names of its gates only, and not once it is finished', (t) => {
  const { p, job } = qaSetup(t, [UNIT, INTEGRATION, { repo: 'api', name: 'e2e', run: 'true', late: true }]);
  assert.deepEqual(job().later, ['e2e'], 'late ones wait unless ticked');
  act(p, 'tests', { later: ['integration'] });
  assert.deepEqual(job().later, ['integration']);
  act(p, 'tests', { later: [] });
  assert.deepEqual(job().later, []);
  assert.throws(() => act(p, 'tests', { later: ['nope'] }), /names of the project's gates/);
  assert.throws(() => act(p, 'tests', {}), /names of the project's gates/);
  p.routeContext('/api/jobs/:n', ['7'])[0].column = 'merged';
  assert.throws(() => act(p, 'tests', { later: [] }), /it is finished/);
  assert.deepEqual(p.snapshot().tests.map((x) => [x.name, x.repos, x.ms]), [['unit', ['api'], null], ['integration', ['api'], null], ['e2e', ['api'], null]]);
});

test('a gate’s whole output is kept on disk without secrets, and the developer gets its end and where the rest is', async (t) => {
  const { p, job } = qaSetup(t, { repo: 'api', name: '../../unit', run: 'for i in $(seq 1 200); do echo "line $i"; done; printf "pass hunter2"; exit 1' });
  p.pickWork('bruno')();
  await until(() => job().column === 'fixing' && !job().run);
  const { log } = job().gates.results[0];
  assert.match(path.relative(path.join(p.dir ?? '/', '/'), log), /runs\/[^/]+\/gates\/1-api-unit\.log$/);
  await until(() => /redacted/.test(fs.readFileSync(log, 'utf8')));
  const text = fs.readFileSync(log, 'utf8');
  assert.match(text, /line 1\n[\s\S]*line 200\npass \[redacted\]/);
  assert.doesNotMatch(text, /hunter2/);
  assert.equal(text.match(/── gate /g).length, 2, 'both runs of it');
  assert.ok(job().fixWhy.includes(log));
  assert.ok(!job().fixWhy.includes('line 165\n') && job().fixWhy.includes('line 175\n'));
});

test('an earlier pass doesn’t stand for commits pushed since: QA of them stopped, there is nothing to approve', async (t) => {
  const old = { 'o/api#9': 'old' };
  const { p, job, ran } = qaSetup(t, [UNIT, INTEGRATION], { waits: true, job: passedWithout({ column: 'qa', lateRun: true, qaHeads: old, gates: { ...passedWithout().gates, heads: old } }) });
  p.pickWork('bruno')();
  await until(() => fs.existsSync(ran));
  await act(p, 'stop');
  await until(() => !job().run);
  assert.deepEqual([job().column, job().qa], ['needs-you', null]);
  await assert.rejects(act(p, 'approve'), /only a job that passed QA can be approved/);
});

test('a changed repo with no gate: its suites are still the developer’s, and the developer is told so', () => {
  const steps = (repos) => gateSteps([UNIT], { repos }).DEV_GATES;
  assert.match(steps(['api', 'web', 'docs']), /The factory runs nothing in web, docs: when you change one of those, run its suites yourself/);
  assert.doesNotMatch(steps(['api']), /The factory runs nothing in/);
});

test('a gate that never stops printing: its log stops growing, and says so', async (t) => {
  const { p, job } = qaSetup(t, { repo: 'api', name: 'unit', run: 'yes "$(printf "x%.0s" $(seq 1 200))" | head -c 30000000; exit 1' });
  p.pickWork('bruno')();
  await until(() => job().column === 'fixing' && !job().run, 60_000);
  const { log } = job().gates.results[0];
  await until(() => /output cut here/.test(fs.readFileSync(log, 'utf8').slice(-200)));
  assert.ok(fs.statSync(log).size < 21_000_000, String(fs.statSync(log).size));
});
