// Gates: the tests a project's run setup lists (runtime.gates), run by the factory itself, with no agent session, on
// the commit QA is about to test. QA reads their results instead of running them again, and a red gate goes back to
// the developer without a QA session at all. The commands come only from the saved run setup (a Mac-only route), never
// from GitHub; what they run is the PR's code, as the preview's install and start do.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fenced } from './util.mjs';

export const GATE_MINUTES = 30;
const TAIL_LINES = 80;
const TAIL_BYTES = 32_768;
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

/**
 * Runs `command` with bash in its own process group. Resolves { code, tail, ms, timedOut, stopped }: tail is the last
 * lines of its output (stdout and stderr together). onStdout(text): stdout alone and whole, for a command whose output
 * is data. `signal` stops it at once (the whole group). onSpawn(pid): the group's id, for whoever has to stop it after a
 * crash of the factory.
 */
export function runCommand(command, { cwd, env, timeoutMs = GATE_MINUTES * 60_000, onOutput = () => {}, onStdout = () => {}, onSpawn = () => {}, signal } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let buf = ''; // the end of the output: only its last lines are kept
    let timedOut = false;
    const p = spawn('bash', ['-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (p.pid) onSpawn(p.pid);
    const kill = () => {
      try {
        process.kill(-p.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    signal?.addEventListener('abort', kill, { once: true });
    const take = (text) => {
      onOutput(text);
      buf = (buf + text).slice(-TAIL_BYTES);
    };
    for (const s of [p.stdout, p.stderr]) {
      s.setEncoding('utf8');
      s.on('data', take);
    }
    p.stdout.on('data', onStdout);
    let settled = false;
    let drain = null;
    const done = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(drain);
      signal?.removeEventListener('abort', kill);
      const tail = buf.replace(ANSI, '').replace(/\r/g, '').replace(/\n$/, '').split('\n').slice(-TAIL_LINES).join('\n');
      resolve({ code, tail, ms: Date.now() - started, timedOut, stopped: !!signal?.aborted });
    };
    p.on('error', (err) => {
      buf += cwd && !fs.existsSync(cwd) ? `the folder ${cwd} doesn't exist` : err.message; // spawn says only "bash ENOENT"
      done(-1);
    });
    // What it left running in its group (a server a test started) would hold the output open, and 'close' would wait for
    // it until the timeout: it goes with the command, and the output gets a moment more to arrive.
    p.on('exit', (code) => {
      if (settled) return;
      kill();
      drain = setTimeout(() => {
        p.stdout.destroy();
        p.stderr.destroy();
        done(code ?? -1);
      }, 5000);
    });
    p.on('close', (code) => done(code ?? -1));
  });
}

// What a gate never gets from the factory's environment: the PR's code runs outside the guard, so no credential the
// factory itself holds (GitHub, Anthropic, cloud) may reach it. Builds keep the rest (PATH, JAVA_HOME, DOCKER_HOST…).
const SECRET_ENV = /^(ANTHROPIC_|CLAUDE|OPENAI_|GH_|GITHUB_|AWS_|GOOGLE_|GCLOUD_|CLOUDSDK_|AZURE_|NPM_TOKEN|OP_|SSH_AUTH_SOCK$|SSH_AGENT_PID$|GIT_ASKPASS$|SSH_ASKPASS$)|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|_KEY$|^KEY$/i;

/**
 * The environment gates run with: the factory's, minus anything that looks like a credential (and the SSH agent), then
 * the machine's. That keeps the factory's tokens out of their environment; they still run as you, outside the guard,
 * as the preview's install does.
 */
export function gateEnv(base, machine) {
  const env = Object.fromEntries(Object.entries(base).filter(([k]) => !SECRET_ENV.test(k)));
  return { ...env, ...machine, CI: 'true' }; // CI: no prompts, nobody to answer them
}

/** The gates that apply to a change: those of the repos it touched (their names). */
export const gatesFor = (rt, repos) => (rt?.gates ?? []).filter((g) => repos.has(g.repo));

/** The same gate, as a setup's entry or a result. */
export const sameGate = (a, b) => a.repo === b.repo && a.name === b.name;

/**
 * The gates that failed and haven't passed since, after a run with `results`; `was`: those before it. A run can end
 * with no result for one of them: its install failed, or another gate's failed tests ran first and failed again.
 */
export const stillFailing = (was, results) =>
  [...was.filter((g) => !results.some((x) => sameGate(g, x))), ...results.filter((x) => !x.ok)].map(({ repo, name }) => ({ repo, name }));

/** The names of the gates a project leaves out of the rounds unless you tick them (`late` in the run setup). */
export const lateNames = (rt) => [...new Set((rt?.gates ?? []).filter((g) => g.late).map((g) => g.name))];

/** The `later` list a request sent (the names of the gates you unticked): only names the run setup has. */
export function laterNames(later, rt) {
  const names = new Set((rt?.gates ?? []).map((g) => g.name));
  if (!Array.isArray(later) || later.some((n) => typeof n !== 'string' || !names.has(n))) throw new Error('later must be a list of the names of the project\'s gates');
  return [...new Set(later)];
}

/** Same commits as the gates last ran on, and every one that ran passed. */
export const gatesCurrent = (last, heads) => !!last?.ok && JSON.stringify(last.heads) === JSON.stringify(heads);

/**
 * What a QA start does about `gates` (the change's), given what they last did (`last`: job.gates) on which commits.
 * later: the names left for the end. todo: what runs now. kept: the results that stand, from a green run on these same
 * commits. skipped: what has no result on them yet, and has to run before the default branch gets the change.
 * Without `later`, todo is everything that hasn't passed on these commits.
 */
export function gatePlan(gates, last, heads, later = []) {
  const kept = gatesCurrent(last, heads) ? last.results.filter((x) => gates.some((g) => sameGate(g, x))) : [];
  const open = gates.filter((g) => !kept.some((x) => sameGate(g, x)));
  return { kept, todo: open.filter((g) => !later.includes(g.name)), skipped: open.filter((g) => later.includes(g.name)).map(({ repo, name }) => ({ repo, name })) };
}

/**
 * Runs the install steps, then each gate, in a machine's work folder. rel: repo name → its folder inside `work`.
 * out(text): the raw output, for the session's terminal; note(line): the factory's own lines; onSpawn(pid): each
 * command's process group, as it starts. Returns
 * { ok, stopped, results: [{ repo, name, run, ok, flaky, exit, ms, timedOut, tail, tests?, only?, again? }], error }:
 * error is set when an install step failed (nothing was tested). A gate that fails is run once more; passing then, it
 * counts as flaky. With `failed` and `rerun` in the gate, only the tests that failed run again (tests: their names, of a
 * red one; again: how many, of a flaky one).
 * before: the results of the round before. The tests that failed in it run first, and while one still fails nothing
 * else does (only: how many ran); once they pass, every gate runs in full. Every gate also runs when they fail a second
 * round running: one of them may be renamed or deleted by now, and would fail forever.
 * logFor(gate): { file, write(text) } for a gate's whole output, every run of it; `file` goes into its result as `log`.
 */
export async function runGates({ rt, gates, work, rel, env, before = [], out = () => {}, note = () => {}, logFor = () => null, onSpawn, signal }) {
  for (const step of rt.install ?? []) {
    note(`── install: ${step.cwd ? `${step.cwd}: ` : ''}${step.run}`);
    const r = await runCommand(step.run, { cwd: path.join(work, step.cwd ?? ''), env, onOutput: out, onSpawn, signal });
    if (r.stopped) return { ok: false, stopped: true, results: [] };
    if (r.code !== 0) return { ok: false, results: [], error: `the install step "${step.run}" failed (exit ${r.code})`, tail: r.tail };
  }
  // One gate, run again when it fails. tests: run only these.
  const runGate = async (g, tests) => {
    const cwd = path.join(work, rel[g.repo] ?? g.repo, g.cwd ?? '');
    const log = logFor(g);
    const opts = { cwd, onOutput: (s) => (out(s), log?.write(s)), onSpawn, signal };
    const attempt = (names, why) => {
      const run = names ? g.rerun : g.run;
      const line = `── gate ${g.repo} · ${g.name}${why}: ${run}${names ? ` [${names.join(', ')}]` : ''}`;
      note(line);
      log?.write(`${line}\n`);
      return runCommand(run, { ...opts, env: names ? { ...env, [FAILED_ENV]: names.join(' ') } : env, timeoutMs: (g.minutes ?? GATE_MINUTES) * 60_000 });
    };
    let r = await attempt(tests, tests ? ' (first the tests that failed in the last round)' : '');
    let names = tests;
    // a timeout isn't run again: the second run would take as long
    const retried = r.code !== 0 && !r.timedOut && !r.stopped;
    if (retried) {
      if (!names && g.failed) {
        let printed = '';
        // pipefail: a list cut short by a command that failed early in a pipe must not pass for a whole one
        const list = await runCommand(`set -o pipefail\n${g.failed}`, { ...opts, env, timeoutMs: 60_000, onStdout: (s) => (printed = (printed + s).slice(0, MAX_LIST)) });
        if (list.stopped) return { stopped: true };
        names = list.code === 0 ? failedTests(printed, work, cwd) : null;
      }
      r = await attempt(names, names ? ' (again, only the tests that failed)' : ' (again: it failed once)');
    }
    if (r.stopped) return { stopped: true };
    const ok = r.code === 0;
    const x = { repo: g.repo, name: g.name, run: tests ? g.rerun : g.run, ok, flaky: retried && ok, exit: r.code, ms: r.ms, timedOut: r.timedOut, tail: ok ? '' : r.tail, ...(log && { log: log.file }), ...(!ok && names && { tests: names }), ...(retried && ok && names && { again: names.length }), ...(tests && { only: tests.length }) };
    note(`${ok ? '✓' : '✗'} ${g.repo} · ${g.name}: ${gateStatus(x)}`);
    return x;
  };

  const runAll = async (list) => {
    const results = [];
    for (const [g, tests] of list) {
      const x = await runGate(g, tests);
      if (x.stopped) return { ok: false, stopped: true, results };
      results.push(x);
    }
    return { ok: results.every((x) => x.ok), results };
  };
  const of = (results, g) => results.find((x) => sameGate(x, g));
  const known = gates.flatMap((g) => {
    const last = g.rerun && of(before, g);
    return last && !last.ok && last.tests ? [[g, last.tests]] : [];
  });
  const first = await runAll(known);
  if (first.stopped) return first;
  if (!first.ok) {
    if (!first.results.some((x) => !x.ok && of(before, x).only)) return first;
    note('── they failed two rounds running: the full gates run, in case one was renamed or deleted');
  }
  const full = await runAll(gates.map((g) => [g]));
  // a test that failed once just before is flaky, though the full gate passed: QA is told
  for (const x of full.results) {
    const f = of(first.results, x);
    if (x.ok && !x.flaky && f?.flaky) Object.assign(x, { flaky: true, again: f.again });
  }
  return full;
}

/** The variable a gate's `rerun` command gets the tests in, separated by spaces. */
export const FAILED_ENV = 'FACTORY_FAILED_TESTS';
const MAX_LIST = 32_768; // characters of `failed`'s output: as long as this, it may have been cut short
const MAX_FAILED = 40; // more than these: something broader broke, and the whole gate runs again

/**
 * The names a gate's `failed` command printed, one per line, or null: then the whole gate runs again. Anything that
 * isn't plainly a test's name or path (a warning, a name with a space or a comma) makes it null, since leaving a failed
 * test out would let the gate pass without it. So does a list too long to keep whole. The PR's code can write this
 * output: it only ever goes into a variable. A path in the machine's work folder (runners report whole ones) is made
 * relative to the gate's folder: the next round may run on another machine, with a checkout of its own.
 */
function failedTests(printed, work, cwd) {
  const roots = [[work, cwd], [fs.realpathSync(work), fs.realpathSync(cwd)]];
  const local = (n) => {
    const root = roots.find(([w]) => n.startsWith(`${w}/`));
    return root ? path.relative(root[1], n) : n;
  };
  const names = [...new Set(printed.replace(ANSI, '').split('\n').map((l) => l.trim()).filter(Boolean).map(local))];
  return printed.length < MAX_LIST && names.length && names.length <= MAX_FAILED && names.every((n) => /^[\w.@/([][\w.$@/#()[\]:+=-]{0,299}$/.test(n)) ? names : null;
}

const secs = (ms) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s` : `${Math.round(ms / 1000)}s`);

/** How a gate went, for the terminal and QA's task (dashboard.html → gatesSection says it the same way). */
export const gateStatus = (x) => `${x.only ? `only the tests that failed before (${x.only}): ` : ''}${x.ok ? (x.again ? `passed once its failed tests (${x.again}) ran again on their own (flaky)` : x.flaky ? 'passed on a second run (flaky)' : 'passed') : x.timedOut ? 'timed out' : `failed (exit ${x.exit})`} in ${secs(x.ms)}`;

/** "api · integration, web · e2e": gates by name. */
export const gateNames = (gates) => gates.map((g) => `${g.repo} · ${g.name}`).join(', ');

/** One line per gate, for QA's task: "- api · unit (`npm test`): passed in 4m12s". */
export const gateLines = (results) => results.map((x) => `- ${x.repo} · ${x.name} (\`${x.run}\`): ${gateStatus(x)}`).join('\n');

/** The last lines of a failure the developer is given: the rest is in the gate's log. */
const FAILURE_LINES = 30;
const lastLines = (tail) => fenced(String(tail ?? '').split('\n').slice(-FAILURE_LINES).join('\n'));

/** What the developer is sent back with when a gate (or the install before them) failed. */
export function gateFailure(run) {
  if (run.error) return `The factory could not test your change: ${run.error}. Its output ends:\n\n${fenced(run.tail ?? '')}\n\nFix it and push: the factory runs the gates again.`;
  const failed = run.results.filter((x) => !x.ok);
  const until = failed.every((x) => x.tests) ? 'those tests yourself until they pass' : 'the tests that failed yourself until they pass (not the whole suite: the factory runs that on your push)';
  const only = run.results.some((x) => x.only);
  const what = only ? 'the tests that failed in the last round, before the full gates,' : "the project's gates";
  return `The factory ran ${what} on your pushed commit and ${failed.length === 1 ? 'one failed' : `${failed.length} failed`}:\n\n${failed
    .map((x) => `${x.repo} · ${x.name}: \`${x.run}\` ${x.timedOut ? 'timed out' : `exited ${x.exit}`}.${x.tests ? ` Failed: ${x.tests.join(', ')}.` : ''} ${x.log ? `The whole output is in ${x.log}: search it instead of running the suite again. ` : ''}The output ends:\n\n${lastLines(x.tail)}`)
    .join('\n\n')}\n\nFix it, run ${until}, and push. If it fails for a reason outside this change (it passes when you run it, or the machine is at fault), push nothing and say what you found: the factory runs the gates once more.${only ? ' The same when one of those tests fails only because you renamed or deleted it: the full gates run then.' : ''}`;
}
