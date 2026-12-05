// Preview: run an issue's change on this laptop so you can click through it yourself before approving.
//
// The preview has a machine of its own, ~/.collie-factory/machines/preview/, laid out like an agent's (clones,
// worktrees, its own database collie_preview, copied afresh from yours on every start) on its own ports, so it never
// touches your checkout or a working agent. One issue at a time: starting another stops the first. Start checks out
// the issue's PR branches (main for repos without a PR), installs the frontends' dependencies, runs
// `scripts/dev.sh start api ui admin`, and opens the storefront and admin in your browser once all three answer. The
// services keep running until you stop the preview, the issue merges or closes, or the factory stops.
//
// Starts and stops run one after another through a queue: the database copy and the checkout can't be interrupted, so
// a click that arrives meanwhile cancels what it can at once (the running command, the wait for the services) and
// waits for the rest before touching the machine.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { oneLine, run } from './util.mjs';

const NAME = 'preview';
const SERVICES = [
  { key: 'api', ready: '/q/health/ready' },
  { key: 'ui', ready: '/hr' },
  { key: 'admin', ready: '/' },
];
const FRONTENDS = ['collie-ui', 'collie-admin'];

export function createPreview({ config, machines, openLog, onChange, activity }) {
  const index = config.preview?.index ?? 9;
  if (index <= config.agents.length) throw new Error(`config.preview.index (${index}) must be above the agents' machines (1–${config.agents.length}), or their ports collide`);
  const openBrowser = config.preview?.openBrowser ?? true;
  const waitMs = (config.preview?.waitMinutes ?? 10) * 60_000;
  const ports = machines.ports(index);
  const url = (key) => `http://localhost:${ports[key]}`;
  const work = machines.workDir(NAME);

  // status: off | preparing | installing | starting | running | failed | stopping
  let cur = { issue: null, status: 'off', step: '', error: '', startedAt: 0, runId: null, up: {} };
  let gen = 0; // bumps on every start/stop: a start that is no longer the latest gives up at its next step
  let child = null; // the setup command running right now (pnpm, dev.sh), killed at once by a newer click
  let session = null; // { log, end(ok) }: the current preview's output, open until it fails or stops
  let queue = Promise.resolve();

  const set = (patch) => {
    Object.assign(cur, patch);
    onChange();
  };
  const enqueue = (fn) => (queue = queue.then(fn, fn).catch(() => undefined));

  function endSession(ok) {
    session?.end(ok);
    session = null;
  }

  function kill(p) {
    try {
      process.kill(-p.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }

  /** Cancels what can be cancelled right away; the queue does the rest. */
  function interrupt() {
    if (child) kill(child);
  }

  /** Runs a setup command with its output in `log`; killable by interrupt(). Resolves with the exit code. */
  function stream(log, cmd, args, opts) {
    return new Promise((resolve) => {
      const p = spawn(cmd, args, { ...opts, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      child = p;
      const timer = setTimeout(() => kill(p), opts.timeoutMs ?? 900_000);
      const out = (k) => (d) => log.push(k, String(d).replace(/\x1b\[[0-9;]*m/g, '').replace(/\n$/, ''));
      p.stdout.on('data', out('text'));
      p.stderr.on('data', out('result'));
      const done = (code) => {
        clearTimeout(timer);
        if (child === p) child = null;
        resolve(code);
      };
      p.on('error', (err) => {
        log.push('error', `✗ ${err.message}`);
        done(-1);
      });
      p.on('close', (code) => done(code ?? -1));
    });
  }

  /** Which services answer on their port (any HTTP response counts, as in dev.sh). */
  async function probe() {
    const up = {};
    await Promise.all(SERVICES.map(async (s) => {
      try {
        await fetch(url(s.key) + s.ready, { signal: AbortSignal.timeout(3000) });
        up[s.key] = true;
      } catch {
        up[s.key] = false;
      }
    }));
    return up;
  }

  /** dev.sh keeps a pid file per service it started; a service without a live one isn't coming up. */
  function launched(key) {
    try {
      process.kill(Number(fs.readFileSync(path.join(work, '.dev', `${key}.pid`), 'utf8')), 0);
      return true;
    } catch {
      return false;
    }
  }

  /** Stops every service of the preview machine and ends the current session. */
  async function halt(wasRunning) {
    if (fs.existsSync(work)) await machines.release(NAME, index).catch(() => undefined);
    endSession(wasRunning);
  }

  /** Starts the preview of `job`, after stopping whatever ran before. Returns at once; progress is in the snapshot. */
  function start(job) {
    if (!job.branch || !job.prs?.length) throw new Error(`#${job.issue} has no pull request to preview yet`);
    if (['merged', 'closed'].includes(job.column)) throw new Error(`#${job.issue} is ${job.column}: preview main from your own checkout`);
    const mine = ++gen;
    interrupt();
    const wasRunning = cur.status === 'running';
    if (cur.status !== 'off') set({ status: 'stopping', step: cur.issue === job.issue ? 'stopping, to start again' : `stopping #${cur.issue}'s preview first`, up: {} });
    enqueue(async () => {
      if (mine !== gen) return;
      await halt(wasRunning);
      if (mine !== gen) return;
      const s = openLog(job);
      session = s;
      set({ issue: job.issue, status: 'preparing', step: '', error: '', startedAt: Date.now(), runId: s.id, up: {} });
      activity(`preview of #${job.issue} starting (${url('ui')}, ${url('admin')})`);
      try {
        await bringUp(job, mine, s.log);
      } catch (err) {
        if (mine !== gen) return;
        s.log.push('error', `✗ ${err.message}`);
        set({ status: 'failed', step: '', error: oneLine(err.message, 200) });
        activity(`preview of #${job.issue} failed: ${oneLine(err.message, 160)}`);
        // Whatever did come up keeps running, to look at; Stop clears it. The session's output ends here.
        endSession(false);
      }
    });
  }

  async function bringUp(job, mine, log) {
    const note = (t) => log.push('system', t);
    const withPr = new Set(job.prs.map((p) => config.repos.find((r) => r.github === p.repo)?.name).filter(Boolean));
    const plan = Object.fromEntries(config.repos.map((r) => [r.name, { detach: withPr.has(r.name) ? `origin/${job.branch}` : 'origin/main' }]));
    note(`── preview of #${job.issue}: ${[...withPr].map((r) => `${r} @ ${job.branch}`).join(', ')}; the rest @ main`);

    // Every start begins from a fresh copy of your dev database: nothing one preview created or migrated leaks into the next.
    set({ step: `copying your database ${config.db.source} → collie_${NAME}` });
    note(`── fresh database: ${config.db.source} → collie_${NAME}`);
    await machines.refreshDatabase(NAME);
    if (mine !== gen) return;
    set({ step: 'checking out the PR branches' });
    await machines.prepare(NAME, plan, note);
    if (mine !== gen) return;

    const env = { ...process.env, ...machines.env(NAME, index) };
    set({ status: 'installing', step: 'installing the frontends\' dependencies' });
    for (const dir of FRONTENDS) {
      note(`── pnpm install in ${dir}`); // CI=true: no "remove node_modules?" prompt, which has no terminal to answer
      const code = await stream(log, 'pnpm', ['install', '--frozen-lockfile'], { cwd: path.join(work, dir), env: { ...env, CI: 'true' } });
      if (mine !== gen) return;
      if (code !== 0) throw new Error(`pnpm install failed in ${dir} (exit ${code})`);
    }

    set({ status: 'starting', step: 'starting api, ui and admin' });
    note('── scripts/dev.sh start api ui admin');
    const code = await stream(log, 'bash', ['scripts/dev.sh', 'start', 'api', 'ui', 'admin'], { cwd: work, env, timeoutMs: 900_000 });
    if (mine !== gen) return;

    // dev.sh gives up waiting after 3 minutes, and a first build (Maven downloading everything) can take longer: a
    // service still starting is waited for. One that dev.sh refused (port taken, missing config) or that died fails
    // now, even when something answers on its port: that something isn't this issue's code.
    const deadline = Date.now() + waitMs;
    let up = await probe();
    for (;;) {
      const dead = SERVICES.map((s) => s.key).filter((k) => !launched(k));
      if (dead.length) throw new Error(`${dead.join(', ')} did not start${code ? ` (dev.sh exit ${code})` : ''}: see the output above and ${path.join(work, '.dev', 'logs')}`);
      const down = SERVICES.map((s) => s.key).filter((k) => !up[k]);
      if (!down.length) break;
      if (Date.now() > deadline) throw new Error(`${down.join(', ')} did not answer within ${waitMs / 60_000} minutes; see ${path.join(work, '.dev', 'logs')}`);
      set({ up, step: `waiting for ${down.join(', ')}` });
      await new Promise((ok) => setTimeout(ok, 3000));
      if (mine !== gen) return;
      up = await probe();
    }
    set({ status: 'running', step: '', up });
    note(`✓ running: storefront ${url('ui')} · admin ${url('admin')} · api ${url('api')}`);
    note(`  service logs: ${path.join(work, '.dev', 'logs')}`);
    activity(`preview of #${job.issue} is running`);
    if (openBrowser) for (const key of ['ui', 'admin']) await run('open', [url(key)]);
  }

  /** Stops the preview. Resolves once its services are down. */
  function stop(why = 'stopped by you') {
    const mine = ++gen;
    interrupt();
    if (cur.status === 'off') return enqueue(() => halt(false));
    const issue = cur.issue;
    const wasRunning = cur.status === 'running';
    session?.log.push('system', `── stopping (${why})`);
    set({ status: 'stopping', step: 'stopping the services', up: {} });
    return enqueue(async () => {
      await halt(wasRunning);
      if (mine !== gen) return; // a newer start has taken over
      set({ issue: null, status: 'off', step: '', error: '', runId: null, up: {} });
      activity(`preview of #${issue} stopped: ${why}`);
    });
  }

  return {
    start,
    stop,
    /** Clears what a factory that died left running on the preview machine. */
    cleanup: () => enqueue(() => halt(false)),
    issue: () => cur.issue,
    snapshot: () => ({ ...cur, ports, urls: { api: url('api'), ui: url('ui'), admin: url('admin') }, logs: path.join(work, '.dev', 'logs') }),
  };
}
