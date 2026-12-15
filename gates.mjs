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
 * lines of its output (stdout and stderr together). `signal` stops it at once (the whole group). onSpawn(pid): the
 * group's id, for whoever has to stop it after a crash of the factory.
 */
export function runCommand(command, { cwd, env, timeoutMs = GATE_MINUTES * 60_000, onOutput = () => {}, onSpawn = () => {}, signal } = {}) {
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

/** The same commits: PR → head, as prHeads gives them. */
export const sameHeads = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Same commits as the gates last ran on, and they all passed: nothing to run again. */
export const gatesCurrent = (last, heads) => !!last?.ok && sameHeads(last.heads, heads);

/**
 * Runs the install steps, then each gate, in a machine's work folder. rel: repo name → its folder inside `work`.
 * out(text): the raw output, for the session's terminal; note(line): the factory's own lines; onSpawn(pid): each
 * command's process group, as it starts. Returns
 * { ok, stopped, results: [{ repo, name, run, ok, flaky, exit, ms, timedOut, tail }], error }: error is set when an
 * install step failed (nothing was tested). A gate that fails is run once more; passing then, it counts as flaky.
 * passed: results of an earlier run on the same commits, kept as they are: those gates aren't run again.
 */
export async function runGates({ rt, gates, passed = [], work, rel, env, out = () => {}, note = () => {}, onSpawn, signal }) {
  for (const step of rt.install ?? []) {
    note(`── install: ${step.cwd ? `${step.cwd}: ` : ''}${step.run}`);
    const r = await runCommand(step.run, { cwd: path.join(work, step.cwd ?? ''), env, onOutput: out, onSpawn, signal });
    if (r.stopped) return { ok: false, stopped: true, results: [] };
    if (r.code !== 0) return { ok: false, results: [], error: `the install step "${step.run}" failed (exit ${r.code})`, tail: r.tail };
  }
  const results = [];
  for (const g of gates) {
    const kept = passed.find((x) => x.repo === g.repo && x.name === g.name && x.run === g.run);
    if (kept) {
      note(`✓ ${g.repo} · ${g.name}: passed on these same commits before, not run again`);
      results.push(kept);
      continue;
    }
    const cwd = path.join(work, rel[g.repo] ?? g.repo, g.cwd ?? '');
    const attempt = (again) => {
      note(`── gate ${g.repo} · ${g.name}${again ? ' (again: it failed once)' : ''}: ${g.run}`);
      return runCommand(g.run, { cwd, env, timeoutMs: (g.minutes ?? GATE_MINUTES) * 60_000, onOutput: out, onSpawn, signal });
    };
    let r = await attempt(false);
    // a timeout isn't run again: the second run would take as long
    const retried = r.code !== 0 && !r.timedOut && !r.stopped;
    if (retried) r = await attempt(true);
    if (r.stopped) return { ok: false, stopped: true, results };
    const x = { repo: g.repo, name: g.name, run: g.run, ok: r.code === 0, flaky: retried && r.code === 0, exit: r.code, ms: r.ms, timedOut: r.timedOut, tail: r.code === 0 ? '' : r.tail };
    note(`${x.ok ? '✓' : '✗'} ${g.repo} · ${g.name}: ${gateStatus(x)}`);
    results.push(x);
  }
  return { ok: results.every((x) => x.ok), results };
}

const secs = (ms) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s` : `${Math.round(ms / 1000)}s`);

/** How a gate went, for the terminal and QA's task (dashboard.html → gatesSection says it the same way). */
export const gateStatus = (x) => `${x.ok ? (x.flaky ? 'passed on a second run (flaky)' : 'passed') : x.timedOut ? 'timed out' : `failed (exit ${x.exit})`} in ${secs(x.ms)}`;

/** One line per gate, for QA's task: "- api · unit (`npm test`): passed in 4m12s". */
export const gateLines = (results) => results.map((x) => `- ${x.repo} · ${x.name} (\`${x.run}\`): ${gateStatus(x)}`).join('\n');

/** What the developer is sent back with when a gate (or the install before them) failed. */
export function gateFailure(run) {
  if (run.error) return `The factory could not test your change: ${run.error}. Its output ends:\n\n${fenced(run.tail ?? '')}\n\nFix it, run the gates again and push.`;
  const failed = run.results.filter((x) => !x.ok);
  return `The factory ran the project's gates on your pushed commit and ${failed.length === 1 ? 'one failed' : `${failed.length} failed`}:\n\n${failed
    .map((x) => `${x.repo} · ${x.name}: \`${x.run}\` ${x.timedOut ? 'timed out' : `exited ${x.exit}`}. The output ends:\n\n${fenced(x.tail)}`)
    .join('\n\n')}\n\nFix it, run that gate yourself until it passes, and push. If it fails for a reason outside this change (it passes when you run it, or the machine is at fault), push nothing and say what you found: the factory runs the gates once more.`;
}
