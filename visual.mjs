// The Changes view's diagrams: one group of a digest (or the whole change) drawn as structure, dependencies, calls or
// a request's flow. One headless Claude call reads the code at the PRs' heads and returns typed nodes and edges; this
// module owns what is drawn: every node is checked against the checkout (the file exists, the name is in it), every
// edge against its source's text, what changed comes from the diff, and the Mermaid text is written here, never by
// the model. A React page or layout also gets the Next.js layouts that wrap it, read from the file tree. Nothing here
// knows a project: where each repo sits in the checkout comes in as `paths` ({ repo name: folder, '' for the root }).
import path from 'node:path';
import { str } from './util.mjs';

export const LENSES = ['structure', 'dependencies', 'calls', 'flow'];
const NODE_KINDS = ['class', 'interface', 'enum', 'record', 'component', 'page', 'layout', 'hook', 'function', 'method', 'module', 'package', 'endpoint', 'table', 'external', 'actor'];
const MODEL_EDGES = ['extends', 'implements', 'has', 'renders', 'imports', 'calls', 'http', 'query']; // 'wraps' is the layouts', drawn here
const NO_FILE = new Set(['table', 'external', 'actor']); // may stand without a file: drawn as inferred
const WHOLE_FILE = new Set(['module', 'page', 'layout']); // changed when anything in the file changed
const CLASSY = new Set(['class', 'interface', 'enum', 'record']);
const MAX_NODES = 40;
const MAX_LAYOUTS = 12;
const MAX_EDGES = 80;
const MAX_STEPS = 30;
const MAX_MEMBERS = 8;

/** The JSON the model returns (passed to `claude --json-schema`). */
export const VISUAL_SCHEMA = {
  type: 'object',
  required: ['nodes', 'edges'],
  properties: {
    nodes: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'kind', 'name'],
        properties: {
          id: { type: 'string' },
          kind: { enum: NODE_KINDS },
          name: { type: 'string' },
          file: { type: 'string' },
          line: { type: 'integer' },
          endLine: { type: 'integer' },
          members: { type: 'array', items: { type: 'string' } },
          removed: { type: 'boolean' },
        },
      },
    },
    edges: { type: 'array', items: { type: 'object', required: ['from', 'to', 'kind'], properties: { from: { type: 'string' }, to: { type: 'string' }, kind: { enum: MODEL_EDGES }, label: { type: 'string' } } } },
    steps: { type: 'array', items: { type: 'object', required: ['from', 'to', 'label'], properties: { from: { type: 'string' }, to: { type: 'string' }, label: { type: 'string' }, reply: { type: 'boolean' } } } },
    note: { type: 'string' },
  },
};

const LENS_TASK = {
  structure: `Draw the STRUCTURE around this change: what contains or extends what.
- Classes (Java, TypeScript, Python, C#, Go structs…): the changed classes, their superclasses and interfaces, and the classes they hold as
  fields (kind class/interface/enum/record; edges extends, implements, has). Give each class up to eight members
  as written in the code ("charge(Order order)", "status"), the changed ones first.
- React components: the changed components and EVERY parent above them. For each component, find who renders it
  (Grep for "<Name"), then who renders that parent, and so on, until you reach a page or a route (in Next.js a page.tsx
  or layout.tsx: the layouts above it are added for you). Edges go parent → child with kind renders.
  When a component has more than five parents, take the five closest to the change and say so in note. Also show the
  children the changed component renders, one level down.`,
  dependencies: `Draw the DEPENDENCIES of this change: who imports or uses whom.
- The changed files' modules, what they import from this codebase (not libraries), and who imports them, one level
  each way (kind module, or class/component when the file is one).
- Calls across repos or services count: a UI module calling an API endpoint is an http edge to an endpoint node
  ("POST /api/orders", file = the code that serves it); a repository reading a table is a query edge to a
  table node (no file).`,
  calls: `Draw the CALLS around this change: a call hierarchy centred on the functions and methods the change touches.
- Callers: who calls each changed function, then who calls those (two levels up).
- Callees: what each changed function calls in this codebase (one level down); skip library and logging calls.
- Nodes are function or method (or endpoint for a method that serves an HTTP route); edges are calls from caller to callee.
- Give each node its line and endLine (the function's last line).`,
  flow: `Draw the FLOW of one request through this change, as a sequence diagram: the main path it takes, from where it
starts (a user's action in the UI, an HTTP request, a command, a scheduled job) through the code that handles it, its
services and data access, to the database or outside services, and back.
- Nodes are the participants in the order they first act: an actor ("User"), components, functions or classes,
  endpoints, tables, external services.
- steps, in order: from, to, label (the call, "POST /api/orders", "save(order)") and reply: true for a return
  ("201 Created", "Order"). At most thirty steps; the changed code's part of the flow, not every helper.
- Pick the flow that best shows what the change does, and name it in note.
- Edges may stay empty.`,
};

