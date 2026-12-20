#!/usr/bin/env node
// The software factory: a small local server that works through GitHub issues labelled "factory" with Claude Code
// agents, for any number of projects. A project is one or more GitHub repos worked together (projects.mjs); its board,
// CEO, plans, builds, QA and merges live in project.mjs. This file owns what the projects share:
//
//   agents       one pool (config.agents, up to maxWorkers at once); a free agent takes the next piece of work from
//                the project that has waited longest. Each agent has a machine per project (machines.mjs).
//   sessions     every agent session's record, log and terminal, whatever its project
//   preview      one at a time across all projects (preview.mjs)
//   dashboard    dashboard.html over SSE: each connection watches one project (?project=<slug>)
//
//   every 60 s   each project's issues are polled → new ones land in its Inbox
//   CEO          per project, a read-only session triages the Inbox and files issues you ask for
//   plan, build, QA, fix, approve: as in project.mjs
//
// Global state is ~/.software-factory/state.json (pause, workers, activity); each project's board is its own
// projects/<slug>/state.json. node server.mjs [--dry-run] [--lan]   (dry run: nothing on GitHub changes except the
// agents' draft PRs; no comments, labels, merges or new issues. --lan: see lan.mjs)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { servedType } from './chatfiles.mjs';
import { handleHook } from './terminal.mjs';
import { createGithub } from './github.mjs';
import { createGate, lanAddresses, lanToken, LOOPBACK } from './lan.mjs';
import { createPreview } from './preview.mjs';
import { modelErrors, modelLabel } from './models.mjs';
import { createProject } from './project.mjs';
import { assertCheckouts, basePorts, loadProjects, newProject, projectDir, projectsDir, saveProject, SOLO_AGENTS } from './projects.mjs';
import { expandHome, mergeConfig, oneLine, redactor, run } from './util.mjs';

const FACTORY = path.dirname(fileURLToPath(import.meta.url));
const config = loadConfig();
const configErrors = modelErrors(config);
if (configErrors.length) {
  console.error(`config.json: ${configErrors.join('; ')}`);
  process.exit(1);
}
const DRY = process.argv.includes('--dry-run');
const LAN = process.argv.includes('--lan');
const HOME = expandHome(process.env.FACTORY_HOME ?? config.home);
const STATE_FILE = path.join(HOME, 'state.json');
const dirs = { logs: path.join(HOME, 'logs'), runs: path.join(HOME, 'runs') };
for (const d of [HOME, projectsDir(HOME), ...Object.values(dirs)]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
const LAN_TOKEN = LAN ? lanToken(HOME) : null;
const SECRET_ENV = secretEnv();
const gate = createGate({ port: config.port, token: LAN_TOKEN });
const gh = createGithub({ label: 'factory' }); // for what isn't a project's: sign-in, the repo picker
const IMPECCABLE = findImpeccable();
const MAX_WORKERS = Math.min(config.maxWorkers, config.agents.length);

// ---------- state ----------

let state = { settings: { paused: false, workers: 1 }, activity: [] };
if (fs.existsSync(STATE_FILE)) state = { ...state, ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) };

const runs = new Map(); // run id → { id, project, kind, agent, issue, job, log, term, handle, startedAt, endedAt, ok, cost, model }
const busy = {}; // agent name (or ceo:<slug>, setup:<slug>) → run id
const sse = new Map(); // response → the project slug it watches
const health = { gh: null, tools: [] };
let stopping = false;
let flushTimer = null;
let globalDirty = false;
let rr = 0; // round-robin offset between projects that have waited equally long

// The LAN token opens the dashboard and the forwarded keys bill someone: never in logs or on GitHub. Rebuilt when a
// project (and its test accounts) is added.
let redactNow = (t) => t;
const redact = (t) => redactNow(t);
const projects = new Map(); // slug → project (project.mjs)

