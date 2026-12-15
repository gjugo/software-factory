// Projects: what the factory works on. A project is one or more GitHub repos, worked together: an agent checks all of
// them out side by side in its machine (or nested in one "root" repo), builds an issue across them, and opens one PR
// per changed repo. Each project lives in ~/.software-factory/projects/<slug>/:
//
//   project.json          the definition below (written by the dashboard's New project form and the setup agent)
//   state.json            the board: jobs, chat, audits (the server's)
//   brief.md              what QA checks on this project (the setup agent's proposal, yours to edit)
//   security.md           the app, its attack surface and what to test (likewise)
//   security-baseline.md  accepted security findings
//   test-accounts.json    optional; agents read it only through bin/account.mjs
//   machines/<agent>/     the agents' clones and worktrees (machines.mjs)
//
// project.json:
//   { slug, name, label, createdAt,
//     repos: [{ name, github: "owner/repo", defaultBranch, local?: "~/path/to/your/checkout" }],
//     root: null | "<repo name>",            // null: repos side by side; else the others are nested inside it
//     issues: { mode: "one", repo: "owner/repo" } | { mode: "all" },
//     mergeOrder?: ["<repo name>", …],       // default: the repos' order, root last
//     runtime?: { … see RUNTIME_FIELDS } }
//
// Everything here is pure (no I/O) except load/save/list at the bottom, so it can be tested on its own.
import fs from 'node:fs';
import path from 'node:path';
import { FAILED_ENV } from './gates.mjs';
import { expandHome, fill } from './util.mjs';

/** The fields a run setup may have (README → "The run setup"). */
export const RUNTIME_FIELDS = ['services', 'install', 'start', 'stop', 'env', 'db', 'localFiles', 'e2e', 'gates', 'testAccounts', 'forbiddenHosts', 'notes'];
/** Per-project sessions outside the agent pool: they only read, on a machine with no stack and no database. */
export const SOLO_AGENTS = new Set(['ceo', 'setup']);

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const REPO_NAME_RE = /^[\w.-]{1,100}$/;
const GITHUB_RE = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const KEY_RE = /^[a-z][a-z0-9]{0,15}$/;
const ENV_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;

/** "My Shop 2" → "my-shop-2". */
export const slugify = (name) =>
  String(name ?? '').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/** The repos whose issues the factory reads. */
export const issueRepos = (def) => (def.issues?.mode === 'all' ? def.repos.map((r) => r.github) : [def.issues.repo]);

/** A repo of the project, by its GitHub name or its short name. */
export const repoBy = (def, nameOrGithub) => def.repos.find((r) => r.github === nameOrGithub || r.name === nameOrGithub);

/**
 * The repo whose hand-written PRs have children in the others (family.mjs), for the Changes view's story: the issues
 * repo when issues come from one repo, else the root; null with one repo, or with neither.
 */
export function parentRepo(def) {
  if (def.repos.length < 2) return null;
  if (def.issues?.mode === 'one') return def.issues.repo;
  return def.root ? (repoBy(def, def.root)?.github ?? null) : null;
}

/** The repos a parent PR's children come from: every repo but the parent; none without a parent. */
export const childRepos = (def) => (parentRepo(def) ? def.repos.filter((r) => r.github !== parentRepo(def)) : []);

/** Where each repo sits inside a machine's work folder, where sessions run: the root repo is the folder itself. */
export function layout(def) {
  return { rel: Object.fromEntries(def.repos.map((r) => [r.name, r.name === def.root ? '' : r.name])) };
}

/** Repos in the order their worktrees are made: the root first, since the others live inside it. */
export const prepareOrder = (def) => [...def.repos].sort((a, b) => (b.name === def.root) - (a.name === def.root));

/** The order PRs merge in when the developer names none: mergeOrder, then the rest as listed, the root last. */
export function mergeOrder(def) {
  const listed = (def.mergeOrder ?? []).filter((n) => repoBy(def, n));
  const rest = def.repos.map((r) => r.name).filter((n) => !listed.includes(n));
  return [...listed, ...rest.filter((n) => n !== def.root), ...rest.filter((n) => n === def.root)];
}