/**
 * The Code view's lenses (explore.mjs): the same four views, around a file or some lines of it rather than a change.
 * `subject` names what is drawn: "this file" or "the selected lines".
 */
export const CODE_LENS_TASK = {
  structure: (subject) => `Draw the STRUCTURE around ${subject}: what contains or extends what.
- Classes (Java, TypeScript, Python, C#, Go structs…): the classes in ${subject}, their superclasses and interfaces, and the classes they hold
  as fields (kind class/interface/enum/record; edges extends, implements, has). Give each class up to eight members as
  written in the code ("charge(Order order)", "status"), the most important first.
- React components: the components in ${subject}, the children each renders (one level down), and its parents: who
  renders it (Grep for "<Name"), then who renders that parent, and so on, until you reach a page or a route (in Next.js
  a page.tsx or layout.tsx: the layouts above it are added for you). Edges go parent → child with kind renders. When a component has more than five parents, take five typical ones and say so in note.
- A file of several small components that build one bigger one (a design-system part like a dialog): draw how they fit
  together, the root component holding the others.`,
  dependencies: (subject) => `Draw the DEPENDENCIES of ${subject}: who imports or uses whom.
- The file's module, what it imports from this codebase (not libraries), and who imports it, one level each way (kind
  module, or class/component when the file is one). When more than eight files import it, take eight typical ones and
  say so in note.
- Calls across repos or services count: a UI module calling an API endpoint is an http edge to an endpoint node
  ("POST /api/orders", file = the code that serves it); a repository reading a table is a query edge to a
  table node (no file).`,
  calls: (subject) => `Draw the CALLS around ${subject}: a call hierarchy centred on its functions and methods.
- Callers: who calls each of them, then who calls those (two levels up).
- Callees: what each calls in this codebase (one level down); skip library and logging calls.
- Nodes are function or method (or endpoint for a method that serves an HTTP route); edges are calls from caller to callee.
- Give each node its line and endLine (the function's last line).`,
  flow: (subject) => `Draw the FLOW of one request through ${subject}, as a sequence diagram: the main path it takes, from
where it starts (a user's action in the UI, an HTTP request, a command, a scheduled job) through the code that handles
it, its services and data access, to the database or outside services, and back.
- Nodes are the participants in the order they first act: an actor ("User"), components, functions or classes,
  endpoints, tables, external services.
- steps, in order: from, to, label (the call, "POST /api/orders", "save(order)") and reply: true for a return
  ("201 Created", "Order"). At most thirty steps; the main path, not every helper.
- Pick the flow that best shows what ${subject} is for, and name it in note.
- Edges may stay empty.`,
};

/** Where each checked-out repo is in the current directory, for a prompt: `api in api/, web at the root`. */
export const layoutLine = (paths) => Object.entries(paths).map(([n, dir]) => (dir ? `${n} in ${dir}/` : `${n} at the root`)).join(', ');

/**
 * The prompt for one diagram: the project, the change, the group with its diff (`diffText`, from digest.mjs), and what
 * to draw. `source`: the checkout ({ paths }).
 */