const activeAgents = () => config.agents.slice(0, Math.max(1, Math.min(state.settings.workers, MAX_WORKERS)));
const agentIndex = (name) => (config.indexBase ?? 0) + config.agents.indexOf(name) + 1;

/** What every project shares with the server. */
const ctx = {
  config, FACTORY, HOME, DRY, dirs, redact, IMPECCABLE, health, MAX_WORKERS, runs, busy,
  preview: null,
  stopping: () => stopping,
  activeAgents, agentIndex,
  changed: () => changed(false),
  scheduleTick: () => setTimeout(tick, 1000),
  trimRuns,
  secretsFor,
  /** base % 100 of every other project's ports: machine n of two projects must not share a port. */
  takenBases: (slug) => new Set([...projects.values()].filter((p) => p.slug !== slug).flatMap((p) => basePorts(p.def.runtime).map((b) => b % 100))),
  setWorkers: (w, who) => {
    const n = Math.max(1, Math.min(MAX_WORKERS, w));
    if (n !== state.settings.workers) activity(`${who}: ${n} agent${n > 1 ? 's' : ''} at once (was ${state.settings.workers})`);
    state.settings.workers = n;
    changed();
  },
};

// Your own look at an issue's change: its PR branches running on the project's preview machine (preview.mjs).
const preview = createPreview({
  config, onChange: () => changed(false), activity: (t) => activity(t),
  /** The preview's output, as a session of the issue that the dashboard's terminal can show. */
  openLog: (project, job) => project.previewLog(job),
});
ctx.preview = preview;

function addProject(def) {
  const p = createProject(def, ctx);
  projects.set(def.slug, p);
  refreshRedactor();
  return p;
}
for (const def of loadProjects(HOME)) addProject(def);

function refreshRedactor() {
  redactNow = redactor([...[...projects.values()].flatMap((p) => p.testAccountSecrets()), LAN_TOKEN, ...Object.values(SECRET_ENV).map((v) => v.value)]);
}

/** Save and tell the dashboards, at most every 300 ms. save false: only live data changed. */
function changed(save = true) {
  if (save) globalDirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    for (const p of projects.values()) p.flush();
    if (globalDirty) {
      globalDirty = false;
      fs.writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(state, null, 1));
      fs.renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
    }
    const cache = new Map();
    const lock = sse.size ? e2eLockOwner() : null;
    for (const [res, slug] of sse) {
      if (!cache.has(slug)) cache.set(slug, `data: ${JSON.stringify(snapshot(slug, lock))}\n\n`);
      res.write(cache.get(slug));
    }
  }, 300);
}

function activity(text) {
  state.activity.unshift({ at: Date.now(), text: redact(text) });
  state.activity.length = Math.min(state.activity.length, 100);
  console.log(`${new Date().toISOString().slice(11, 19)} ${text}`);
  globalDirty = true;
}

function trimRuns() {
  const done = [...runs.values()].filter((r) => r.endedAt).sort((a, b) => b.endedAt - a.endedAt);
  for (const r of done.slice(80)) runs.delete(r.id);
}

// ---------- the scheduler: who does what next ----------

function tick() {
  if (state.settings.paused || stopping) return;
  for (const p of projects.values()) p.maybeCeo();
  for (const agent of activeAgents()) {
    if (busy[agent]) continue;
    // The project whose oldest work has waited longest goes first; ties take turns.
    const list = [...projects.values()];
    const order = list.map((p, i) => ({ p, i, at: p.oldestWaiting() })).sort((a, b) => a.at - b.at || ((a.i - rr + list.length) % list.length) - ((b.i - rr + list.length) % list.length));
    for (const { p } of order) {
      const work = p.pickWork(agent);
      if (work) {
        rr = (rr + 1) % Math.max(1, list.length);
        work();
        break;
      }
    }
  }
}

// ---------- the dashboard's API ----------

/** The dashboard's addresses on your network (--lan), worked out each time so they follow a Wi-Fi change. */
const lanUrls = () => lanAddresses().map((a) => `http://${a}:${config.port}`);

