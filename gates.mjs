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

/** Same commits as the gates last ran on, and they all passed: nothing to run again. */
export const gatesCurrent = (last, heads) => !!last?.ok && JSON.stringify(last.heads) === JSON.stringify(heads);

/**
 * Runs the install steps, then each gate, in a machine's work folder. rel: repo name → its folder inside `work`.
 * out(text): the raw output, for the session's terminal; note(line): the factory's own lines; onSpawn(pid): each
 * command's process group, as it starts. Returns
 * { ok, stopped, results: [{ repo, name, run, ok, flaky, exit, ms, timedOut, tail, tests?, only? }], error }: error is
 * set when an install step failed (nothing was tested). A gate that fails is run once more; passing then, it counts as
 * flaky. With `failed` and `rerun` in the gate, only the tests that failed run again (tests: their names, of a red one).
 * before: the results of the round before. The tests that failed in it run first, and while one still fails nothing
 * else does (only: how many ran); once they pass, every gate runs in full.
 */
export async function runGates({ rt, gates, work, rel, env, before = [], out = () => {}, note = () => {}, onSpawn, signal }) {
  for (const step of rt.install ?? []) {
    note(`── install: ${step.cwd ? `${step.cwd}: ` : ''}${step.run}`);
    const r = await runCommand(step.run, { cwd: path.join(work, step.cwd ?? ''), env, onOutput: out, onSpawn, signal });
    if (r.stopped) return { ok: false, stopped: true, results: [] };
    if (r.code !== 0) return { ok: false, results: [], error: `the install step "${step.run}" failed (exit ${r.code})`, tail: r.tail };
  }
  // One gate, run again when it fails. tests: run only these.
  const runGate = async (g, tests) => {
    const opts = { cwd: path.join(work, rel[g.repo] ?? g.repo, g.cwd ?? ''), onOutput: out, onSpawn, signal };
    const attempt = (names, why) => {
      const run = names ? g.rerun : g.run;
      note(`── gate ${g.repo} · ${g.name}${why}: ${run}${names ? ` [${names.join(', ')}]` : ''}`);
      return runCommand(run, { ...opts, env: names ? { ...env, [FAILED_ENV]: names.join(' ') } : env, timeoutMs: (g.minutes ?? GATE_MINUTES) * 60_000 });
    };
    let r = await attempt(tests, tests ? ' (first the tests that failed in the last round)' : '');
    let names = tests;
    // a timeout isn't run again: the second run would take as long
    const retried = r.code !== 0 && !r.timedOut && !r.stopped;
    if (retried) {
      if (!names && g.failed) {
        let printed = '';
        const list = await runCommand(g.failed, { ...opts, env, timeoutMs: 60_000, onStdout: (s) => (printed = (printed + s).slice(0, MAX_LIST)) });
        if (list.stopped) return { stopped: true };
        names = list.code === 0 ? failedTests(printed) : null;
      }
      r = await attempt(names, names ? ' (again, only the tests that failed)' : ' (again: it failed once)');
    }
    if (r.stopped) return { stopped: true };
    const ok = r.code === 0;
    const x = { repo: g.repo, name: g.name, run: tests ? g.rerun : g.run, ok, flaky: retried && ok, exit: r.code, ms: r.ms, timedOut: r.timedOut, tail: ok ? '' : r.tail, ...(!ok && names && { tests: names }), ...(tests && { only: tests.length }) };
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
  const known = gates.flatMap((g) => {
    const last = g.rerun && before.find((x) => !x.ok && x.repo === g.repo && x.name === g.name);
    return last?.tests ? [[g, last.tests]] : [];
  });
  const first = await runAll(known);
  return first.ok ? runAll(gates.map((g) => [g])) : first;
}

/** The variable a gate's `rerun` command gets the tests in, separated by spaces. */
export const FAILED_ENV = 'FACTORY_FAILED_TESTS';
const MAX_LIST = 32_768; // characters of `failed`'s output: as long as this, it may have been cut short
const MAX_FAILED = 40; // more than these: something broader broke, and the whole gate runs again

/**
 * The names a gate's `failed` command printed, one per line, or null: then the whole gate runs again. Anything that
 * isn't plainly a test's name or path (a warning, a name with a space or a comma) makes it null, since leaving a failed
 * test out would let the gate pass without it. So does a list too long to keep whole. The PR's code can write this output: it only ever goes into a variable.
 */
function failedTests(printed) {
  const names = [...new Set(printed.replace(ANSI, '').split('\n').map((l) => l.trim()).filter(Boolean))];
  return printed.length < MAX_LIST && names.length && names.length <= MAX_FAILED && names.every((n) => /^[\w.@/([][\w.$@/#()[\]:+=-]{0,299}$/.test(n)) ? names : null;
}

const secs = (ms) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s` : `${Math.round(ms / 1000)}s`);

/** How a gate went, for the terminal and QA's task (dashboard.html → gatesSection says it the same way). */
export const gateStatus = (x) => `${x.only ? `only the tests that failed before (${x.only}): ` : ''}${x.ok ? (x.flaky ? 'passed on a second run (flaky)' : 'passed') : x.timedOut ? 'timed out' : `failed (exit ${x.exit})`} in ${secs(x.ms)}`;

/** One line per gate, for QA's task: "- api · unit (`npm test`): passed in 4m12s". */
export const gateLines = (results) => results.map((x) => `- ${x.repo} · ${x.name} (\`${x.run}\`): ${gateStatus(x)}`).join('\n');

/** What the developer is sent back with when a gate (or the install before them) failed. */
export function gateFailure(run) {
  if (run.error) return `The factory could not test your change: ${run.error}. Its output ends:\n\n${fenced(run.tail ?? '')}\n\nFix it, run the gates again and push.`;
  const failed = run.results.filter((x) => !x.ok);
  const until = failed.every((x) => x.tests) ? 'those tests yourself until they pass' : 'that gate yourself until it passes';
  const what = run.results.some((x) => x.only) ? 'the tests that failed in the last round, before the full gates,' : "the project's gates";
  return `The factory ran ${what} on your pushed commit and ${failed.length === 1 ? 'one failed' : `${failed.length} failed`}:\n\n${failed
    .map((x) => `${x.repo} · ${x.name}: \`${x.run}\` ${x.timedOut ? 'timed out' : `exited ${x.exit}`}.${x.tests ? ` Failed: ${x.tests.join(', ')}.` : ''} The output ends:\n\n${fenced(x.tail)}`)
    .join('\n\n')}\n\nFix it, run ${until}, and push. If it fails for a reason outside this change (it passes when you run it, or the machine is at fault), push nothing and say what you found: the factory runs the gates once more.`;
}