export function visualPrompt({ d, group, lens, diffText, source, project }) {
  const parts = project ? [`## The project\n\n${project}`] : [];
  parts.push(`## The change\n\n${d.prs.map((p) => `- ${p.repo}#${p.number}: ${p.title}`).join('\n')}`);
  parts.push(`## The code\n\nThe current directory holds the code as these pull requests leave it: ${layoutLine(source.paths)}. Read, Grep and Glob work there; the other repos are not checked out. Every file you name is a path from this directory, as Glob prints it.`);
  parts.push(`## The part being drawn: ${group.title}\n\nWhy: ${group.why || 'not stated'}\nHow: ${group.how || 'not stated'}`);
  parts.push(`## Its diff\n\n${diffText}`);
  parts.push(`## What to draw\n\n${LENS_TASK[lens]}`);
  return parts.join('\n\n');
}

// ---------- checking the model's graph against the code ----------

/**
 * The identifier a node's name stands for: `PaymentService.charge()` → charge, `charge(Order order)` → charge,
 * `Repository<Order>` → Repository, `<Header>` → Header. Argument lists and type arguments go first: their last
 * identifier is a parameter or a type, never the name.
 */
export function identOf(name) {
  let bare = String(name);
  for (let prev = ''; prev !== bare; ) {
    prev = bare;
    bare = bare.replace(/\([^()]*\)/g, ' ').replace(/([\w$])\s*<[^<>]*>/g, '$1 ');
  }
  const pick = (s) => {
    const ids = s.match(/[A-Za-z_$][\w$]*/g) ?? [];
    return ids.filter((x) => !/^(new|async|static|public|private|protected|export|default|function|class|GET|POST|PUT|PATCH|DELETE|api)$/.test(x)).at(-1) ?? ids.at(-1) ?? '';
  };
  return pick(bare) || pick(String(name));
}

/** An endpoint's word: its path's last segment that isn't a parameter (`POST /api/orders/{id}` → orders). */
export const endpointWord = (name) => identOf(String(name).split(/[\s/]+/).filter((x) => x && !/^[{:]/.test(x)).at(-1) ?? '');

export const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const wordRe = (w) => new RegExp(`(^|[^\\w$])${escRe(w)}($|[^\\w$])`);

/** A path from the checkout's root, or null when it leaves it (absolute, `..`) or is empty. */
export function cleanPath(p) {
  const s = String(p ?? '').trim().replace(/^\.\//, '');
  if (!s || s.startsWith('/') || s.includes('\\') || s.includes('\0')) return null;
  const n = path.posix.normalize(s);
  return n === '.' || n.startsWith('..') ? null : n;
}

/**
 * The diff's files by their path in the checkout (`web/src/x.tsx`). `repoPath(github repo)` → its directory
 * ('' for the root repo, undefined when it is not checked out). Each file: { f, touched: [{ hunk, n }] }, the new-side lines each hunk changed (a removal counts
 * at the line after it).
 */
export function diffIndex(files, repoPath) {
  const byPath = new Map();
  for (const f of files) {
    const dir = repoPath(f.repo);
    if (dir == null) continue;
    const touched = [];
    for (const h of f.hunks) {
      let next = h.newStart;
      for (const l of h.lines) {
        if (l.t === '+') touched.push({ hunk: h.id, n: l.n });
        else if (l.t === '-') touched.push({ hunk: h.id, n: next });
        if (l.n != null) next = l.n + 1;
      }
      if (!h.lines.length) touched.push({ hunk: h.id, n: 0 }); // binary, rename: the file as a whole
    }
    byPath.set(dir ? `${dir}/${f.path}` : f.path, { f, touched });
  }
  return byPath;
}

/** The last line of the block a declaration on `line` opens: brackets of every kind counted from there (strings and
 * comments not told apart, so it is an estimate), or `line` when none opens within three lines. Parentheses count so
 * `const Row = ({ r }: Props) => (` reaches its closing `);` rather than stopping at its balanced `{ r }`. */
export function bodyEnd(lines, line) {
  let depth = 0;
  let opened = false;
  for (let i = line - 1; i < lines.length; i++) {
    for (const ch of lines[i]) {
      if (ch === '{' || ch === '(' || ch === '[') { depth++; opened = true; } else if (ch === '}' || ch === ')' || ch === ']') depth--;
    }
    if (opened && depth <= 0) return i + 1;
    if (!opened && i >= line + 1) return line;
  }
  return opened ? lines.length : line;
}

/** The first line of a declaration's doc comment and annotations directly above `line`. */
export function headStart(lines, line) {
  let i = line - 1;
  while (i > 0 && /^\s*(\/\*\*?|\*|\/\/|@)/.test(lines[i - 1])) i--;
  return i + 1;
}

/** The line nearest `want` (1-based) on which `re` matches, or 0. */
export function findLine(lines, re, want) {
  let best = 0;
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i]) && (!best || Math.abs(i + 1 - want) < Math.abs(best - want))) best = i + 1;
  return best;
}