/** Who holds the laptop-wide E2E lock (bin/e2e.sh), or null. */
function e2eLockOwner() {
  try {
    return fs.readFileSync(path.join(HOME, 'e2e.lock', 'owner'), 'utf8').trim().split(' ')[1] ?? '?';
  } catch {
    return null;
  }
}

function snapshot(slug, lockOwner = e2eLockOwner()) {
  const p = projects.get(slug);
  const ps = p?.snapshot();
  const agentRow = (name, key = name, project = null) => {
    const r = runs.get(busy[key]);
    return {
      name, project, active: project !== null || activeAgents().includes(name), ports: project || !p ? null : p.machines.ports(agentIndex(name)),
      run: r ? { id: r.id, project: r.project, kind: r.kind, issue: r.issue, job: r.job, since: r.startedAt } : null,
    };
  };
  return {
    now: Date.now(), dry: DRY, lan: LAN ? { urls: lanUrls() } : null, health, preview: preview.snapshot(), maxWorkers: MAX_WORKERS, settings: state.settings, e2eLock: lockOwner,
    projects: [...projects.values()].map((x) => x.summary()),
    current: p ? slug : null,
    agents: [...config.agents.slice(0, MAX_WORKERS).map((n) => agentRow(n)), ...(p ? [agentRow('ceo', p.busyKey('ceo'), slug)] : [])],
    // This project's sessions, plus any agent session elsewhere that is running now (the agent strip links to it).
    runs: [...runs.values()].filter((r) => r.project === slug || !r.endedAt).sort((a, b) => b.startedAt - a.startedAt).map((r) => ({ id: r.id, project: r.project, kind: r.kind, agent: r.agent, issue: r.issue, job: r.job, startedAt: r.startedAt, endedAt: r.endedAt, ok: r.ok, cost: r.cost, model: r.session ? modelLabel(r.session) : null, now: r.now, terminal: !!r.term, sessionId: r.handle?.sessionId })),
    globalActivity: state.activity.slice(0, 30),
    ...(ps ?? { project: null, jobs: [], chat: [], audits: [], activity: [], costUsd: 0, repos: [] }),
    health: { ...health, ...(ps?.pollHealth ?? {}) },
  };
}

let repoCache = { at: 0, data: null };
/** The repos the New project form offers (yours and your organisations'), cached for 5 minutes. */
async function repoList(fresh) {
  if (!fresh && repoCache.data && Date.now() - repoCache.at < 300_000) return repoCache.data;
  repoCache = { at: Date.now(), data: await gh.repoList() };
  return repoCache.data;
}

/**
 * Your checkout of a GitHub repo, when one is near: a folder named like the repo, at most two levels under each of
 * config.localRoots (default: the folder this factory sits in), whose origin points at it. Read only.
 */
async function findLocal(github) {
  const name = github.split('/').pop();
  const roots = (config.localRoots?.length ? config.localRoots : [path.dirname(FACTORY)]).map(expandHome);
  const candidates = [];
  for (const root of roots) {
    candidates.push(path.join(root, name));
    try {
      for (const d of fs.readdirSync(root, { withFileTypes: true })) if (d.isDirectory() && !d.name.startsWith('.')) candidates.push(path.join(root, d.name, name));
    } catch {
      // a root that isn't there
    }
  }
  for (const c of candidates) {
    if (!fs.existsSync(path.join(c, '.git'))) continue;
    const url = (await run('git', ['-C', c, 'remote', 'get-url', 'origin'])).stdout.trim();
    if (url.replace(/\.git$/, '').toLowerCase().endsWith(github.toLowerCase())) return c.replace(process.env.HOME ?? '\0', '~');
  }
  return null;
}

