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
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

/**
 * Runs `command` with bash in its own process group. Resolves { code, tail, ms, timedOut, stopped }: tail is the last
 * lines of its output (stdout and stderr together). `signal` stops it at once (the whole group).
 */
export function runCommand(command, { cwd, env, timeoutMs = GATE_MINUTES * 60_000, onOutput = () => {}, signal } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let tail = [];
    let partial = '';
    let timedOut = false;
    const p = spawn('bash', ['-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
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
    const onAbort = () => kill();
    signal?.addEventListener('abort', onAbort, { once: true });
    const take = (d) => {
      const text = String(d);
      onOutput(text);
      const lines = (partial + text.replace(ANSI, '').replace(/\r/g, '')).split('\n');
      partial = lines.pop();
      tail = [...tail, ...lines].slice(-TAIL_LINES);
    };
    p.stdout.on('data', take);
    p.stderr.on('data', take);
    let settled = false;
    const done = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (partial) tail = [...tail, partial].slice(-TAIL_LINES);
      resolve({ code, tail: tail.join('\n'), ms: Date.now() - started, timedOut, stopped: !!signal?.aborted });
    };
    p.on('error', (err) => {
      tail.push(cwd && !fs.existsSync(cwd) ? `the folder ${cwd} doesn't exist` : err.message); // spawn says only "bash ENOENT"

      done(-1);
    });
    p.on('close', (code) => done(code ?? -1));
  });
}

/** The gates that apply to a change: those of the repos it touched (their names). */
export const gatesFor = (rt, repos) => (rt?.gates ?? []).filter((g) => repos.has(g.repo));

/** Same commits as the gates last ran on, and they all passed: nothing to run again. */
export const gatesCurrent = (last, heads) => !!last?.ok && JSON.stringify(last.heads) === JSON.stringify(heads);

/**
 * Runs the install steps, then each gate, in a machine's work folder. rel: repo name → its folder inside `work`.
 * out(text): the raw output, for the session's terminal; note(line): the factory's own lines. Returns
 * { ok, stopped, results: [{ repo, name, run, ok, flaky, exit, ms, timedOut, tail }], error }: error is set when an
 * install step failed (nothing was tested). A gate that fails is run once more; passing then, it counts as flaky.
 */
export async function runGates({ rt, gates, work, rel, env, out = () => {}, note = () => {}, signal }) {
  for (const step of rt.install ?? []) {
    note(`── install: ${step.cwd ? `${step.cwd}: ` : ''}${step.run}`);
    const r = await runCommand(step.run, { cwd: path.join(work, step.cwd ?? ''), env, onOutput: out, signal });
    if (r.stopped) return { ok: false, stopped: true, results: [] };
    if (r.code !== 0) return { ok: false, results: [], error: `the install step "${step.run}" failed (exit ${r.code})`, tail: r.tail };
  }
  const results = [];
  for (const g of gates) {
    const cwd = path.join(work, rel[g.repo] ?? g.repo, g.cwd ?? '');
    const timeoutMs = (g.minutes ?? GATE_MINUTES) * 60_000;
    let flaky = false;
    let r;
    for (let attempt = 1; attempt <= 2; attempt++) {
      note(`── gate ${g.repo} · ${g.name}${attempt > 1 ? ' (again: it failed once)' : ''}: ${g.run}`);
      r = await runCommand(g.run, { cwd, env, timeoutMs, onOutput: out, signal });
      if (r.stopped) return { ok: false, stopped: true, results };
      if (r.code === 0) {
        flaky = attempt > 1;
        break;
      }
      if (r.timedOut) break; // a second run would take as long again
    }
    const ok = r.code === 0;
    note(`${ok ? '✓' : '✗'} ${g.repo} · ${g.name} ${ok ? (flaky ? 'passed the second time (flaky)' : 'passed') : r.timedOut ? `timed out after ${g.minutes ?? GATE_MINUTES} min` : `failed (exit ${r.code})`} in ${Math.round(r.ms / 1000)}s`);
    results.push({ repo: g.repo, name: g.name, run: g.run, ok, flaky, exit: r.code, ms: r.ms, timedOut: r.timedOut, tail: ok ? '' : r.tail });
  }
  return { ok: results.every((x) => x.ok), results };
}

const secs = (ms) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s` : `${Math.round(ms / 1000)}s`);

/** One line per gate, for the prompt and the dashboard: "api · unit ✓ (4m12s)". */
export const gateLines = (results) => results.map((x) => `- ${x.repo} · ${x.name} (\`${x.run}\`): ${x.ok ? (x.flaky ? 'passed on a second run (flaky: look at why)' : 'passed') : x.timedOut ? 'timed out' : `failed (exit ${x.exit})`}, ${secs(x.ms)}`).join('\n');

/** What the developer is sent back with when a gate (or the install before them) failed. */
export function gateFailure(run) {
  if (run.error) return `The factory could not test your change: ${run.error}. Its output ends:\n\n${fenced(run.tail ?? '')}\n\nFix it, run the gates again and push.`;
  const failed = run.results.filter((x) => !x.ok);
  return `The factory ran the project's gates on your pushed commit and ${failed.length === 1 ? 'one failed' : `${failed.length} failed`}:\n\n${failed
    .map((x) => `${x.repo} · ${x.name}: \`${x.run}\` ${x.timedOut ? 'timed out' : `exited ${x.exit}`}. The output ends:\n\n${fenced(x.tail)}`)
    .join('\n\n')}\n\nFix it, run that gate yourself until it passes, and push.`;
}