/** How the code names a node: a table in any case (SQL), a module by its file name (an import), else its identifier. */
const nameRe = (n) => (n.kind === 'table' ? new RegExp(escRe(n.word), 'i') : wordRe(n.kind === 'module' && n.file ? path.posix.basename(n.file).replace(/\.[^.]+$/, '') : n.word));

/**
 * One node of the model's checked against the code, or null to drop it: where it is declared (a wrong line is moved
 * to the nearest one naming it), how far it reaches, and what the diff changed in it. `code(path)` → { t, lines } or null.
 */
function placeNode(raw, node, { code, exists, index }) {
  const { kind } = node;
  const file = raw.file ? cleanPath(raw.file) : null;
  if (!file) return NO_FILE.has(kind) ? Object.assign(node, { inferred: true }) : null;
  if (raw.removed) {
    // gone at the head: it must be named on a line the diff removes from that file
    const re = wordRe(node.word);
    const hunk = index.get(file)?.f.hunks.find((h) => h.lines.some((l) => l.t === '-' && re.test(l.s)));
    return hunk ? Object.assign(node, { file, state: 'removed', hunks: [hunk.id] }) : null;
  }
  if (kind === 'package') return exists(file) ? Object.assign(node, { file, line: 0, endLine: 0 }) : null;
  const c = code(file);
  if (!c) return null;
  node.file = file;
  const re = nameRe(node);
  const want = Number(raw.line) || 1;
  // a module is its whole file; a table may be named only in SQL text, so its line is a best guess
  const line = kind === 'module' ? 1 : findLine(c.lines, re, want) || (kind === 'table' && re.test(c.t) ? 1 : 0);
  if (!line) return null;
  // the model's end moves with its start when the start was off; an end that then falls before it is not believed
  const shift = Number.isInteger(raw.line) ? line - raw.line : 0;
  const given = Number.isInteger(raw.endLine) && raw.endLine + shift > line && raw.endLine + shift <= c.lines.length ? raw.endLine + shift : 0;
  const whole = WHOLE_FILE.has(kind);
  // its doc comment and annotations count as part of it: a changed Javadoc changes the class
  Object.assign(node, { line, start: whole ? 1 : headStart(c.lines, line), endLine: whole ? c.lines.length : given || bodyEnd(c.lines, line) });
  if (CLASSY.has(kind) && Array.isArray(raw.members)) node.members = raw.members.map((m) => str(m, 70)).filter((m) => identOf(m) && wordRe(identOf(m)).test(c.t)).slice(0, MAX_MEMBERS);
  markChanged(node, index);
  return node;
}

/**
 * The model's graph made safe to draw. `read(path)` → the file's text at the PRs' heads, or null. `index`: diffIndex.
 * Nodes whose file is missing or doesn't name them are dropped (a removed node must be named on a removed line);
 * edges are kept when both ends are, solid when the source's code names the target, else marked inferred.
 * Returns { nodes, edges, steps, note, dropped: { nodes, edges } }.
 */