/** A new project from the New project form; the setup agent starts right away. */
async function createNewProject(b) {
  const def = newProject(b);
  if (projects.has(def.slug) || fs.existsSync(projectDir(HOME, def.slug))) throw new Error(`a project called ${def.slug} exists already: pick another name`);
  assertCheckouts(def);
  saveProject(HOME, def); // validates
  const p = addProject(def);
  activity(`project ${def.name} created: ${def.repos.map((r) => r.github).join(', ')}`);
  if (!DRY) p.ensureLabels().catch((err) => p.activity(`✗ could not create the labels: ${oneLine(err.message, 160)}`));
  void p.poll();
  p.startSetup();
  return { slug: def.slug };
}

/** Your edits to a project's definition (the settings page): name, label, repos' local paths, root, issues, merge order. */
function updateProject(p, b) {
  const cur = p.def;
  const next = {
    ...cur,
    name: b.name ?? cur.name,
    label: b.label ?? cur.label,
    root: b.root === undefined ? cur.root : b.root || null,
    issues: b.issues ?? cur.issues,
    mergeOrder: b.mergeOrder ?? cur.mergeOrder,
    repos: cur.repos.map((r) => {
      const local = b.locals?.[r.name];
      if (local === undefined) return r;
      const { local: _, ...rest } = r;
      return local ? { ...rest, local } : rest;
    }),
  };
  if (!next.mergeOrder?.length) delete next.mergeOrder;
  assertCheckouts(next);
  const running = Object.values(busy).some((id) => runs.get(id)?.project === p.slug && !runs.get(id)?.endedAt);
  if (next.root !== cur.root && (running || preview.current()?.project === p.slug)) throw new Error('change the layout while no session or preview runs on this project');
  // A job's id depends on the issues mode (projects.mjs → jobId): switching it would re-file every open issue as new
  // and close (and stop) the jobs under the old ids.
  if ((next.issues?.mode === 'all') !== (cur.issues.mode === 'all') && p.openJobs() > 0) throw new Error('change where issues come from once no issue is open on the board (or keep the mode and pick one repository)');
  p.setDef(next);
  if (next.root !== cur.root) p.machines.resetLayout(); // the worktrees sit where the old layout put them
  // A new label, or a repo issues now come from, needs the factory's labels there, or every status sync fails.
  if (!DRY && (next.label !== cur.label || JSON.stringify(next.issues) !== JSON.stringify(cur.issues))) p.ensureLabels().catch((err) => p.activity(`✗ could not create the labels: ${oneLine(err.message, 160)}`));
  activity(`project ${next.name}: settings saved`);
}