/**
 * A job's id inside its project, safe in a URL and a folder name: the issue number when all issues come from one repo,
 * else "<repo name>-<number>" (two repos may both have a #12).
 */
export const jobId = (def, issueRepo, number) => (def.issues?.mode === 'all' ? `${repoBy(def, issueRepo)?.name ?? 'x'}-${number}` : String(number));

/** A machine's ports: each service's base + 100 × index. Index 0 (CEO, setup) has none. */
export function ports(def, index) {
  if (!index) return {};
  return Object.fromEntries((def.runtime?.services ?? []).map((s) => [s.key, s.base + 100 * index]));
}

/**
 * The base ports a run setup takes: its services', and its databases' when each machine has its own server
 * (runtime.db.port). Machine n of two projects must not share one, so bases differ in their last two digits.
 */
export const basePorts = (rt) => [...(rt?.services ?? []).map((s) => s.base), ...(rt?.db?.port != null ? [rt.db.port] : [])];

/**
 * A machine's own Postgres server, when the run setup gives each one its own (runtime.db.port): its container and its
 * port, base + 100 × index. null: every machine's databases are in the source's container (or there are none).
 */
export function dbServer(def, agent, index) {
  const base = def.runtime?.db?.port;
  return base != null && index ? { container: `sf-${def.slug}-${agent}-db`, port: base + 100 * index } : null;
}

/** Database names for a machine, from the runtime's templates. */
export function dbNames(def, agent) {
  const db = def.runtime?.db;
  if (!db) return {};
  const t = (s) => (s ? fill(s, { agent, slug: def.slug }).replace(/[^\w-]/g, '_') : '');
  return { dev: t(db.dev || '{{slug}}_{{agent}}'), test: t(db.test) };
}

/** {{agent}}, {{slug}}, {{index}}, {{port.<key>}}, {{db.dev}}, {{db.test}}, {{db.port}}, {{services}}: util.mjs → fill with machineVars. */
export { fill };

/** The template vars of one machine. */
export function machineVars(def, agent, index) {
  const p = ports(def, index);
  return { agent, slug: def.slug, index, port: p, db: { ...dbNames(def, agent), port: dbServer(def, agent, index)?.port }, services: Object.keys(p).join(' ') };
}

/** The environment a machine's processes get from the project: FACTORY_PORT_<KEY> per service, then runtime.env. */
export function runtimeEnv(def, agent, index) {
  const vars = machineVars(def, agent, index);
  const out = {};
  for (const [k, port] of Object.entries(vars.port)) out[`FACTORY_PORT_${k.toUpperCase()}`] = String(port);
  if (vars.db.dev) out.FACTORY_DEV_DB = vars.db.dev;
  if (vars.db.test) out.FACTORY_TEST_DB = vars.db.test;
  if (vars.db.port) out.FACTORY_DB_PORT = String(vars.db.port);
  if (!index) return out; // no stack on the CEO's or setup machine: the templates would point at nothing
  for (const [k, v] of Object.entries(def.runtime?.env ?? {})) out[k] = fill(v, vars);
  return out;
}

// ---------- validation ----------

const isStr = (v, max = 2000) => typeof v === 'string' && v.length <= max;
/** A relative path that stays inside its folder: no leading /, no .. segment. */
const inside = (p) => isStr(p, 200) && !p.startsWith('/') && !p.split('/').includes('..');