export function verifyGraph(out, { lens, read, exists = () => false, index }) {
  const files = new Map(); // path → { t, lines } or null: each file read and split once
  const code = (p) => {
    if (!files.has(p)) {
      const t = read(p);
      files.set(p, t == null ? null : { t, lines: t.split('\n') });
    }
    return files.get(p);
  };
  const nodes = [];
  const byModelId = new Map();
  let droppedNodes = 0;
  for (const raw of (Array.isArray(out?.nodes) ? out.nodes : []).slice(0, MAX_NODES * 2)) {
    if (nodes.length >= MAX_NODES) break;
    const kind = NODE_KINDS.includes(raw?.kind) ? raw.kind : null;
    const name = str(raw?.name, 80);
    const mid = str(raw?.id, 100);
    const word = kind === 'endpoint' ? endpointWord(name) : identOf(name);
    const node = kind && name && mid && word && !byModelId.has(mid) ? placeNode(raw, { id: `n${nodes.length + 1}`, kind, name, word, state: null, hunks: [], inferred: false }, { code, exists, index }) : null;
    if (!node) {
      droppedNodes++;
      continue;
    }
    byModelId.set(mid, node);
    nodes.push(node);
  }

  // does `a`'s code name `b`? Within a's lines when its extent is known, else anywhere in its file
  const scopes = new Map();
  const names = (a, b) => {
    if (!a.file || a.state === 'removed') return false;
    if (!scopes.has(a)) {
      const c = code(a.file);
      scopes.set(a, !c ? null : a.endLine > a.line && !WHOLE_FILE.has(a.kind) ? c.lines.slice(a.line - 1, a.endLine).join('\n') : c.t);
    }
    const scope = scopes.get(a);
    return scope != null && nameRe(b).test(scope);
  };

  const seen = new Set();
  const edges = [];
  let droppedEdges = 0;
  for (const e of Array.isArray(out?.edges) ? out.edges : []) {
    const a = byModelId.get(e?.from);
    const b = byModelId.get(e?.to);
    const kind = MODEL_EDGES.includes(e?.kind) ? e.kind : null;
    const k = `${a?.id}>${b?.id}>${kind}`;
    if (!a || !b || a === b || !kind || seen.has(k) || edges.length >= MAX_EDGES) {
      droppedEdges++;
      continue;
    }
    seen.add(k);
    edges.push({ from: a.id, to: b.id, kind, label: str(e.label, 60), inferred: !names(a, b) });
  }

  const steps = [];
  if (lens === 'flow') {
    for (const s of Array.isArray(out?.steps) ? out.steps : []) {
      const a = byModelId.get(s?.from);
      const b = byModelId.get(s?.to);
      if (!a || !b || steps.length >= MAX_STEPS) continue;
      const reply = !!s.reply;
      steps.push({ from: a.id, to: b.id, label: str(s.label, 80), reply, inferred: !reply && a !== b && !names(a, b) });
    }
  }
  return { nodes, edges, steps, note: str(out?.note, 400), dropped: { nodes: droppedNodes, edges: droppedEdges } };
}

/** Sets node.state (added / modified) and node.hunks from the diff: the lines it spans (a layout: its whole file). */
function markChanged(node, index) {
  const at = index.get(node.file);
  if (!at) return;
  // a whole-file node takes every touched line: a removal at the end of its file counts at the line after its last
  const span = (n) => n === 0 || WHOLE_FILE.has(node.kind) || (n >= (node.start ?? node.line) && n <= node.endLine);
  const hit = at.touched.filter((x) => span(x.n));
  if (!hit.length) return;
  node.hunks = [...new Set(hit.map((x) => x.hunk))];
  node.state = at.f.status === 'added' ? 'added' : 'modified';
}

/**
 * The model's graph, checked and drawn: verifyGraph, the layouts above a structure, the Mermaid text, and the record
 * the views keep, each string redacted on its own (in JSON a secret with a quote or a backslash is escaped, and
 * wouldn't match). `mark(graph)` may set what to set apart before it is drawn. Throws when nothing could be found.
 */
