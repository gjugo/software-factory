// The diff digest: a pull request (or all of an issue's pull requests) parsed into hunks, the noise sorted out in code,
// and one headless Claude call that groups the rest and says what, how and why. The model only groups and explains;
// this module owns completeness: every hunk ends up in exactly one group, whatever the model returns.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { refOf, same } from './family.mjs';
import { modelArgs } from './models.mjs';
import { fenced, parseReport, run, str, writeJsonAtomic } from './util.mjs';
import { diffIndex, drawGraph, layoutLine, LENSES, suggestLens, VISUAL_SCHEMA, visualPrompt } from './visual.mjs';

export const DIGEST_VERSION = 1;
const KEY_HUNKS = 3;
const MAX_BODY = 4000;
const KINDS = ['feature', 'fix', 'refactor', 'test', 'config', 'docs'];
const RISKS = ['low', 'medium', 'high'];

/** Repo key used in hunk ids: the repo's name, without its owner (owner/web → web). */
export const repoKey = (repo) => String(repo).split('/').pop().replace(/[^\w.-]/g, '');

// ---------- parsing ----------

const unquote = (p) => (p.startsWith('"') && p.endsWith('"') ? p.slice(1, -1).replace(/\\(.)/g, '$1') : p);
const stripPrefix = (p) => (p === '/dev/null' ? null : unquote(p).replace(/^[ab]\//, ''));

/**
 * A unified diff (git format, as `gh pr diff` prints it) as files and hunks. Each hunk gets an id `<repo>:H<n>`,
 * numbered through the repo's diff. A file without text hunks (binary, a pure rename, a mode change) gets one empty
 * hunk, so it can be grouped like any other change.
 */
export function parseDiff(text, repo) {
  const key = repoKey(repo);
  const files = [];
  let file = null;
  let hunk = null;
  let n = 0;
  let o = 0; // the next old / new line number
  let nn = 0;
  let remO = 0; // lines of the current hunk still to come, per side
  let remN = 0;
  const endFile = () => {
    if (file && !file.hunks.length) file.hunks.push({ id: `${key}:H${++n}`, header: '', oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, lines: [] });
  };
  for (const line of String(text ?? '').split('\n')) {
    const inHunk = hunk && (remO > 0 || remN > 0);
    if (inHunk) {
      const t = line[0];
      if (t === '+') {
        hunk.lines.push({ t, s: line.slice(1), n: nn++ });
        file.additions++;
        remN--;
        continue;
      }
      if (t === '-') {
        hunk.lines.push({ t, s: line.slice(1), o: o++ });
        file.deletions++;
        remO--;
        continue;
      }
      if (t === ' ' || line === '') {
        hunk.lines.push({ t: ' ', s: line.slice(1), o: o++, n: nn++ });
        remO--;
        remN--;
        continue;
      }
    }
    if (line.startsWith('\\')) {
      const last = hunk?.lines.at(-1);
      if (last) last.noEol = true;
      continue;
    }
    if (line.startsWith('diff --git ')) {
      endFile();
      const m = line.match(/^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/);
      file = { repo, path: m ? m[2] : line.slice(11), oldPath: m ? m[1] : null, status: 'modified', binary: false, additions: 0, deletions: 0, hunks: [] };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    const h = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/);
    if (h) {
      hunk = { id: `${key}:H${++n}`, header: h[5] ?? '', oldStart: +h[1], oldLines: h[2] === undefined ? 1 : +h[2], newStart: +h[3], newLines: h[4] === undefined ? 1 : +h[4], lines: [] };
      file.hunks.push(hunk);
      [o, nn, remO, remN] = [hunk.oldStart, hunk.newStart, hunk.oldLines, hunk.newLines];
      continue;
    }
    if (hunk) continue; // a file's header lines come before its first hunk
    if (line.startsWith('new file mode')) file.status = 'added';
    else if (line.startsWith('deleted file mode')) file.status = 'deleted';
    else if (line.startsWith('rename from ')) [file.status, file.oldPath] = ['renamed', unquote(line.slice(12))];
    else if (line.startsWith('rename to ')) file.path = unquote(line.slice(10));
    else if (line.startsWith('Binary files ') || line === 'GIT binary patch') file.binary = true;
    else if (line.startsWith('--- ')) file.oldPath = stripPrefix(line.slice(4)) ?? file.oldPath;
    else if (line.startsWith('+++ ')) file.path = stripPrefix(line.slice(4)) ?? file.path;
  }
  endFile();
  return files;
}

// ---------- noise ----------

const LOCKFILE = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|npm-shrinkwrap\.json|Cargo\.lock|poetry\.lock|Gemfile\.lock|composer\.lock|go\.sum)$/;
const GENERATED = /(^|\/)(__snapshots__\/|dist\/|build\/|\.next\/|generated\/|target\/)|\.(snap|min\.js|min\.css|map)$/;

/** Why a whole file is noise, or null. */
export function fileNoise(file) {
  if (LOCKFILE.test(file.path)) return 'lockfile';
  if (GENERATED.test(file.path)) return 'generated';
  if (file.binary) return 'binary';
  return null;
}

const squash = (s) => s.replace(/\s+/g, '');
/** A hunk whose removed and added text differ only in whitespace. */
export function whitespaceOnly(hunk) {
  const del = hunk.lines.filter((l) => l.t === '-');
  const add = hunk.lines.filter((l) => l.t === '+');
  if (!del.length && !add.length) return false;
  return del.map((l) => squash(l.s)).join('') === add.map((l) => squash(l.s)).join('');
}

const significant = (s) => (s.match(/[A-Za-z0-9]/g) ?? []).length >= 4;
const MIN_MOVED_RUN = 3;

/**
 * Marks moved lines (`m: true`): an added line whose text (trimmed) was removed in another hunk, or a removed line
 * added in another hunk, inside a run of at least 3 such significant lines. Returns the ids of hunks whose every
 * significant changed line moved: those are pure moves.
 */
export function markMoves(hunks) {
  const seen = { '+': new Map(), '-': new Map() }; // text → Set of hunk ids it appears in, per side
  for (const h of hunks) {
    for (const l of h.lines) {
      if (l.t === ' ' || !significant(l.s)) continue;
      const k = l.s.trim();
      if (!seen[l.t].has(k)) seen[l.t].set(k, new Set());
      seen[l.t].get(k).add(h.id);
    }
  }
  const pure = new Set();
  for (const h of hunks) {
    const opposite = (l) => {
      const ids = seen[l.t === '+' ? '-' : '+'].get(l.s.trim());
      return !!ids && [...ids].some((id) => id !== h.id);
    };
    // runs of consecutive changed lines on one side, blank and trivial lines carried along
    let run = [];
    const flush = () => {
      const sig = run.filter((l) => significant(l.s));
      if (sig.length >= MIN_MOVED_RUN && sig.every(opposite)) for (const l of run) l.m = true;
      run = [];
    };
    for (const l of h.lines) {
      if (l.t === ' ' || (run.length && run[0].t !== l.t)) flush();
      if (l.t !== ' ') run.push(l);
    }
    flush();
    const changed = h.lines.filter((l) => l.t !== ' ' && significant(l.s));
    if (changed.length >= MIN_MOVED_RUN && changed.every((l) => l.m)) pure.add(h.id);
  }
  return pure;
}

// Files where indentation is meaning (YAML nesting, Python blocks, Makefile recipes): a reindented or re-placed line
// there is a real change, so neither whitespace-only nor moved applies.
const INDENTED = /(\.(ya?ml|py|mk)|(^|\/)(Makefile|GNUmakefile))$/;
export const indentSignificant = (file) => INDENTED.test(file.path);

/** Sorts every hunk into noise ({ category, hunks }) or the rest, which the model groups. */
export function classify(files) {
  const moved = markMoves(files.filter((f) => !fileNoise(f) && !indentSignificant(f)).flatMap((f) => f.hunks));
  const noise = { lockfile: [], generated: [], binary: [], moved: [], whitespace: [] };
  const rest = [];
  for (const f of files) {
    const why = fileNoise(f);
    for (const h of f.hunks) {
      if (why) noise[why].push(h.id);
      else if (moved.has(h.id)) noise.moved.push(h.id);
      else if (!indentSignificant(f) && whitespaceOnly(h)) noise.whitespace.push(h.id);
      else rest.push(h.id);
    }
  }
  return { noise: Object.entries(noise).filter(([, ids]) => ids.length).map(([category, hunks]) => ({ category, hunks })), rest };
}

// ---------- the prompt ----------

const statusWord = (f) => (f.status === 'renamed' ? `renamed from ${f.oldPath}` : f.status);
const hunkText = (h) => [`[${h.id}] @@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@ ${h.header}`.trimEnd(), ...h.lines.map((l) => `${l.t}${l.s}`)].join('\n');
const hunkStub = (h) => `[${h.id}] @@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@ ${h.header} (+${h.lines.filter((l) => l.t === '+').length} −${h.lines.filter((l) => l.t === '-').length}, not shown)`.trimEnd();

/**
 * The diff as the model reads it: the hunks it groups, in full while they fit in `maxChars`. Over that, the biggest
 * files lose their hunks after the first two (shown as one-line stubs), then every file does.
 */
export function diffForModel(files, restIds, maxChars) {
  const rest = new Set(restIds);
  const shown = files.map((f) => ({ f, hunks: f.hunks.filter((h) => rest.has(h.id)) })).filter((x) => x.hunks.length);
  const render = (keep) =>
    shown
      .map(({ f, hunks }) => [`### ${f.repo}: ${f.path} (${statusWord(f)}, +${f.additions} −${f.deletions})`, ...hunks.map((h, i) => (i < keep(f) ? hunkText(h) : hunkStub(h)))].join('\n'))
      .join('\n\n');
  let text = render(() => Infinity);
  if (text.length <= maxChars) return { text, truncated: false };
  const bySize = [...shown].sort((a, b) => b.f.additions + b.f.deletions - (a.f.additions + a.f.deletions)).map((x) => x.f);
  const cut = new Set();
  for (const f of bySize) {
    cut.add(f);
    text = render((x) => (cut.has(x) ? 2 : Infinity));
    if (text.length <= maxChars) return { text, truncated: true };
  }
  return { text: render(() => 0).slice(0, maxChars), truncated: true };
}

const cutBody = (s) => {
  const t = String(s ?? '').trim();
  return t.length > MAX_BODY ? `${t.slice(0, MAX_BODY)}\n…(cut)` : t;
};

/** Each hunk id of these files → its file. */
export const fileByHunk = (files) => new Map(files.flatMap((f) => f.hunks.map((h) => [h.id, f])));

/** Every hunk id of these files. */
const hunkIds = (files) => files.flatMap((f) => f.hunks.map((h) => h.id));

/**
 * The task: what the change was for, then the diff. `context`: { project, issue, plan, devSummary, assumptions,
 * decisions }. `childFiles`: the diffs of a parent PR's children, shown for the story only (their hunks are never
 * grouped).
 */
export function digestPrompt({ prs, files, rest, noise, childFiles = [], context = {}, maxChars }) {
  const { text, truncated } = diffForModel(files, rest, maxChars);
  const byId = fileByHunk(files);
  const parts = [];
  if (context.project) parts.push(`## The project\n\n${context.project}`);
  if (context.issue) parts.push(`## The issue: #${context.issue.number} ${context.issue.title}\n\n${cutBody(context.issue.body) || '(no description)'}`);
  if (context.plan) parts.push(`## The approved plan\n\n${cutBody(context.plan)}`);
  if (context.devSummary) parts.push(`## The developer's summary\n\n${context.devSummary}`);
  if (context.decisions?.length) parts.push(`## The developer's decisions\n\n${context.decisions.map((d) => `- ${d.what}: ${d.why}`).join('\n')}`);
  if (context.assumptions?.length) parts.push(`## The developer's assumptions\n\n${context.assumptions.map((a) => `- ${a}`).join('\n')}`);
  parts.push(`## The pull requests\n\n${prs.map((p) => `### ${p.repo}#${p.number}: ${p.title}\n\n${cutBody(p.body) || '(no description)'}`).join('\n\n')}`);
  if (noise.length) {
    const lines = noise.flatMap((g) => g.hunks.map((id) => `- [${id}] ${byId.get(id)?.repo}: ${byId.get(id)?.path} (${g.category})`));
    parts.push(`## Already sorted as noise (do not group these)\n\n${[...new Set(lines)].join('\n')}`);
  }
  if (childFiles.length) {
    const child = diffForModel(childFiles, hunkIds(childFiles), Math.round(maxChars * 0.4));
    parts.push(`## The other pull requests' diffs (for the story and their cards only: do not group these hunks)${child.truncated ? ' (large: some hunks are one-line stubs)' : ''}\n\n${child.text}`);
  }
  if (prs.length > 1) parts.push(`## The story\n\nThere are ${prs.length} pull requests: also return prs (one card per pull request, named exactly as ${prs.map(refOf).join(', ')}) and story (the steps in the order the work had to land).`);
  parts.push(`## The diff to group${truncated ? ' (large: some hunks are shown as one-line stubs; group them by their file and header)' : ''}\n\n${text || '(nothing left to group)'}`);
  return parts.join('\n\n');
}

/** The JSON the model must return (also passed to `claude --json-schema`). */
export const DIGEST_SCHEMA = {
  type: 'object',
  required: ['overview', 'groups'],
  properties: {
    overview: { type: 'object', required: ['what', 'why', 'how'], properties: { what: { type: 'string' }, why: { type: 'string' }, how: { type: 'string' } } },
    groups: {
      type: 'array',
      items: {
        type: 'object',
        required: ['title', 'kind', 'risk', 'why', 'how', 'hunks'],
        properties: {
          title: { type: 'string' },
          kind: { enum: KINDS },
          risk: { enum: RISKS },
          why: { type: 'string' },
          how: { type: 'string' },
          hunks: { type: 'array', items: { type: 'string' } },
          keyHunks: { type: 'array', items: { type: 'string' } },
          lens: { enum: LENSES },
          notes: { type: 'array', items: { type: 'object', required: ['hunk', 'note'], properties: { hunk: { type: 'string' }, note: { type: 'string' } } } },
        },
      },
    },
    lookClosely: { type: 'array', items: { type: 'object', required: ['hunk', 'reason'], properties: { hunk: { type: 'string' }, reason: { type: 'string' } } } },
  },
};

const MAX_STEPS = 6;
/** With several pull requests: a card per PR (what, why) and the story, the steps in the order the work landed. */
export const FAMILY_SCHEMA = {
  ...DIGEST_SCHEMA,
  required: [...DIGEST_SCHEMA.required, 'prs', 'story'],
  properties: {
    ...DIGEST_SCHEMA.properties,
    prs: { type: 'array', items: { type: 'object', required: ['pr', 'what', 'why'], properties: { pr: { type: 'string' }, what: { type: 'string' }, why: { type: 'string' } } } },
    story: { type: 'array', items: { type: 'object', required: ['prs', 'text'], properties: { prs: { type: 'array', items: { type: 'string' } }, text: { type: 'string' } } } },
  },
};

// ---------- questions about a group ----------

/** The question *Explain more simply* sends. Asked again, the thread above it makes the next answer simpler still. */
export const SIMPLER = 'Explain this change more simply: plain words, no jargon, short sentences, for someone who has never seen this code. Start with what it changes for the person using the app, then how, in at most five sentences.';
export const MAX_QUESTION = 2000;
export const MAX_SELECTION = 8000; // characters of code selected in the view to ask about
const THREAD_KEPT = 20; // exchanges per group kept on disk
const THREAD_SHOWN = 8; // and shown to the model as the conversation so far

/**
 * The prompt for one question about a group: what the change is, the group's summary and its hunks in full, the
 * conversation so far, then the question. `hunk`: the id the question is about, when asked from one hunk; `selection`:
 * the lines picked in the view ({ hunk, text, from, to, side, part }), when asked about those.
 */
export function askPrompt({ d, group, thread = [], question, hunk, selection, source, project, maxChars = 60_000 }) {
  const parts = project ? [`## The project\n\n${project}`] : [];
  parts.push(`## The change\n\n${d.prs.map((p) => `- ${p.repo}#${p.number}: ${p.title}`).join('\n')}`);
  parts.push(source?.repos?.length
    ? `## The code\n\nThe current directory holds the code as these pull requests leave it: ${layoutLine(source.paths)}. Read, Grep and Glob work there; the other repos are not checked out.`
    : `## The code\n\nOnly the diff below is available this time${source?.error ? ` (checking out the code failed: ${source.error})` : ''}.`);
  const o = d.overview ?? {};
  if (o.what || o.why || o.how) parts.push(`What: ${o.what}\nWhy: ${o.why}\nHow: ${o.how}`);
  parts.push(`## The part being reviewed: ${group.title}\n\nWhy: ${group.why || 'not stated'}\nHow: ${group.how || 'not stated'}`);
  parts.push(`## Its diff\n\n${diffForModel(allFiles(d), group.hunks, maxChars).text}`);
  const past = thread.filter((x) => x.a).slice(-THREAD_SHOWN);
  const about = (x) => (x.sel ? ` (about selected code in [${x.sel.hunk}]${lineSpan(x.sel)})` : x.hunk ? ` (about [${x.hunk}])` : '');
  if (past.length) parts.push(`## The conversation so far\n\n${past.map((x) => `Q${about(x)}: ${x.q}\nA: ${x.a}`).join('\n\n')}`);
  if (selection) parts.push(selectionPart(d, selection));
  parts.push(`## The question${selection ? ' (about the selected code)' : hunk ? ` (about hunk [${hunk}])` : ''}\n\n${question}`);
  return parts.join('\n\n');
}

/** The digest's files and its children's (a parent PR's story keeps theirs apart: they are not grouped). */
const allFiles = (d) => (d.childFiles?.length ? [...d.files, ...d.childFiles] : d.files);

/** The whole change, asked about from the story: every hunk of every pull request. */
export const wholeGroup = (d) => ({ id: 'all', title: 'The whole change, across its pull requests', why: d.overview?.why ?? '', how: d.overview?.how ?? '', hunks: hunkIds(allFiles(d)), lens: d.wholeLens });

/** `, lines 3–5` (or `, line 3`) for a selection with line numbers; nothing without. */
export const lineSpan = (s) => (!s.from ? '' : s.to > s.from ? `, lines ${s.from}–${s.to}` : `, line ${s.from}`);

/** The code picked in the view, fenced so that backticks in it can't end the block early. */
function selectionPart(d, s) {
  const f = d.files.find((x) => x.hunks.some((h) => h.id === s.hunk));
  const where = `${f ? `${f.repo} ${f.path}` : `hunk [${s.hunk}]`}${s.from ? `${lineSpan(s)} ${s.side === 'old' ? 'before' : 'after'} the change` : ''}`;
  const part = s.part ? `\n\nWithin it, specifically: ${JSON.stringify(s.part)}` : '';
  return `## The selected code\n\nThe question is about this code, selected in ${where} (hunk [${s.hunk}]; a leading + is an added line, - a removed one):\n\n${fenced(s.text)}${part}`;
}

/** A selection sent by the view, trimmed to what the prompt can take; null when it has no code. */
export function cleanSelection(s) {
  if (!s || typeof s.text !== 'string') return null;
  // cut before trimming: /\s+$/ on a long run of spaces backtracks quadratically, and the body can be 32 MB
  const text = s.text.slice(0, MAX_SELECTION).trimEnd();
  if (!text.trim()) return null;
  const num = (v) => (Number.isInteger(v) && v > 0 && v < 1e7 ? v : null);
  const from = num(s.from);
  const to = num(s.to);
  const part = str(s.part, 300);
  return { hunk: str(s.hunk, 100), text, side: s.side === 'old' ? 'old' : 'new', ...(from && { from, to: to && to >= from ? to : from }), ...(part && { part }) };
}

// ---------- validation ----------

/**
 * The model's answer made safe to show: unknown hunk ids dropped, a hunk claimed twice kept in its first group, every
 * hunk the model left out put in "Other changes", at most 3 key hunks per group (the first hunk when it named none).
 */
export function normalize(out, rest, prs = []) {
  const allowed = new Set(rest);
  const taken = new Set();
  const notes = {};
  const groups = [];
  for (const g of Array.isArray(out?.groups) ? out.groups : []) {
    const hunks = (Array.isArray(g?.hunks) ? g.hunks : []).filter((id) => allowed.has(id) && !taken.has(id));
    if (!hunks.length) continue;
    for (const id of hunks) taken.add(id);
    const mine = new Set(hunks);
    const key = [...new Set((Array.isArray(g.keyHunks) ? g.keyHunks : []).filter((id) => mine.has(id)))].slice(0, KEY_HUNKS);
    for (const n of Array.isArray(g.notes) ? g.notes : []) if (mine.has(n?.hunk) && n.note) notes[n.hunk] = str(n.note, 300);
    groups.push({
      title: str(g.title, 120) || 'Untitled change',
      kind: KINDS.includes(g.kind) ? g.kind : 'feature',
      risk: RISKS.includes(g.risk) ? g.risk : 'low',
      why: str(g.why),
      how: str(g.how),
      hunks,
      keyHunks: key.length ? key : hunks.slice(0, 1),
      ...(LENSES.includes(g.lens) && { lens: g.lens }),
    });
  }
  const left = rest.filter((id) => !taken.has(id));
  if (left.length) groups.push({ title: 'Other changes', kind: 'feature', risk: 'low', why: '', how: 'Not grouped by the summary: read these yourself.', hunks: left, keyHunks: left.slice(0, KEY_HUNKS), other: true });
  groups.forEach((g, i) => (g.id = `g${i + 1}`));
  const lookClosely = (Array.isArray(out?.lookClosely) ? out.lookClosely : []).filter((l) => allowed.has(l?.hunk)).map((l) => ({ hunk: l.hunk, reason: str(l.reason, 300) }));
  const o = out?.overview ?? {};
  return { overview: { what: str(o.what), why: str(o.why), how: str(o.how) }, groups, notes, lookClosely, ...(prs.length > 1 && family(out, prs)) };
}

/** The cards and the story, made safe: only these PRs, each card once, a card for every PR, at most six steps. */
function family(out, prs) {
  const known = new Set(prs.map(refOf));
  const cards = new Map();
  // read through `prs` below: a card for a pull request not in the change is never shown
  for (const c of Array.isArray(out?.prs) ? out.prs : []) if (typeof c?.pr === 'string' && !cards.has(c.pr)) cards.set(c.pr, { pr: c.pr, what: str(c.what, 600), why: str(c.why, 600) });
  const story = (Array.isArray(out?.story) ? out.story : [])
    .map((s) => ({ prs: [...new Set((Array.isArray(s?.prs) ? s.prs : []).filter((r) => known.has(r)))], text: str(s?.text, 600) }))
    .filter((s) => s.text)
    .slice(0, MAX_STEPS);
  return { prCards: prs.map((p) => cards.get(refOf(p)) ?? { pr: refOf(p), what: '', why: '' }), story };
}

// ---------- running it ----------

/** The cache key: the pull requests at their current heads. A push makes a new digest. */
export const digestKey = (prs) =>
  crypto
    .createHash('sha256')
    .update(`v${DIGEST_VERSION}\n${prs.map((p) => `${p.repo}#${p.number}@${p.headSha}`).sort().join('\n')}`)
    .digest('hex')
    .slice(0, 24);

/**
 * One headless Claude call, with every tool off unless `tools` names some (read-only ones, confined to `cwd`): the
 * prompt on stdin, the role prompt as the system prompt, the schema enforced. Returns { out, costUsd }, or with
 * `schema: null` the answer as text: { text, costUsd }. Throws with what went wrong.
 */
export async function askClaude({ claude = 'claude', system, prompt, model, timeoutMs, timeoutKnob = 'digest.minutes', env, cwd, schema = DIGEST_SCHEMA, tools = [], deny = [] }) {
  // With tools, no settings files are read: the user's own allow rules (a bare "Read") would let the model read
  // anywhere, and a project's .claude/settings.json in the checkout comes from the PR. Without them, the read-only
  // tools work inside `cwd` only and every other call is denied. `deny`: permission rules (`Read(**/.env*)`) that keep
  // files inside `cwd` out of reach too, for Grep and Glob as well as Read.
  const args = ['-p', '--output-format', 'json', '--tools', tools.join(','), ...(tools.length ? ['--setting-sources', ''] : []), ...(deny.length ? ['--disallowedTools', ...deny] : []), '--strict-mcp-config', '--no-session-persistence', '--system-prompt', system, ...(schema ? ['--json-schema', JSON.stringify(schema)] : []), ...modelArgs({ model })];
  const t0 = Date.now();
  const r = await run(claude, args, { input: prompt, env, cwd, timeoutMs });
  if (r.code !== 0 && !r.stdout.trim()) {
    if (timeoutMs && Date.now() - t0 >= timeoutMs) throw new Error(`claude ran out of time (${Math.round(timeoutMs / 60_000)} min; config.json → ${timeoutKnob})`);
    throw new Error(`claude exited ${r.code}: ${(r.stderr || 'no output').trim().split('\n').slice(-2).join(' ')}`);
  }
  let res;
  try {
    res = JSON.parse(r.stdout);
  } catch {
    throw new Error(`claude printed no JSON result (exit ${r.code})`);
  }
  if (res.is_error) throw new Error(`claude: ${String(res.result ?? res.subtype ?? 'error').slice(0, 200)}`);
  if (!schema) {
    const text = String(res.result ?? '').trim();
    if (!text) throw new Error('claude returned an empty answer');
    return { text, costUsd: res.total_cost_usd ?? 0 };
  }
  const out = res.structured_output ?? parseReport(res.result);
  if (!out || typeof out !== 'object') throw new Error('claude returned no digest');
  return { out, costUsd: res.total_cost_usd ?? 0 };
}

/**
 * Builds digests, keeps them in `<dir>/<key>.json`, and owns their status per target: an issue's PRs
 * (`issue:N`) or a PR written by hand (`owner/repo#N`). deps: { gh, dir, system (role prompt text), askSystem (the same,
 * for questions about a group), visualSystem (the same, for diagrams), source (source.mjs: the code at the PRs' heads, for questions), project() (what the
 * project is, for summaries and questions), claude, model,
 * digest: config.digest, env, redact, onChange(), onCost(usd), onError(target, err) }.
 * - `start(target, refs, context, { force, grouped })` builds in the background (`grouped`: the one PR whose
 *   files are grouped, the others only told as the story); `generate(...)` does it and waits.
 * - `view(target, refs)`: the digest at the PRs' current heads, else the last one (stale), else the status.
 * - `ask(target, refs, { group, question, hunk, selection, simple })`: answers a question about one group, kept in its thread.
 * - `status(target)`: { status: running | ready | failed, at, groups, error } or null, for the dashboard's badges.
 * - `prs(refs)`: the pull requests as they are now (heads cached for 10 s).
 */
export function createDigests(deps) {
  const { gh, dir, redact = (s) => s, onChange = () => {}, onCost = () => {}, onError = () => {} } = deps;
  const cfg = deps.digest ?? {};
  fs.mkdirSync(dir, { recursive: true });
  const file = (key) => path.join(dir, `${key}.json`);
  const targetsFile = path.join(dir, 'targets.json');
  // The last finished outcome per target ({ key, groups, at } or { error, at }), kept across restarts. What is running
  // lives only in memory, so a restart never leaves a digest "running".
  let targets = {};
  try {
    targets = JSON.parse(fs.readFileSync(targetsFile, 'utf8'));
  } catch {
    // none yet
  }
  const running = new Map(); // target → { at, promise }
  const memo = new Map(); // key → digest: a digest never changes once written
  const heads = new Map(); // `repo#n` → { at, pr }: a PR's head, read at most every 10 s

  const save = () => {
    try {
      writeJsonAtomic(targetsFile, targets);
    } catch {
      // a status file: losing one write only loses a badge
    }
  };
  // each group's diagram opens on the digest's suggestion, or a guess from its files (a digest made before diagrams
  // has none): set once, when the digest is made or first read
  const withLenses = (d) => {
    const byHunk = fileByHunk(allFiles(d));
    const fileOf = (id) => byHunk.get(id);
    for (const g of d.groups) g.lens = suggestLens(g, fileOf);
    if (d.prs.length > 1) d.wholeLens = suggestLens(wholeGroup(d), fileOf);
    return d;
  };
  const remember = (key, d) => {
    withLenses(d);
    memo.set(key, d);
    if (memo.size > 12) memo.delete(memo.keys().next().value);
    return d;
  };
  async function load(key) {
    if (!key) return null;
    if (memo.has(key)) return memo.get(key);
    try {
      return remember(key, JSON.parse(await fs.promises.readFile(file(key), 'utf8')));
    } catch {
      return null;
    }
  }

  /** The pull requests as they are now (heads cached for 10 s; `fresh` reads them again). */
  function fetch(refs, { fresh = false } = {}) {
    return Promise.all(
      refs.map(async ({ repo, number }) => {
        const k = `${repo}#${number}`;
        const c = heads.get(k);
        if (!fresh && c && Date.now() - c.at < 10_000) return c.pr;
        const v = await gh.prInfo(repo, number);
        const pr = { repo, number: v.number, url: v.url, title: v.title, body: v.body ?? '', author: v.author?.login ?? '', state: v.state, headSha: v.headRefOid, headRef: v.headRefName };
        heads.set(k, { at: Date.now(), pr });
        return pr;
      }),
    );
  }

  async function build(prs, key, context, grouped) {
    const diffs = await Promise.all(prs.map((p) => gh.prDiff(p.repo, p.number)));
    // a parent PR's story: only its own files are grouped; its children's are kept for the story and for questions
    const own = (p) => !grouped || same(p, grouped);
    const parsed = prs.map((p, i) => parseDiff(diffs[i], p.repo));
    const files = parsed.filter((_, i) => own(prs[i])).flat();
    const childFiles = parsed.filter((_, i) => !own(prs[i])).flat();
    // GitHub's anchor for a file on the PR's Files tab (…/files#diff-<sha256 of the path>), made here because the
    // dashboard over plain-HTTP --lan has no crypto.subtle.
    for (const f of files) f.anchor = crypto.createHash('sha256').update(f.path).digest('hex');
    const { noise, rest } = classify(files);
    const base = { version: DIGEST_VERSION, key, generatedAt: Date.now(), prs: prs.map(({ body, ...p }) => p), files, ...(childFiles.length && { childFiles }), noise, stats: { files: files.length, additions: files.reduce((s, f) => s + f.additions, 0), deletions: files.reduce((s, f) => s + f.deletions, 0) } };
    let result = { overview: { what: '', why: '', how: '' }, groups: [], notes: {}, lookClosely: [] };
    let costUsd = 0;
    if (rest.length || childFiles.length) {
      const prompt = digestPrompt({ prs, files, rest, noise, childFiles, context: { project: deps.project?.(), ...context }, maxChars: cfg.maxDiffChars ?? 150_000 });
      const answer = await askClaude({ claude: deps.claude, system: deps.system, prompt, model: cfg.model || deps.model, timeoutMs: (cfg.minutes ?? 5) * 60_000, env: deps.env, cwd: dir, schema: prs.length > 1 ? FAMILY_SCHEMA : DIGEST_SCHEMA });
      result = normalize(answer.out, rest, prs);
      costUsd = answer.costUsd;
    }
    // redacted value by value: in JSON text a secret holding `"` or `\` is escaped and would not match
    const text = JSON.stringify({ ...base, ...result, costUsd }, (k, v) => (typeof v === 'string' ? redact(v) : v));
    await fs.promises.writeFile(file(key), text);
    onCost(costUsd);
    return remember(key, JSON.parse(text));
  }

  /** The digest for these pull requests at their current heads, made unless one is cached (or `force`). */
  async function generate(target, refs, context = {}, { force = false, grouped = null } = {}) {
    const prs = await fetch(refs, { fresh: true });
    const key = digestKey(prs);
    const d = (!force && (await load(key))) || (await build(prs, key, context, grouped));
    targets[target] = { key, groups: d.groups.length, at: Date.now() };
    save();
    return d;
  }

  function start(target, refs, context, opts) {
    if (running.has(target)) return;
    const promise = generate(target, refs, context, opts)
      .catch((err) => {
        targets[target] = { ...targets[target], error: String(err.message ?? err).slice(0, 300), at: Date.now() };
        save();
        onError(target, err);
      })
      .finally(() => {
        running.delete(target);
        onChange();
      });
    running.set(target, { at: Date.now(), promise });
    onChange();
  }

  function status(target) {
    if (running.has(target)) return { status: 'running', at: running.get(target).at };
    const t = targets[target];
    if (!t) return null;
    return t.error ? { status: 'failed', at: t.at, error: t.error } : { status: 'ready', at: t.at, groups: t.groups };
  }

  // ---------- what is kept next to each digest: questions' threads and diagrams ----------

  /**
   * A file of entries kept next to each digest, `<key>.<generatedAt>.<suffix>.json`, one entry per group (or group and
   * view). `load(d)` reads it once and keeps the 12 newest in memory, never one with work on its way: that work would
   * land in a copy no view reads. `claim(d, k, refusal)` marks work on its way and returns its release; a second claim
   * of the same key throws `refusal`. `pending(d)`: the keys claimed. `save(d)` writes the entries back.
   */
  function sidecar(suffix) {
    const loaded = new Map(); // file → entries
    const busy = new Map(); // file → the keys with work on its way
    const fileOf = (d) => path.join(dir, `${d.key}.${d.generatedAt}.${suffix}.json`);
    async function load(d) {
      const f = fileOf(d);
      if (!loaded.has(f)) {
        let v = {};
        try {
          v = JSON.parse(await fs.promises.readFile(f, 'utf8'));
        } catch {
          // nothing kept yet
        }
        if (!loaded.has(f)) loaded.set(f, v); // another request may have loaded it meanwhile
        const old = loaded.size > 12 && [...loaded.keys()].find((k) => k !== f && !busy.has(k));
        if (old) loaded.delete(old);
      }
      return loaded.get(f);
    }
    function claim(d, k, refusal) {
      const f = fileOf(d);
      const set = busy.get(f) ?? new Set();
      if (set.has(k)) throw new Error(refusal);
      set.add(k);
      busy.set(f, set);
      return () => {
        set.delete(k);
        if (!set.size) busy.delete(f);
      };
    }
    const pending = (d) => [...(busy.get(fileOf(d)) ?? [])];
    function save(d) {
      try {
        writeJsonAtomic(fileOf(d), loaded.get(fileOf(d)) ?? {});
      } catch {
        // kept in memory until the server restarts
      }
    }
    return { load, claim, pending, save };
  }
  const chats = sidecar('chat'); // groupId → [{ q, a, at, hunk, sel, simple, error }]
  const visuals = sidecar('visual'); // 'g1:flow' → diagram, or { lens, error, at }

  /** The digest the view shows now (the stored copy, children's diffs and all) and its group `group` ('all': the whole change). */
  async function groupOf(target, refs, group) {
    const v = await view(target, refs);
    const d = v.digest && ((await load(v.digest.key)) ?? v.digest);
    if (!d) throw new Error('there is no summary yet');
    const g = group === 'all' && d.prs.length > 1 ? wholeGroup(d) : d.groups.find((x) => x.id === group);
    if (!g) throw new Error('that group is not in the summary any more: reload the view');
    return { d, g };
  }

  /**
   * Answers a question about one group of the digest the view shows now, and returns that digest's threads. The
   * question goes in its thread at once; the answer (or the error) replaces the wait. One question per group at a time.
   */
  async function ask(target, refs, { group, question, hunk, selection, simple }) {
    const { d, g } = await groupOf(target, refs, group);
    const q = simple ? SIMPLER : str(question, MAX_QUESTION);
    if (!q) throw new Error('type a question first');
    // code picked outside this group is dropped, like a hunk from another group
    const picked = simple ? null : cleanSelection(selection);
    const sel = picked && g.hunks.includes(picked.hunk) ? picked : null;
    const h = sel?.hunk ?? (hunk && g.hunks.includes(hunk) ? hunk : null);
    // claimed before the first await, so a second question about this group sent meanwhile is refused
    const release = chats.claim(d, g.id, 'the last question about this part is still being answered');
    const all = await chats.load(d); // never throws: a missing or unreadable file is no questions yet
    const thread = (all[g.id] ||= []);
    const entry = { q: redact(q), at: Date.now(), ...(h && { hunk: h }), ...(sel && { sel: { ...sel, text: redact(sel.text), ...(sel.part && { part: redact(sel.part) }) } }), ...(simple && { simple: true }) };
    const past = [...thread];
    thread.push(entry);
    onChange();
    let source = null;
    try {
      // the code at the PRs' heads, for the model to read around the diff; without it, the diff alone
      source = deps.source ? await deps.source.checkout(d).catch((err) => ({ error: String(err.message ?? err).slice(0, 200) })) : null;
      const prompt = askPrompt({ d, group: g, thread: past, question: q, hunk: h, selection: sel, source, project: deps.project?.() });
      const answer = await askClaude({ claude: deps.claude, system: deps.askSystem, prompt, model: cfg.model || deps.model, timeoutMs: (cfg.minutes ?? 5) * 60_000, env: deps.env, cwd: source?.root ?? dir, schema: null, tools: source?.root ? ['Read', 'Grep', 'Glob'] : [], deny: source?.deny ?? [] });
      entry.a = redact(answer.text);
      onCost(answer.costUsd);
    } catch (err) {
      entry.error = redact(String(err.message ?? err).slice(0, 300));
    } finally {
      source?.release?.();
      release();
      all[g.id] = thread.slice(-THREAD_KEPT);
      chats.save(d);
      onChange();
    }
    return { chats: all, asking: chats.pending(d) };
  }

  /**
   * Draws one group (or the whole change) in one view, reading the code at the PRs' heads; kept until `force`. The
   * model's nodes and edges are checked against that code (visual.mjs) before anything is drawn. Returns the digest's
   * diagrams and the ones on their way.
   */
  async function visualize(target, refs, { group, lens, force = false }) {
    if (!LENSES.includes(lens)) throw new Error(`no such view: ${String(lens).slice(0, 40)}`);
    if (!deps.source) throw new Error('diagrams need the code checked out, and this factory has no source');
    const { d, g } = await groupOf(target, refs, group);
    const k = `${g.id}:${lens}`;
    const all = await visuals.load(d);
    // kept, or already on its way (another browser asked first): its reply, or the next poll, brings it
    if (visuals.pending(d).includes(k) || (!force && all[k] && !all[k].error)) return { visuals: all, drawing: visuals.pending(d) };
    const release = visuals.claim(d, k, 'this diagram is still being drawn'); // nothing awaited since the check above
    onChange();
    let source = null;
    try {
      source = await deps.source.checkout(d);
      const files = allFiles(d);
      const prompt = visualPrompt({ d, group: g, lens, diffText: diffForModel(files, g.hunks, 60_000).text, source, project: deps.project?.() });
      const answer = await askClaude({ claude: deps.claude, system: deps.visualSystem, prompt, model: cfg.model || deps.model, timeoutMs: (cfg.minutes ?? 5) * 60_000, env: deps.env, cwd: source.root, schema: VISUAL_SCHEMA, tools: ['Read', 'Grep', 'Glob'], deny: source.deny });
      onCost(answer.costUsd);
      const index = diffIndex(files, source.dirOf);
      all[k] = drawGraph(answer.out, { lens, read: source.read, exists: source.exists, index, paths: source.paths, redact });
    } catch (err) {
      all[k] = { lens, error: redact(String(err.message ?? err).slice(0, 300)), at: Date.now() };
    } finally {
      source?.release?.();
      release();
      visuals.save(d);
      onChange();
    }
    return { visuals: all, drawing: visuals.pending(d) };
  }

  /** When the digest's diagrams last changed: the view sends them only when the browser's copy is older. */
  const stampOf = (all) => `${Object.keys(all).length}:${Math.max(0, ...Object.values(all).map((x) => x.at ?? 0))}`;

  // the children's diffs stay on the server: they are for the story and questions, never drawn
  const shown = ({ childFiles, ...d }) => d;

  /** What the view carries besides the digest: threads, diagrams, and what is on its way. */
  async function extras(d) {
    const all = await visuals.load(d);
    return { chats: await chats.load(d), asking: chats.pending(d), visuals: all, visualsAt: stampOf(all), drawing: visuals.pending(d) };
  }

  async function view(target, refs) {
    const prs = await fetch(refs);
    const current = await load(digestKey(prs));
    const isRunning = running.has(target);
    const t = targets[target];
    const error = t?.error ?? null;
    if (current) {
      // made under another target (the CLI, or the PR before it joined an issue): this one has it now too
      if (t?.key !== current.key) {
        targets[target] = { key: current.key, groups: current.groups.length, at: Date.now() };
        save();
        onChange();
      }
      // a rerun that failed after this digest was made: say so above it, until the next one succeeds
      const failedSince = t?.key === current.key && t.error && t.at > current.generatedAt ? t.error : null;
      return { status: 'ready', digest: shown(current), stale: false, running: isRunning, error: failedSince, ...(await extras(current)) };
    }
    const last = await load(t?.key);
    if (last) {
      // new commits, or another set of pull requests (a child linked or unlinked, a PR added to the issue)
      const staleWhy = last.prs.length === prs.length && prs.every((p) => last.prs.some((x) => same(x, p))) ? 'commits' : 'prs';
      return { status: 'ready', digest: shown(last), stale: true, staleWhy, running: isRunning, error, ...(await extras(last)) };
    }
    return { status: isRunning ? 'running' : error ? 'failed' : 'none', error, prs: prs.map(({ body, ...p }) => p) };
  }

  return { start, generate, status, view, ask, visualize, prs: fetch };
}
