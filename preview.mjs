// Preview: run an issue's change on this laptop so you can click through it yourself before approving.
//
// Each project has a preview machine, projects/<slug>/machines/preview/, laid out like an agent's (clones, worktrees,
// its own database when the project has one, copied afresh from yours on every start) on its own ports, so it never
// touches your checkouts or a working agent. One preview at a time across all projects: starting another stops the
// first. Start checks out the refs its caller names per repo (project.mjs → previewRefs: the issue's PR branches, or a
// plan's feature branch; the default branch for any other repo), runs the project's
// install steps and its start command (runtime.install, runtime.start), and opens the services marked "open" in your
// browser once every service answers on its port. The services keep running until you stop the preview, the issue
// merges or closes, or the factory stops.
//
// The start command may return once the services run in the background (a dev script), or keep running in the
// foreground (npm run dev, docker compose up): either works. Stopping runs runtime.stop, kills the start command's
// process group and anything still listening on the preview's ports.
//
// Starts and stops run one after another through a queue: the database copy and the checkout can't be interrupted, so
// a click that arrives meanwhile cancels what it can at once (the running command, the wait for the services) and
// waits for the rest before touching the machine.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { oneLine, run } from './util.mjs';

const NAME = 'preview';

export function createPreview({ config, openLog, onChange, activity }) {
  const index = config.preview?.index ?? 19;
  const firstAgent = (config.indexBase ?? 0) + 1;
  const lastAgent = (config.indexBase ?? 0) + config.agents.length;
  if (index >= firstAgent && index <= lastAgent) throw new Error(`config.preview.index (${index}) must be outside the agents' machines (${firstAgent}–${lastAgent}), or their ports collide`);
  const openBrowser = config.preview?.openBrowser ?? true;
  const waitMs = (config.preview?.waitMinutes ?? 10) * 60_000;

  // status: off | preparing | installing | starting | running | failed | stopping
  let cur = { project: null, job: null, issue: null, status: 'off', step: '', error: '', startedAt: 0, runId: null, up: {} };
  let owner = null; // the project the preview machine in use belongs to: { def, machines }
  let gen = 0; // bumps on every start/stop: a start that is no longer the latest gives up at its next step
  let child = null; // the setup command running right now (install, start), killed at once by a newer click
  let server = null; // the start command, when it stays in the foreground
  let session = null; // { log, end(ok) }: the current preview's output, open until it fails or stops
  let queue = Promise.resolve();

  const services = (p = owner) => p?.def.runtime?.services ?? [];
  const portsOf = (p = owner) => (p ? p.machines.ports(index) : {});
  const url = (key, p = owner) => `http://localhost:${portsOf(p)[key]}`;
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

  /**
   * Runs a shell command with its output in `log`. Resolves with the exit code, or, with `background`, once it has
   * exited or `background` ms have passed (then it is the foreground server, killed when the preview stops).
   */
  function stream(log, command, opts) {
    return new Promise((resolve) => {
      const p = spawn('bash', ['-c', command], { ...opts, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      child = p;
      const timer = opts.background ? null : setTimeout(() => kill(p), opts.timeoutMs ?? 900_000);
      const out = (k) => (d) => log.push(k, String(d).replace(/\x1b\[[0-9;]*m/g, '').replace(/\n$/, ''));
      p.stdout.on('data', out('text'));
      p.stderr.on('data', out('result'));
      let settled = false;
      const done = (code) => {
        clearTimeout(timer);
        if (child === p) child = null;
        if (server === p) server = null;
        if (!settled) {
          settled = true;
          resolve(code);
        } else if (code && !p.stopping) log.push('error', `✗ the start command exited (${code})`); // not when the preview stopped it
      };
      p.on('error', (err) => {
        log.push('error', `✗ ${err.message}`);
        done(-1);
      });
      p.on('close', (code) => done(code ?? -1));
      if (opts.background) {
        setTimeout(() => {
          if (settled) return;
          settled = true;
          if (child === p) child = null;
          server = p;
          resolve(null); // still running: a foreground server
        }, opts.background);
      }
    });
  }

  /** Which services answer on their port (any HTTP response counts). */
  async function probe() {
    const up = {};
    await Promise.all(services().map(async (s) => {
      try {
        await fetch(url(s.key) + (s.ready ?? '/'), { signal: AbortSignal.timeout(3000) });
        up[s.key] = true;
      } catch {
        up[s.key] = false;
      }
    }));
    return up;
  }

  /** Stops every service of the preview machine and ends the current session. */
  async function halt(wasRunning) {
    if (server) {
      server.stopping = true;
      kill(server);
    }
    server = null;
    if (owner) await owner.machines.release(NAME, index).catch(() => undefined);
    endSession(wasRunning);
  }

  /**
   * Starts the preview of `job` in `project` ({ def, machines }), after stopping whatever ran before. Returns at once.
   * `refs`: what to check out per repo name ('origin/<branch>'; the default branch for a repo it leaves out). `about`:
   * what the preview runs, in words, for its first log line.
   */
  function start(project, job, refs, about = '') {
    const rt = project.def.runtime;
    if (!rt?.start || !rt.services?.length) throw new Error(`${project.def.name} has no run setup yet: set it up in the project's settings`);
    if (['merged', 'closed'].includes(job.column)) throw new Error(`#${job.issue} is ${job.column}: preview its default branch from your own checkout`);
    const mine = ++gen;
    interrupt();
    const wasRunning = cur.status === 'running';
    const same = cur.project === project.def.slug && cur.job === job.id;
    if (cur.status !== 'off') set({ status: 'stopping', step: same ? 'stopping, to start again' : `stopping #${cur.issue}'s preview first`, up: {} });
    enqueue(async () => {
      if (mine !== gen) return;
      await halt(wasRunning);
      if (mine !== gen) return;
      owner = project;
      const s = openLog(project, job);
      session = s;
      set({ project: project.def.slug, job: job.id, issue: job.issue, status: 'preparing', step: '', error: '', startedAt: Date.now(), runId: s.id, up: {} });
      activity(`preview of #${job.issue} starting (${services().map((x) => url(x.key)).join(', ')})`);
      try {
        await bringUp(job, refs, about, mine, s.log);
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

  async function bringUp(job, refs, about, mine, log) {
    const { def, machines } = owner;
    const rt = def.runtime;
    const note = (t) => log.push('system', t);
    const plan = Object.fromEntries(def.repos.map((r) => [r.name, { detach: refs[r.name] ?? `origin/${r.defaultBranch}` }]));
    note(`── preview of #${job.issue}${about ? ` (${about})` : ''}: ${def.repos.map((r) => `${r.name} @ ${plan[r.name].detach}`).join(', ')}`);

    // Every start begins from a fresh copy of your dev database: nothing one preview created or migrated leaks into the next.
    if (rt.db) {
      set({ step: `copying your database ${rt.db.source}` });
      note(`── fresh database from ${rt.db.source}`);
      await machines.refreshDatabase(NAME, index);
      if (mine !== gen) return;
    }
    set({ step: 'checking out the branches' });
    const work = await machines.prepare(NAME, plan, index, note);
    if (mine !== gen) return;

    const env = { ...process.env, ...machines.env(NAME, index), CI: 'true' }; // CI: no prompts, nobody to answer them
    set({ status: 'installing', step: 'installing dependencies' });
    for (const step of rt.install ?? []) {
      note(`── ${step.cwd ? `${step.cwd}: ` : ''}${step.run}`);
      const code = await stream(log, step.run, { cwd: path.join(work, step.cwd ?? ''), env });
      if (mine !== gen) return;
      if (code !== 0) throw new Error(`"${step.run}" failed${step.cwd ? ` in ${step.cwd}` : ''} (exit ${code})`);
    }

    set({ status: 'starting', step: 'starting the services' });
    const command = machines.fill(rt.start, NAME, index);
    note(`── ${command}`);
    // A command still running after 5 s is taken as a foreground server; one that ended has started them in the background.
    const code = await stream(log, command, { cwd: work, env, background: 5000 });
    if (mine !== gen) return;
    if (code) throw new Error(`the start command failed (exit ${code}): see the output above`);

    // A first build can take long: services still starting are waited for, up to waitMinutes.
    const deadline = Date.now() + waitMs;
    let up = await probe();
    for (;;) {
      const down = services().map((s) => s.key).filter((k) => !up[k]);
      if (!down.length) break;
      if (code === null && !server) throw new Error(`the start command exited before ${down.join(', ')} answered: see the output above`);
      if (Date.now() > deadline) throw new Error(`${down.join(', ')} did not answer within ${waitMs / 60_000} minutes: see the output above`);
      set({ up, step: `waiting for ${down.join(', ')}` });
      await new Promise((ok) => setTimeout(ok, 3000));
      if (mine !== gen) return;
      up = await probe();
    }
    set({ status: 'running', step: '', up });
    note(`✓ running: ${services().map((s) => `${s.label || s.key} ${url(s.key)}`).join(' · ')}`);
    activity(`preview of #${job.issue} is running`);
    const open = services().filter((s) => s.open);
    if (openBrowser) for (const s of open.length ? open : services().slice(0, 1)) await run('open', [url(s.key)]);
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
      set({ project: null, job: null, issue: null, status: 'off', step: '', error: '', runId: null, up: {} });
      activity(`preview of #${issue} stopped: ${why}`);
    });
  }

  return {
    start,
    stop,
    /** Clears what a factory that died left running on each project's preview ports. */
    cleanup: (projects) => enqueue(async () => {
      for (const p of projects) await p.machines.release(NAME, index).catch(() => undefined);
    }),
    /** Whose preview runs: { project, job } or null. */
    current: () => (cur.project ? { project: cur.project, job: cur.job } : null),
    index,
    snapshot: () => ({
      ...cur,
      services: services().map((s) => ({ key: s.key, label: s.label || s.key, url: url(s.key), open: !!s.open })),
    }),
  };
}