export function drawGraph(out, { lens, read, exists, index, paths = {}, redact = (s) => s, mark = () => {} }) {
  let graph = verifyGraph(out, { lens, read, exists, index });
  if (lens === 'structure') graph = addLayouts(graph, { read, exists, index });
  if (!graph.nodes.length) throw new Error('nothing the model named could be found in the code: try again');
  mark(graph);
  const m = toMermaid(graph, lens, paths);
  const rec = { lens, at: Date.now(), kind: m.kind, mermaid: m.text, nodes: graph.nodes.map(({ word, ...n }) => n), inferred: [...graph.edges, ...graph.steps].filter((e) => e.inferred).length, dropped: graph.dropped, note: graph.note };
  return JSON.parse(JSON.stringify(rec), (k, v) => (typeof v === 'string' ? redact(v) : v));
}

// ---------- Next.js layouts ----------

const APP_DIR = /^(.*?(?:^|\/)app)\/(.+)$/; // web/src/app/(shop)/page.tsx → web/src/app, (shop)/page.tsx
const ROUTE_FILE = /(^|\/)(page|layout)\.[jt]sx?$/;
const LAYOUT_NAMES = ['layout.tsx', 'layout.jsx', 'layout.ts', 'layout.js'];

/**
 * The structure view's Next.js layouts: for every page or layout node, the layout.* files in the app directories
 * above it, from the root layout down, as layout nodes with wraps edges (outer → inner → the page). Read from the
 * file tree, so they are never inferred. `exists(path)`, `read(path)`: the checkout.
 */
export function addLayouts(g, { exists, read, index }) {
  const byFile = new Map(g.nodes.filter((n) => n.file && n.state !== 'removed').map((n) => [n.file, n]));
  const edgeKeys = new Set(g.edges.map((e) => `${e.from}>${e.to}>${e.kind}`));
  let added = 0;
  for (const leaf of [...g.nodes]) {
    if (!leaf.file || leaf.state === 'removed' || !ROUTE_FILE.test(leaf.file)) continue;
    const m = leaf.file.match(APP_DIR);
    if (!m) continue;
    const [, appDir, rel] = m;
    const dirs = rel.split('/').slice(0, -1);
    const chain = [];
    for (let i = 0; i <= dirs.length; i++) {
      const dir = [appDir, ...dirs.slice(0, i)].join('/');
      const name = LAYOUT_NAMES.map((n) => `${dir}/${n}`).find(exists);
      if (name && name !== leaf.file) chain.push(name);
    }
    let outer = null;
    for (const file of chain) {
      let n = byFile.get(file);
      if (!n) {
        if (added >= MAX_LAYOUTS || g.nodes.length >= MAX_NODES + MAX_LAYOUTS) break;
        const t = read(file) ?? '';
        const fn = t.match(/export\s+default\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/)?.[1];
        const where = file.slice(appDir.length + 1);
        n = { id: `n${g.nodes.length + 1}`, kind: 'layout', name: fn ?? where, word: fn ?? 'layout', file, line: 1, endLine: t.split('\n').length, state: null, hunks: [], inferred: false };
        markChanged(n, index);
        g.nodes.push(n);
        byFile.set(file, n);
        added++;
      }
      if (outer) link(g, edgeKeys, outer, n);
      outer = n;
    }
    if (outer) link(g, edgeKeys, outer, leaf);
  }
  return g;
}

function link(g, keys, a, b) {
  const k = `${a.id}>${b.id}>wraps`;
  if (keys.has(k)) return;
  keys.add(k);
  g.edges.push({ from: a.id, to: b.id, kind: 'wraps', label: '', inferred: false });
}

// ---------- Mermaid ----------

/**
 * Text safe inside any Mermaid label: letters, digits and plain punctuation; quotes, brackets that end a shape,
 * `#` and `;` (entities, statement ends), `|`, backticks and HTML go. `<` and `>` become ‹ ›, so generics still read.
 */