/** Takes a project off the factory. Its folder moves to ~/.software-factory/removed/, nothing is deleted. */
async function removeProject(p) {
  p.killAll('the project was removed');
  if (preview.current()?.project === p.slug) await preview.stop('the project was removed');
  await waitForRuns((r) => r.project === p.slug);
  // A session still running would keep working in a folder that is moved under it.
  if ([...runs.values()].some((r) => r.project === p.slug && !r.endedAt)) throw new Error('its sessions are still stopping: remove it again in a moment');
  await p.machines.stopServers().catch(() => undefined);
  p.flush(true);
  projects.delete(p.slug);
  const to = path.join(HOME, 'removed', `${p.slug}-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '')}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(p.dir, to);
  activity(`project ${p.def.name} removed (its folder is now ${to})`);
}

/** Actions on no project in particular. */
const globalRoutes = {
  'POST /api/pause': (b) => {
    state.settings.paused = !!b.paused;
    activity(state.settings.paused ? 'paused: no new sessions start' : 'resumed');
  },
  'POST /api/workers': (b) => ctx.setWorkers(Number(b.workers) || 1, 'you'),
  'POST /api/preview/stop': () => preview.stop(),
  'POST /api/shutdown': () => setTimeout(() => shutdown('stopped from the dashboard'), 100),
};
/** Actions that make the factory run new commands or read new folders on this Mac: from this Mac's browser only. */
const macOnlyRoutes = {
  'POST /api/projects': (b) => createNewProject(b),
  'POST /api/project/settings': (b, p) => updateProject(p, b),
  'POST /api/project/remove': (b, p) => removeProject(p),
  'POST /api/setup/start': (b, p) => p.startSetup(),
  'POST /api/setup/save': (b, p) => p.saveRuntime(b),
  'POST /api/agents/:name/open': (b, p, name) => openMachine(p, name, b.app === 'terminal' ? 'terminal' : 'folder'),
};

/**
 * Opens an agent's machine (its work folder in this project) on this computer, in the system's own file manager or
 * terminal app.
 */
function openMachine(p, name, app) {
  if (!p) throw new Error('no project');
  if (!config.agents.includes(name) && !SOLO_AGENTS.has(name) && name !== 'preview') throw new Error(`no agent called ${name}`);
  const dir = [p.machines.workDir(name), p.machines.machineDir(name)].find((d) => fs.existsSync(d));
  if (!dir) throw new Error(`${name} has no machine in this project yet: it is made when they start their first task here`);
  const [cmd, args] = {
    darwin: { folder: ['open', [dir]], terminal: ['open', ['-a', config.terminalApp || 'Terminal', dir]] },
    win32: { folder: ['explorer', [dir]], terminal: ['cmd', ['/c', 'start', '', '/d', dir, 'cmd']] },
  }[process.platform]?.[app] ?? (app === 'folder' ? ['xdg-open', [dir]] : ['x-terminal-emulator', ['--working-directory', dir]]);
  spawn(cmd, args, { cwd: dir, detached: true, stdio: 'ignore' }).on('error', (err) => activity(`✗ could not open ${name}'s machine: ${err.message}`)).unref();
}

const match = (table, method, pathname) => {
  for (const [key, fn] of Object.entries(table)) {
    const [m, pattern] = key.split(' ');
    if (m !== method) continue;
    const hit = pathname.match(new RegExp(`^${pattern.replace(/:\w+/g, '([\\w.-]+)')}$`));
    if (hit) return { fn, pattern, args: hit.slice(1) };
  }
  return null;
};

async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  // This machine's browser, or (with --lan) a device holding the token; DNS rebinding and cross-site POSTs are refused.
  const refused = gate(req, url);
  if (refused) return res.writeHead(refused.status, refused.headers).end(refused.body);
  const send = (code, body, type = 'application/json') => res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }).end(type === 'application/json' ? JSON.stringify(body) : body);
  const onMac = LOOPBACK.has(req.socket.remoteAddress);
  // The project a request is about: the x-project header (actions) or ?project= (pages, streams, images).
  const slug = String(req.headers['x-project'] ?? url.searchParams.get('project') ?? '');
  const p = projects.get(slug) ?? null;
  try {
    if (req.method === 'GET' && url.pathname === '/') return send(200, fs.readFileSync(path.join(FACTORY, 'dashboard.html')), 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/api/state') return send(200, snapshot(slug));
    // The links with the token, for the Mac to copy and paste on a phone or tablet. Never to a LAN device: it already
    // holds the token in an HttpOnly cookie, and the token stays out of anything a script there can read.
    if (req.method === 'GET' && url.pathname === '/api/lan-link') {
      if (!LAN) return send(404, { error: 'the factory runs without --lan' });
      if (!onMac) return send(403, { error: 'the link is shown on the Mac only' });
      return send(200, { urls: lanUrls().map((u) => `${u}/?token=${LAN_TOKEN}`) });
    }
    // xterm.js for the agents' terminals, highlight.js and Mermaid for the Changes view, from the factory's own
    // node_modules (no CDN: it works offline and over --lan).
    const vendor = VENDOR[url.pathname];
    // Monaco (the Code view's editor) loads its own files by path: served from its min/vs build, nothing outside it.
    if (req.method === 'GET' && url.pathname.startsWith('/vendor/monaco/vs/')) return serveMonaco(url.pathname.slice('/vendor/monaco/vs/'.length), req, res, send);
    if (req.method === 'GET' && vendor) {
      // read and gzipped once (the versions are pinned): Mermaid is 5.5 MB as it is, 1.6 MB gzipped, for a phone on --lan
      vendor[2] ??= zlib.gzipSync(fs.readFileSync(path.join(FACTORY, 'node_modules', vendor[0])));
      return sendGzipped(req, res, vendor[1], vendor[2]);
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify(snapshot(slug))}\n\n`);
      sse.set(res, slug);
      return req.on('close', () => sse.delete(res));
    }
    let m = url.pathname.match(/^\/api\/runs\/([\w.-]+)\/stream$/);
    if (req.method === 'GET' && m) return streamRun(m[1], req, res);
    m = url.pathname.match(/^\/api\/runs\/([\w.-]+)\/terminal$/);
    if (req.method === 'GET' && m) {
      const r = runs.get(m[1]);
      return r?.term ? r.term.attach(res, req) : send(404, { error: 'that session’s terminal is no longer kept' });
    }
    // Claude Code's hooks and status line, from a session on this machine (the token in the URL is the session's).
    m = url.pathname.match(/^\/api\/hooks\/([\w-]+)$/);
    if (req.method === 'POST' && m) {
      if (!onMac) return send(403, { error: 'hooks come from this machine only' });
      return send(200, handleHook(m[1], await readJson(req)));
    }
    // A job id may hold a dot: "<repo name>-<n>" when issues come from every repo, and repo names may have dots.
    // chat: the images the manager attached in the chat, copied when the CEO filed the issue with them
    m = url.pathname.match(/^\/api\/evidence\/([\w.-]+)\/(round-\d+|plan-v\d+|chat)\/([\w-]+\.(md|png|jpe?g|gif|webp))$/);
    if (req.method === 'GET' && m) {
      const file = p?.evidenceFile(m[1], m[2], m[3]);
      if (!file) return send(404, { error: 'not found' });
      const type = { md: 'text/markdown; charset=utf-8', png: 'image/png', gif: 'image/gif', webp: 'image/webp' }[m[4]] ?? 'image/jpeg';
      return send(200, fs.readFileSync(file), type);
    }
    // The manager's chat attachments (chatfiles.mjs): only a file listed on a message still in the chat. Nothing is
    // sniffed or run: text of every kind goes out as plain text, in a sandbox, and a PDF downloads.
    m = url.pathname.match(/^\/api\/chat-files\/([0-9a-f-]{36})\/(\d{2}\.(png|jpg|gif|webp|txt|md|json|csv|log|pdf))$/);
    if (req.method === 'GET' && m) {
      const file = p?.chatFile(m[1], m[2]);
      if (!file) return send(404, { error: 'not found' });
      // read before writeHead: a read that throws after it would make the catch's send() throw ERR_HTTP_HEADERS_SENT
      const bytes = fs.readFileSync(file);
      return res.writeHead(200, {
        'content-type': servedType(m[2]),
        'x-content-type-options': 'nosniff',
        'content-security-policy': 'sandbox',
        'cache-control': 'no-store',
        ...(m[3] === 'pdf' && { 'content-disposition': 'attachment' }),
      }).end(bytes);
    }
    if (req.method === 'GET' && url.pathname === '/api/repos') return send(200, { repos: await repoList(url.searchParams.has('fresh')) });
    if (req.method === 'GET' && url.pathname === '/api/local') return send(200, { local: await findLocal(String(url.searchParams.get('github') ?? '')) });
    if (req.method === 'GET' && (['/api/prs', '/api/digest', '/api/file'].includes(url.pathname) || url.pathname.startsWith('/api/code/'))) {
      if (!p) return send(404, { error: 'no such project' });
      // The Code view (explore.mjs): the project's repos at their default branches, read-only.
      if (url.pathname.startsWith('/api/code/')) {
        const read = Object.hasOwn(p.codeGets, url.pathname) && p.codeGets[url.pathname];
        return read ? send(200, await read(url.searchParams)) : send(404, { error: 'not found' });
      }
      if (url.pathname === '/api/prs') return send(200, { prs: await p.openPrList(url.searchParams.has('fresh')) });
      if (url.pathname === '/api/digest') return send(200, await p.digestView(Object.fromEntries(url.searchParams)));
      return send(200, await p.fileAt(Object.fromEntries(url.searchParams)), 'text/plain; charset=utf-8');
    }
    if (req.method !== 'POST') return send(404, { error: 'not found' });
    if (req.headers['x-factory'] !== '1') return send(403, { error: 'missing x-factory header' });
    const body = await readJson(req);
    // Keys and sizes for an agent's terminal: many a second, so they skip the state save the actions below do.
    m = url.pathname.match(/^\/api\/runs\/([\w.-]+)\/(input|resize)$/);
    if (m) {
      const r = runs.get(m[1]);
      if (!r?.term) return send(404, { error: 'no such terminal' });
      if (m[2] === 'resize') r.term.resize(body.cols, body.rows);
      else if (!r.term.input(body.data)) return send(409, { error: r.endedAt ? 'that session has ended: its terminal is read-only' : 'Claude Code isn’t running in that terminal yet' });
      return send(200, { ok: true });
    }
    let out;
    const g = match(globalRoutes, req.method, url.pathname);
    const mac = g ? null : match(macOnlyRoutes, req.method, url.pathname);
    if (g) out = await g.fn(body, ...g.args);
    else if (mac) {
      if (!onMac) return send(403, { error: 'only from the Mac the factory runs on: this makes it run new commands there' });
      if (mac.pattern !== '/api/projects' && !p) return send(404, { error: 'no such project' });
      out = await mac.fn(body, p, ...mac.args);
    } else {
      if (!p) return send(404, { error: 'no such project' });
      const hit = match(p.routes, req.method, url.pathname);
      if (!hit) return send(404, { error: 'not found' });
      const args = p.routeContext(hit.pattern, hit.args);
      if (!args) return send(404, { error: hit.pattern.startsWith('/api/jobs/') ? 'no such job' : 'no such finding' });
      out = await hit.fn(body, ...args);
    }
    changed();
    setTimeout(tick, 200);
    // a notice: the action ran, but not as you asked; data: what a route answers with (a question's threads)
    return send(200, { ...out?.data, ok: true, notice: out?.notice, ...(out?.slug ? { slug: out.slug } : {}) });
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
  '/vendor/mermaid.js': ['mermaid/dist/mermaid.min.js', 'text/javascript; charset=utf-8'], // the diagrams
};
const MONACO = path.join(FACTORY, 'node_modules', 'monaco-editor', 'min', 'vs');
const MONACO_TYPES = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', ttf: 'font/ttf', json: 'application/json' };
const monacoCache = new Map(); // relative path → gzipped bytes (the version is pinned)

/** One file of Monaco's build: a plain relative path under min/vs, of a type the editor loads, gzipped once. */
function serveMonaco(rel, req, res, send) {
  const ext = /^[\w./-]+\.(js|css|ttf|json)$/.exec(rel)?.[1];
  const abs = ext && !rel.split('/').some((s) => s === '..' || s === '.' || !s) ? path.resolve(MONACO, rel) : null;
  if (!abs?.startsWith(MONACO + path.sep)) return send(404, { error: 'not found' });
  if (!monacoCache.has(rel)) {
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch {
      return send(404, { error: 'not found' });
    }
    if (!st.isFile()) return send(404, { error: 'not found' });
    monacoCache.set(rel, zlib.gzipSync(fs.readFileSync(abs)));
  }
  return sendGzipped(req, res, MONACO_TYPES[ext], monacoCache.get(rel));
}

/** A pinned library file, gzipped once: sent as it is when the browser takes gzip, unpacked when not. Cached a day. */
function sendGzipped(req, res, type, gz) {
  const headers = { 'content-type': type, 'cache-control': 'max-age=86400', vary: 'accept-encoding' };
  if (/\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) return res.writeHead(200, { ...headers, 'content-encoding': 'gzip' }).end(gz);
  return res.writeHead(200, headers).end(zlib.gunzipSync(gz));
}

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

/** config.json, with ~/.software-factory/config.json (yours, optional) laid over it. */
function loadConfig() {
  const base = JSON.parse(fs.readFileSync(path.join(FACTORY, 'config.json'), 'utf8'));
  const home = expandHome(process.env.FACTORY_HOME ?? base.home);
  try {
    return mergeConfig(base, JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')));
  } catch {
    return base;
  }
}

/**
 * Keys only some roles get (config.json → secretEnv: { NAME: [roles] }), e.g. OPENAI_API_KEY for the planner's mockups.
 * From the server's environment, else from ~/.software-factory/env.json (yours, chmod 600, never in the repo). Every
 * other session has them taken out of its environment.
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
function secretsFor(role) {
  return Object.fromEntries(Object.entries(SECRET_ENV).map(([k, { roles, value }]) => [k, roles.includes(role) && value ? value : null]));
}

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

/** Waits up to 10 s for the sessions `which` picks to end. */
async function waitForRuns(which) {
  const deadline = Date.now() + 10_000;
  while ([...runs.values()].some((r) => which(r) && !r.endedAt) && Date.now() < deadline) await new Promise((ok) => setTimeout(ok, 250));
}

async function shutdown(why) {
  if (stopping) return;
  stopping = true;
  console.log(`stopping (${why})…`);
  for (const r of runs.values()) r.handle?.kill('the factory stopped');
  await preview.stop('the factory stopped').catch(() => undefined);
  await waitForRuns(() => true);
  for (const p of projects.values()) p.recover();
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
  const tools = ['gitleaks', 'osv-scanner', 'trivy', 'pnpm', 'semgrep', 'docker'];
  const found = await Promise.all(tools.map((t) => run('which', [t])));
  health.tools.push(...tools.filter((t, i) => found[i].code === 0));
  await preview.cleanup([...projects.values()]); // a factory that died may have left a preview running
  // Always on 127.0.0.1, and with --lan on 0.0.0.0 too. The loopback listener comes first because it is what stops a
  // second factory: macOS lets a 0.0.0.0 and a 127.0.0.1 listener share a port, but not two on 127.0.0.1.
  // A failed listen emits 'error' unhandled, so the process stops here.
  const listen = (host) => new Promise((ok) => http.createServer(handleRequest).listen(config.port, host, ok));
  await listen('127.0.0.1');
  if (LAN) await listen('0.0.0.0');
  console.log(`\n  🏭 software factory on http://127.0.0.1:${config.port}${DRY ? '   (DRY RUN: no merges, comments, labels or new issues)' : ''}`);
  if (LAN) console.log(`     on your network: ${lanUrls().join(', ') || 'no network address yet'} (a device needs the link with ?token= once; the token is in ${path.join(HOME, 'lan-token')})`);
  console.log(`     projects: ${[...projects.values()].map((p) => p.def.name).join(', ') || 'none yet: create one in the dashboard'} · home: ${HOME}\n`);
  if (!DRY) for (const p of projects.values()) p.ensureLabels().catch((err) => console.warn(`${p.slug}: labels: ${err.message}`));
  const pollAll = () => {
    for (const p of projects.values()) void p.poll();
  };
  pollAll();
  setInterval(pollAll, config.pollSeconds * 1000);
  setInterval(tick, 10_000);
  setInterval(() => {
    for (const res of sse.keys()) res.write(': ping\n\n');
  }, 25_000);
  tick();
}

main();