/** Problems with a project definition (without its runtime), as sentences; [] when it is fine. */
export function validateProject(def) {
  const e = [];
  if (!def || typeof def !== 'object') return ['not an object'];
  if (!SLUG_RE.test(def.slug ?? '')) e.push('slug: lowercase letters, digits and dashes, up to 40');
  if (!isStr(def.name, 80) || !def.name.trim()) e.push('name is required (up to 80 characters)');
  if (!/^[\w.:-]{1,40}$/.test(def.label ?? '')) e.push('label: letters, digits, . : - only');
  if (!Array.isArray(def.repos) || !def.repos.length) return [...e, 'pick at least one repository'];
  if (def.repos.length > 12) e.push('at most 12 repositories');
  const names = new Set();
  for (const r of def.repos) {
    if (!GITHUB_RE.test(r.github ?? '')) e.push(`repository "${r.github}": owner/name`);
    if (!REPO_NAME_RE.test(r.name ?? '') || r.name.startsWith('.')) e.push(`repository name "${r.name}" is not a folder name`);
    if (names.has(r.name)) e.push(`two repositories are called ${r.name}`);
    names.add(r.name);
    if (!/^[\w./-]{1,200}$/.test(r.defaultBranch ?? '')) e.push(`${r.name}: default branch missing`);
    if (r.local != null && !isStr(r.local, 500)) e.push(`${r.name}: local path too long`);
  }
  if (def.root != null && !names.has(def.root)) e.push(`root "${def.root}" is not one of the repositories`);
  const mode = def.issues?.mode;
  if (mode === 'one') {
    if (!def.repos.some((r) => r.github === def.issues.repo)) e.push('the issues repository must be one of the project’s');
  } else if (mode !== 'all') e.push('issues: one repository or all of them');
  for (const n of def.mergeOrder ?? []) if (!names.has(n)) e.push(`mergeOrder: ${n} is not one of the repositories`);
  if (def.runtime != null) e.push(...validateRuntime(def.runtime, def));
  return e;
}

/** A gate's `full`: one usable pattern per line of FACTORY_SUITES, and not one that would refuse every command. */
function isSuitePattern(p) {
  if (!isStr(p, 300) || !p.trim() || p.includes('\n')) return false;
  try {
    return !new RegExp(p).test('');
  } catch {
    return false;
  }
}

/**
 * Problems with a runtime (what the setup agent proposes, or you edit), as sentences. takenBases: base % 100 of the
 * other projects' ports (basePorts) — the agents are shared, so machine n of two projects must not land on the same port.
 */