export function safe(s, n = 80) {
  return String(s ?? '')
    .replace(/</g, '‹')
    .replace(/>/g, '›')
    .replace(/[^\p{L}\p{N} _.,:()/+\-'@*?!=[\]‹›$…]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n);
}

const SHAPE = {
  function: ['("', '")'], method: ['("', '")'], hook: ['("', '")'],
  module: ['[["', '"]]'], package: ['[["', '"]]'],
  table: ['[("', '")]'], external: ['{{"', '"}}'], actor: ['(["', '"])'],
  endpoint: ['[/"', '"/]'],
};
const ARROW = { extends: '<|--', implements: '<|..', has: '*--' };
const STATE_WORD = { added: 'new', modified: 'changed', removed: 'removed' };

/** Where a node lives, short: `web/…/layout/top-bar.tsx:12`; a Next.js route file by its route: `web/…/[locale]/(shop)/page.tsx`. */
function where(n, paths) {
  if (!n.file) return '';
  const repo = repoOf(n.file, paths);
  const dir = repo ? paths[repo] : '';
  const parts = (dir ? n.file.slice(dir.length + 1) : n.file).split('/');
  const app = parts.indexOf('app');
  const tail = app >= 0 && ROUTE_FILE.test(n.file) ? parts.slice(app + 1) : parts.slice(-2);
  return `${repo ? `${repo}/` : ''}${parts.length > tail.length ? '…/' : ''}${tail.join('/')}${n.line && !WHOLE_FILE.has(n.kind) ? `:${n.line}` : ''}`;
}

/**
 * The repo a path in the checkout is in: the one whose folder holds it (the deepest, as repos may nest in the root),
 * else the root repo (folder ''), else null. `paths`: { repo name: folder }.
 */
export function repoOf(file, paths) {
  if (!file) return null;
  let best = null;
  for (const [name, dir] of Object.entries(paths)) {
    if (dir ? file.startsWith(`${dir}/`) && (best == null || dir.length > paths[best].length) : best == null) best = name;
  }
  return best;
}

/**
 * The class statements of a flowchart (`class`) or class diagram (`cssClass`): each node's own `nid<id>`, the dashboard's
 * handle on it in the SVG, and its state (added / modified / removed, inferred), which the dashboard's theme colours.
 */
function classLines(g, line) {
  const byClass = new Map();
  const add = (cls, id) => byClass.set(cls, [...(byClass.get(cls) ?? []), id]);
  for (const n of g.nodes) {
    add(`nid${n.id}`, n.id); // no hyphen: a class diagram's cssClass refuses one
    if (n.state) add(n.state, n.id);
    if (n.inferred) add('inferred', n.id);
  }
  return [...byClass].map(([cls, ids]) => `  ${line(ids.join(','), cls)}`);
}

/** The diagram as Mermaid text, and its kind: classDiagram, flowchart or sequenceDiagram. */
export function toMermaid(g, lens, paths = {}) {
  if (lens === 'flow' && g.steps.length) return { kind: 'sequence', text: sequence(g) };
  const classy = g.nodes.filter((n) => CLASSY.has(n.kind)).length;
  if (lens === 'structure' && classy && classy >= g.nodes.length / 2 && !g.nodes.some((n) => ['component', 'page', 'layout'].includes(n.kind))) return { kind: 'class', text: classDiagram(g) };
  return { kind: 'flowchart', text: flowchart(g, lens === 'structure' || lens === 'flow' ? 'TB' : 'LR', paths) };
}

function flowchart(g, dir, paths) {
  const out = [`flowchart ${dir}`];
  const label = (n) => {
    const sub = [STATE_WORD[n.state], n.kind, where(n, paths)].filter(Boolean).map((x) => safe(x, 60)).join(' · ');
    return `${safe(n.name)}<br/><small>${sub}</small>`;
  };
  const shape = (n) => {
    const [a, b] = SHAPE[n.kind] ?? ['["', '"]'];
    return `${n.id}${a}${label(n)}${b}`;
  };
  const groups = new Map();
  for (const n of g.nodes) {
    const r = repoOf(n.file, paths);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(n);
  }
  let s = 0;
  for (const [repo, ns] of groups) {
    if (repo && groups.size > 1) {
      out.push(`  subgraph s${++s}["${safe(repo)}"]`, ...ns.map((n) => `    ${shape(n)}`), '  end');
    } else out.push(...ns.map((n) => `  ${shape(n)}`));
  }
  for (const e of g.edges) {
    const text = safe(e.label || (e.kind === 'wraps' ? '' : e.kind), 40);
    const arrow = e.inferred ? '-.->' : e.kind === 'wraps' ? '==>' : '-->';
    out.push(`  ${e.from} ${arrow}${text ? `|"${text}${e.inferred ? ' ?' : ''}"|` : ''} ${e.to}`);
  }
  out.push(...classLines(g, (ids, cls) => `class ${ids} ${cls}`));
  return out.join('\n');
}

function classDiagram(g) {
  const out = ['classDiagram', '  direction BT'];
  for (const n of g.nodes) {
    const tag = n.kind === 'interface' ? '<<interface>>' : n.kind === 'enum' ? '<<enumeration>>' : n.kind === 'record' ? '<<record>>' : '';
    const members = (n.members ?? []).map((m) => `    ${safe(m, 70).replace(/[:[\]$*]/g, ' ').replace(/\s+/g, ' ').trim()}`).filter((m) => m.trim());
    out.push(`  class ${n.id}["${safe(n.name, 60)}"] {`, ...(tag ? [`    ${tag}`] : []), ...members, '  }');
  }
  for (const e of g.edges) {
    const text = safe(e.label || (ARROW[e.kind] ? '' : e.kind), 40).replace(/:/g, ' ');
    // inheritance reads child → parent upwards; the arrowhead sits at the parent
    if (e.kind === 'extends' || e.kind === 'implements') out.push(`  ${e.to} ${ARROW[e.kind]} ${e.from}${text ? ` : ${text}` : ''}`);
    else out.push(`  ${e.from} ${ARROW[e.kind] ?? (e.inferred ? '..>' : '-->')} ${e.to}${text ? ` : ${text}${e.inferred ? ' ?' : ''}` : ''}`);
  }
  out.push(...classLines(g, (ids, cls) => `cssClass "${ids}" ${cls}`));
  return out.join('\n');
}

function sequence(g) {
  const used = new Set(g.steps.flatMap((s) => [s.from, s.to]));
  const out = ['sequenceDiagram'];
  for (const n of g.nodes.filter((x) => used.has(x.id))) {
    const mark = STATE_WORD[n.state] ? ` (${STATE_WORD[n.state]})` : '';
    out.push(`  ${n.kind === 'actor' ? 'actor' : 'participant'} ${n.id} as ${safe(n.name, 50)}${mark}`);
  }
  for (const s of g.steps) {
    const arrow = s.reply ? '-->>' : '->>';
    out.push(`  ${s.from}${arrow}${s.to}: ${safe(s.label, 80) || ' '}${s.inferred ? ' ?' : ''}`);
  }
  return out.join('\n');
}

// ---------- the digest's suggestion ----------

/** A group's view when the digest named none: React → structure, a REST resource → flow, Java logic → calls. */
export function suggestLens(group, fileOf) {
  if (LENSES.includes(group.lens)) return group.lens;
  if (group.kind === 'config' || group.kind === 'docs') return 'dependencies';
  // the files' own views, by path alone (Java without its text: calls), the first of flow, structure, calls that any has
  const views = new Set(group.hunks.map((id) => suggestFileLens(fileOf(id)?.path ?? '')));
  return ['flow', 'structure', 'calls'].find((l) => views.has(l)) ?? 'dependencies';
}

/**
 * The Code view's first view of a file: a REST resource or an API route → flow, React or a Java type (an entity, an
 * interface, a class that extends one) → structure, other Java → calls, anything else → dependencies.
 */
export function suggestFileLens(file, text = '') {
  if (/(Resource|Controller)\.java$|\/api\/.*route\.[jt]s$/.test(file)) return 'flow';
  if (/\.(tsx|jsx)$/.test(file)) return 'structure';
  if (/\.java$/.test(file)) return /@(Entity|Embeddable|MappedSuperclass)\b|^\s*(public\s+)?(interface|enum|record)\s|\bclass\s+\w+(<[^>]*>)?\s+(extends|implements)\b/m.test(text) ? 'structure' : 'calls';
  return 'dependencies';
}