export function validateRuntime(rt, def, takenBases = new Set()) {
  const e = [];
  if (!rt || typeof rt !== 'object' || Array.isArray(rt)) return ['runtime: not an object'];
  for (const k of Object.keys(rt)) if (!RUNTIME_FIELDS.includes(k)) e.push(`runtime: unknown field "${k}"`);
  // The lists are iterated below: a string or an object there is reported, not thrown on (or joined later).
  let misshapen = false;
  for (const f of ['services', 'install', 'gates', 'localFiles', 'forbiddenHosts']) {
    if (rt[f] == null) continue;
    const text = f === 'forbiddenHosts';
    if (!Array.isArray(rt[f])) e.push(`${f}: a list`);
    else if (rt[f].some((x) => (text ? typeof x !== 'string' : !x || typeof x !== 'object'))) e.push(`${f}: each entry must be ${text ? 'text' : 'an object'}`);
    else continue;
    misshapen = true;
  }
  if (misshapen) return e;
  const keys = new Set();
  const used = new Set();
  // Machine n gets base + 100n: two bases within 100 of each other's multiples would collide.
  const checkBase = (what, base) => {
    const same = `${what}: base port ${base} collides with`;
    if (!Number.isInteger(base) || base < 1024 || base > 60000) e.push(`${what}: base port between 1024 and 60000`);
    else if (used.has(base % 100)) e.push(`${same} another of this project's (same last two digits)`);
    else if (takenBases.has(base % 100)) e.push(`${same} a port of another project (same last two digits): the agents are shared`);
    else used.add(base % 100);
  };
  for (const s of rt.services ?? []) {
    if (!KEY_RE.test(s.key ?? '')) e.push(`service key "${s.key}": lowercase letters and digits, starting with a letter`);
    if (keys.has(s.key)) e.push(`two services are called ${s.key}`);
    keys.add(s.key);
    checkBase(s.key, s.base);
    if (s.ready != null && !/^\/[\w./?=&%-]*$/.test(s.ready)) e.push(`${s.key}: ready must be a path like /health`);
    if (s.label != null && !isStr(s.label, 60)) e.push(`${s.key}: label too long`);
  }
  for (const f of ['start', 'stop']) if (rt[f] != null && (!isStr(rt[f], 1000) || !rt[f].trim())) e.push(`${f}: a command`);
  if (rt.start && !(rt.services ?? []).length) e.push('start needs at least one service (its port is how the factory knows it is up)');
  for (const i of rt.install ?? []) {
    if (!isStr(i.run, 1000) || !i.run.trim()) e.push('install: each step needs a command');
    if (i.cwd != null && !inside(i.cwd)) e.push(`install: cwd "${i.cwd}" must be a path inside the work folder`);
  }
  // Run by the factory on the commit QA tests (gates.mjs): a command that exits non-zero on a failure, in a folder of its repo.
  const gateNames = new Set();
  for (const g of rt.gates ?? []) {
    const what = `gates: ${g.repo ?? '?'} · ${g.name ?? '?'}`;
    // by name only: the factory picks a change's gates, and their folder, by the repo's name (gatesFor, layout)
    if (def && !def.repos.some((r) => r.name === g.repo)) e.push(`gates: ${g.repo} is not one of the repositories (by name)`);
    if (!isStr(g.name, 40) || !g.name.trim()) e.push('gates: each gate needs a name (up to 40 characters)');
    else if (gateNames.has(`${g.repo}/${g.name}`)) e.push(`${what}: two gates have this name`);
    gateNames.add(`${g.repo}/${g.name}`);
    if (!isStr(g.run, 1000) || !g.run.trim()) e.push(`${what}: needs a command`);
    // what runs again after a failure (gates.mjs): the one lists the failed tests, the other runs them
    for (const f of ['failed', 'rerun']) if (g[f] != null && (!isStr(g[f], 1000) || !g[f].trim())) e.push(`${what}: ${f} must be a command`);
    if ((g.failed == null) !== (g.rerun == null)) e.push(`${what}: "failed" and "rerun" go together`);
    else if (g.rerun != null && !String(g.rerun).includes(FAILED_ENV)) e.push(`${what}: rerun must use $${FAILED_ENV}`);
    if (g.cwd != null && !inside(g.cwd)) e.push(`${what}: cwd "${g.cwd}" must be a path inside the repo`);
    if (g.minutes != null && (!Number.isInteger(g.minutes) || g.minutes < 1 || g.minutes > 120)) e.push(`${what}: minutes between 1 and 120`);
    if (g.late != null && typeof g.late !== 'boolean') e.push(`${what}: late must be true or false`);
    if (g.full != null && !isSuitePattern(g.full)) e.push(`${what}: full must be a regular expression on one line (up to 300 characters) that doesn't match an empty command`);
    for (const k of Object.keys(g)) if (!['repo', 'name', 'run', 'failed', 'rerun', 'cwd', 'minutes', 'late', 'full'].includes(k)) e.push(`${what}: unknown field "${k}"`);
  }
  for (const [k, v] of Object.entries(rt.env ?? {})) {
    if (!ENV_RE.test(k)) e.push(`env: ${k} is not an environment variable name`);
    if (!isStr(v, 1000)) e.push(`env: ${k} must be text`);
    if (/^(PATH|HOME|NODE_OPTIONS|LD_PRELOAD|DYLD_\w+|GH_\w+|GITHUB_TOKEN|FACTORY_\w+)$/.test(k)) e.push(`env: ${k} is the factory's to set`);
  }
  if (rt.db != null) {
    const d = rt.db;
    if (d.kind !== 'postgres-docker') e.push('db: only kind "postgres-docker" for now');
    for (const f of ['container', 'user', 'source']) if (!/^\w[\w.-]{0,62}$/.test(d[f] ?? '')) e.push(`db.${f}: a name`);
    for (const f of ['dev', 'test']) {
      if (d[f] == null) continue;
      if (!/^[\w{][\w{}.-]{0,62}$/.test(d[f])) e.push(`db.${f}: a name template like {{slug}}_{{agent}}`);
      // Without {{agent}} every machine shares one database, and a refresh (or every preview start) drops it, even
      // the manager's own when the name is the source's.
      else if (!d[f].includes('{{agent}}')) e.push(`db.${f}: must contain {{agent}}, so each machine has its own database`);
    }
    if (d.port != null) checkBase('db.port', d.port);
    else if (Object.values(rt.env ?? {}).some((v) => String(v).includes('{{db.port}}'))) e.push('env: {{db.port}} needs db.port, the base port of each machine\'s own Postgres');
  }
  for (const f of rt.localFiles ?? []) {
    if (def && !repoBy(def, f.repo)) e.push(`localFiles: ${f.repo} is not one of the repositories`);
    if (!isStr(f.path, 300) || !f.path || f.path.startsWith('/') || f.path.split('/').includes('..')) e.push(`localFiles: "${f.path}" must be a path inside the repo`);
    if (f.from != null && !isStr(f.from, 500)) e.push('localFiles: from too long');
  }
  for (const h of rt.forbiddenHosts ?? []) {
    try {
      new RegExp(h, 'i');
    } catch {
      e.push(`forbiddenHosts: "${h}" is not a regular expression`);
    }
  }
  if (rt.testAccounts != null && typeof rt.testAccounts !== 'object') e.push('testAccounts: an object (or leave it out)');
  if (rt.e2e != null && !isStr(rt.e2e, 2000)) e.push('e2e: text');
  if (rt.notes != null && !isStr(rt.notes, 20000)) e.push('notes: text, up to 20000 characters');
  return e;
}

/** A definition with its defaults filled in, from what the New project form sends. */
export function newProject({ name, slug, repos, root, issues, label }) {
  const def = {
    slug: slug || slugify(name),
    name: String(name ?? '').trim(),
    label: label || 'factory',
    createdAt: Date.now(),
    repos: (repos ?? []).map((r) => ({ name: r.name || String(r.github).split('/').pop(), github: r.github, defaultBranch: r.defaultBranch || 'main', ...(r.local ? { local: r.local } : {}) })),
    root: root || null,
    issues: issues?.mode === 'all' ? { mode: 'all' } : { mode: 'one', repo: issues?.repo || repos?.[0]?.github },
  };
  return def;
}

// ---------- files ----------

export const projectsDir = (home) => path.join(home, 'projects');
export const projectDir = (home, slug) => path.join(projectsDir(home), slug);

export function loadProjects(home) {
  const dir = projectsDir(home);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const slug of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, slug, 'project.json');
    if (!SLUG_RE.test(slug) || !fs.existsSync(file)) continue;
    try {
      const def = JSON.parse(fs.readFileSync(file, 'utf8'));
      const errors = validateProject(def);
      if (errors.length) console.warn(`project ${slug} skipped: ${errors.join('; ')}`);
      else out.push(def);
    } catch (err) {
      console.warn(`project ${slug} skipped: ${err.message}`);
    }
  }
  return out;
}

export function saveProject(home, def) {
  const errors = validateProject(def);
  if (errors.length) throw new Error(errors.join('; '));
  const dir = projectDir(home, def.slug);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'project.json');
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(def, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

/** A repo's checkout on your laptop, when the definition names one and it is there. */
export const localPath = (r) => (r.local ? expandHome(r.local) : null);
/** Whether that checkout is a git repository. */
export const hasCheckout = (r) => !!localPath(r) && fs.existsSync(path.join(localPath(r), '.git'));
/** Refuses a definition whose local paths aren't git checkouts. */
export function assertCheckouts(def) {
  for (const r of def.repos) if (r.local && !hasCheckout(r)) throw new Error(`${r.local} is not a git checkout`);
}
/** Whether the project has a run setup the factory can start (and so a preview). */
export const hasRuntime = (def) => !!def.runtime?.services?.length;
