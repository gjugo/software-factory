// The Code view: a project's repos at their default branches (source.mjs → main), read-only, for learning how the code
// works. Lists the
// tracked files, reads one, and answers questions about a file or a selection in it: Ask (plain markdown) and Teach me
// (the concept in plain words, a small example, and official documentation, every link checked). Key parts: the file's
// most important functions, each with what it does and why it is there, on lines checked against the code. Diagrams of
// a file or some of its lines, through the Changes view's checks (visual.mjs), and where a file is used, found by git
// grep without a model. Walkthroughs of a repo's topics (tours.mjs). Nothing here knows a project: its repos, their
// layout, local files and extra documentation sites come from its project.json.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { askClaude, cleanSelection as cleanPicked, lineSpan, MAX_QUESTION } from './digest.mjs';
import { checkoutFiles } from './source.mjs';
import { repoBy } from './projects.mjs';
import { fenced, run, str, writeJsonAtomic } from './util.mjs';
import { cleanTopics, DOCS, MIN_STEPS, outlineOf, placeTour, signalsOf, tourPath, topicOf, topicsFor, tourPrompt, tourSchema } from './tours.mjs';
import { bodyEnd, CODE_LENS_TASK, drawGraph, escRe, findLine, identOf, layoutLine, LENSES, repoOf, suggestFileLens, VISUAL_SCHEMA, wordRe } from './visual.mjs';

const MAX_INLINE = 40_000; // a file this long or shorter goes into the prompt whole; longer ones the model reads itself
const THREAD_KEPT = 20; // exchanges per file kept on disk
const THREAD_SHOWN = 6; // and shown to the model as the conversation so far
const MAX_KEYS = 8; // key parts shown per file
const MAX_DRAWN = 12; // diagrams kept per file: the four views of the whole file and the latest of some lines
const MAX_USERS = 80; // files listed as using a file
const USES_SHOWN = 5; // and lines of each

/**
 * Official documentation sites Teach me and walkthroughs may link to (a host or any subdomain of it), for the stacks
 * projects are commonly built with; a project adds its own in runtime.docHosts. A link elsewhere is dropped: a lesson
 * points at the source of truth, never a blog.
 */
export const DOC_HOSTS = [
  'python.org', 'docs.djangoproject.com', 'flask.palletsprojects.com', 'fastapi.tiangolo.com', 'docs.pydantic.dev', 'docs.sqlalchemy.org', 'docs.pytest.org',
  'go.dev', 'pkg.go.dev', 'rust-lang.org', 'docs.rs', 'kotlinlang.org', 'spring.io', 'learn.microsoft.com', 'php.net', 'laravel.com', 'symfony.com', 'ruby-lang.org', 'rubyonrails.org', 'ruby-doc.org', 'swift.org', 'developer.apple.com', 'developer.android.com', 'dart.dev', 'docs.flutter.dev',
  'vuejs.org', 'nuxt.com', 'svelte.dev', 'angular.dev', 'angular.io', 'astro.build', 'vite.dev', 'vitejs.dev', 'remix.run', 'reactrouter.com', 'expressjs.com', 'fastify.dev', 'docs.nestjs.com', 'hono.dev', 'deno.com', 'bun.sh', 'webpack.js.org', 'esbuild.github.io', 'babeljs.io', 'redux.js.org', 'graphql.org', 'trpc.io', 'getbootstrap.com', 'sass-lang.com', 'w3.org', 'whatwg.org',
  'prisma.io', 'orm.drizzle.team', 'typeorm.io', 'sequelize.org', 'mongodb.com', 'redis.io', 'sqlite.org', 'dev.mysql.com', 'mariadb.com', 'supabase.com', 'cassandra.apache.org', 'kafka.apache.org', 'rabbitmq.com', 'elastic.co',
  'docs.aws.amazon.com', 'kubernetes.io', 'helm.sh', 'developer.hashicorp.com', 'docs.gitlab.com', 'nginx.org', 'swagger.io', 'spec.openapis.org', 'oauth.net', 'openid.net', 'jwt.io', 'datatracker.ietf.org', 'rfc-editor.org',
  'react.dev', 'nextjs.org', 'developer.mozilla.org', 'typescriptlang.org', 'nodejs.org', 'tc39.es', 'web.dev',
  'quarkus.io', 'docs.oracle.com', 'dev.java', 'openjdk.org', 'jakarta.ee', 'hibernate.org', 'docs.jboss.org', 'smallrye.io', 'microprofile.io', 'maven.apache.org', 'junit.org', 'site.mockito.org', 'javadoc.io', 'rest-assured.io', 'flywaydb.org', 'documentation.red-gate.com', 'jackson.dev', 'vertx.io',
  'postgresql.org', 'tailwindcss.com', 'ui.shadcn.com', 'radix-ui.com', 'tanstack.com', 'react-hook-form.com', 'zod.dev', 'next-intl.dev', 'next-intl-docs.vercel.app', 'authjs.dev', 'swr.vercel.app', 'date-fns.org', 'lucide.dev', 'motion.dev', 'recharts.org', 'sonner.emilkowal.ski',
  'docs.stripe.com', 'stripe.com', 'firebase.google.com', 'cloud.google.com', 'docs.docker.com', 'docs.github.com', 'git-scm.com', 'pnpm.io', 'docs.npmjs.com', 'eslint.org', 'prettier.io', 'vitest.dev', 'jestjs.io', 'playwright.dev', 'testing-library.com', 'storybook.js.org', 'vercel.com', 'mermaid.js.org', 'yaml.org', 'json-schema.org',
];

export const TEACH_SCHEMA = {
  type: 'object',
  required: ['concept', 'plain', 'here', 'example', 'docs'],
  properties: {
    concept: { type: 'string', description: 'The official name of the one concept the code shows: useEffect, a middleware, a transaction, a decorator…' },
    kind: { type: 'string', enum: ['language', 'framework', 'library', 'pattern', 'tool'] },
    plain: { type: 'string', description: 'What it is and why it exists, in plain words: 2 to 4 short sentences, no jargon left unexplained.' },
    analogy: { type: 'string', description: 'One everyday comparison, when it helps; else empty.' },
    here: { type: 'string', description: 'How this code uses it, pointing at lines (`path:line`): 1 to 3 sentences.' },
    example: {
      type: 'object',
      required: ['lang', 'code'],
      properties: {
        lang: { type: 'string', description: 'tsx, ts, py, go, java, sql…' },
        code: { type: 'string', description: 'A small standalone example, at most 25 lines, that shows the concept on its own (not copied from this file).' },
        note: { type: 'string', description: 'One sentence on what to notice in the example.' },
      },
    },
    docs: DOCS,
  },
};

/** The host of an https link on an official documentation site (DOC_HOSTS, and `extra` hosts), or null. */
export function docHost(url, extra = []) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  return [...DOC_HOSTS, ...extra].some((h) => host === h || host.endsWith(`.${h}`)) ? host : null;
}

/**
 * Keeps a lesson's documentation links that are on an official site and answer (not 404 or 410). A link that can't be
 * checked (offline, a timeout) is kept, marked `checked: false`; the view says so. `hosts`: the project's own
 * documentation sites, besides DOC_HOSTS. `fetchFn` for the tests.
 */
export async function checkDocs(docs, { fetchFn = fetch, cache = new Map(), timeoutMs = 3000, hosts = [] } = {}) {
  const check = async (d) => {
    const url = str(d?.url, 500);
    if (!docHost(url, hosts)) return null;
    if (!cache.has(url)) {
      cache.set(url, (async () => {
        // redirects are followed only while they stay on the official sites: an open redirect on one can't send the
        // check anywhere else (this Mac's own services included). Only the status is read: a body is let go at once.
        const ask = async (method) => {
          const signal = AbortSignal.timeout(timeoutMs);
          let at = url;
          for (let hop = 0; ; hop++) {
            const r = await fetchFn(at, { method, redirect: 'manual', signal, headers: { 'user-agent': 'software-factory-docs-check' } });
            r.body?.cancel().catch(() => undefined);
            const next = r.status >= 300 && r.status < 400 ? r.headers?.get?.('location') : null;
            if (!next) return r;
            let to = null;
            try {
              to = new URL(next, at).href;
            } catch {
              // a Location that isn't a URL: not followed
            }
            if (!to || !docHost(to, hosts) || hop >= 5) return { status: 0, ok: false }; // not followed: unchecked
            at = to;
          }
        };
        try {
          let r = await ask('HEAD');
          if (r.status === 405 || r.status === 403) r = await ask('GET'); // some sites refuse HEAD
          if (r.status === 404 || r.status === 410) return 'dead';
          return r.ok ? 'ok' : 'unchecked';
        } catch {
          return 'unchecked';
        }
      })());
    }
    const verdict = await cache.get(url);
    if (verdict === 'unchecked') cache.delete(url); // offline or slow just now: the next lesson tries again
    return verdict === 'dead' ? null : { title: str(d.title, 120) || url, url, checked: verdict === 'ok' };
  };
  // checked side by side: three slow sites cost one timeout, not three
  return (await Promise.all((Array.isArray(docs) ? docs.slice(0, 3) : []).map(check))).filter(Boolean);
}

/** A lesson as the model wrote it, trimmed to what the view shows (links are checked separately). */
export function cleanLesson(out) {
  const ex = out?.example ?? {};
  return {
    concept: str(out?.concept, 120),
    kind: str(out?.kind, 20),
    plain: str(out?.plain, 1500),
    analogy: str(out?.analogy, 500),
    here: str(out?.here, 1500),
    example: { lang: str(ex.lang, 20).toLowerCase().replace(/[^\w+#-]/g, ''), code: String(ex.code ?? '').slice(0, 4000).replace(/\s+$/, ''), note: str(ex.note, 400) },
  };
}

export const GUIDE_KINDS = ['component', 'hook', 'function', 'method', 'class', 'endpoint', 'type', 'constant', 'config', 'test'];
export const GUIDE_SCHEMA = {
  type: 'object',
  required: ['summary', 'items'],
  properties: {
    summary: { type: 'string', description: 'What the file is for and where it fits in the app: 2 or 3 short sentences in plain words.' },
    stack: { type: 'array', maxItems: 5, items: { type: 'string' }, description: 'What the file is built with, by official name: a language, a framework, its libraries.' },
    items: {
      type: 'array',
      maxItems: MAX_KEYS,
      items: {
        type: 'object',
        required: ['name', 'line', 'what', 'why'],
        properties: {
          name: { type: 'string', description: 'Its name as written in the code: OrderList, createOrder, OrderController.' },
          line: { type: 'integer', description: 'The line its declaration starts on, as numbered above.' },
          end: { type: 'integer', description: 'The line it ends on.' },
          kind: { type: 'string', enum: GUIDE_KINDS },
          what: { type: 'string', description: 'What it does, in at most 12 plain words.' },
          why: { type: 'string', description: 'Why it is there: what the app would miss without it. 1 or 2 short sentences.' },
          concept: { type: 'string', description: 'The official concept it shows, when there is one (useEffect, a middleware, a transaction); else empty.' },
        },
      },
    },
  },
};

const DECL_WORDS = 'function\\*?|class|interface|type|enum|record|const|let|var|def|fun|func|struct|namespace';
const DECL_MODS = 'export|default|async|static|public|private|protected|final|abstract|synchronized|override|readonly|void';
/**
 * A line that declares `w` rather than uses it: a keyword before it (`function w`, `const w`, `class W`), modifiers or
 * a type before it opening a method or field (`public Response w(`), or a key or assignment opening the line (`w:`,
 * `w =`). An estimate: a form it misses falls back to the nearest line naming it.
 */
const declRe = (w) => {
  const e = escRe(w);
  return new RegExp([
    `\\b(${DECL_WORDS})\\s+${e}(?![\\w$])`,
    `^\\s*((${DECL_MODS})\\s+)+([\\w$.<>\\[\\],?]+\\s+)?${e}\\s*([(<;]|=(?!=))`,
    `^\\s*(?!(return|await|new|throw|yield|else|case|typeof)\\b)[\\w$.<>\\[\\]?]+\\s+${e}\\s*\\(`,
    `^\\s*["']?${e}["']?\\s*(:|=(?![=>]))`,
  ].join('|'));
};

/** The lines with imports and comments blanked: an import or a comment names a function without being it. */
const codeOnly = (lines) => lines.map((l) => (/^\s*(import\b|export\s+\{|export\s+\*|from\b|\*|\/\/|\/\*)/.test(l) ? '' : l));

/**
 * The line an anchor is really on, near the line the model said (0 when it isn't in the file). An identifier: the said
 * line when it names it, else the nearest line declaring it, else the nearest line naming it (`code`: imports and
 * comments blanked). Other text (a config key, an annotation, a route): the said line when it holds it, else the
 * nearest line that does, else its last identifier as above.
 */
export function anchorLine(lines, code, anchor, said) {
  const a = String(anchor ?? '').trim();
  if (!a) return 0;
  const ident = /^[A-Za-z_$][\w$]*$/.test(a);
  if (!ident) {
    const holds = { test: (l) => l.includes(a) };
    const hit = (said >= 1 && holds.test(lines[said - 1] ?? '') && said) || findLine(lines, holds, said || 1);
    if (hit) return hit;
  }
  const word = ident ? a : identOf(a);
  if (!word) return 0;
  const re = wordRe(word);
  return (said >= 1 && re.test(code[said - 1] ?? '') && said) || findLine(code, declRe(word), said || 1) || findLine(code, re, said || 1);
}

/** Where a part placed on `line` ends: the model's end moved as far as its start was, when that stays in the file, else the end of the block it opens. */
function spanEnd(lines, line, said, saidEnd) {
  const end = Number.isFinite(Number(saidEnd)) && said ? Math.trunc(Number(saidEnd)) + line - said : 0;
  return end >= line && end <= lines.length ? end : bodyEnd(lines, line);
}

/** Some lines of a file found by their anchor: { line, end }, or null when the anchor isn't in it. */
export function placeAnchor(text, anchor, said, saidEnd) {
  const lines = String(text ?? '').split('\n');
  const line = anchorLine(lines, codeOnly(lines), anchor, said);
  return line ? { line, end: spanEnd(lines, line, said, saidEnd) } : null;
}

/**
 * The model's key parts, each moved onto the line its name is really on, or dropped: line numbers a model gives
 * drift, and a highlight on the wrong function teaches the wrong thing. Its own line when that names it, else the
 * nearest line that declares it, else the nearest line naming it (as the Changes view's diagrams place their nodes,
 * visual.mjs); its end moved with its start, else the end of the block it opens. At most MAX_KEYS, the model's first,
 * in file order, one per line; `dropped` counts the parts that couldn't be placed.
 */
export function placeGuide(out, text) {
  const lines = String(text ?? '').split('\n');
  const code = codeOnly(lines);
  const seen = new Set();
  const items = [];
  let dropped = 0;
  for (const raw of Array.isArray(out?.items) ? out.items.slice(0, MAX_KEYS * 2) : []) {
    if (items.length >= MAX_KEYS) break;
    const name = str(raw?.name, 80);
    const said = Math.trunc(Number(raw?.line)) || 0;
    const line = anchorLine(lines, code, identOf(name), said);
    if (!line || seen.has(line)) {
      dropped++;
      continue;
    }
    seen.add(line);
    items.push({
      name, line, end: spanEnd(lines, line, said, raw.end),
      kind: GUIDE_KINDS.includes(raw.kind) ? raw.kind : '',
      what: str(raw.what, 160), why: str(raw.why, 500), concept: str(raw.concept, 80),
    });
  }
  items.sort((a, b) => a.line - b.line);
  return {
    summary: str(out?.summary, 900),
    stack: (Array.isArray(out?.stack) ? out.stack : []).map((x) => str(x, 40)).filter(Boolean).slice(0, 5),
    items,
    dropped,
  };
}

/** A selection sent by the view ({ text, from, to }), trimmed as the Changes view's are; null when there is no code in it. */
export function cleanSelection(s) {
  const c = cleanPicked(s);
  return c && { text: c.text, ...(c.from && { from: c.from, to: c.to }) };
}

/**
 * The prompt for Ask, Teach me (`mode: 'teach'`), Key parts (`mode: 'guide'`) and a diagram (`mode: 'visual'`, with
 * its `lens`): the project, where the file is, the file (or how to read it), the selection, the thread, the question.
 * `layout`: where each repo sits in the current directory (visual.mjs layoutLine).
 */
export function explorePrompt({ project, layout, repo, file, text, selection, thread = [], question, mode = 'ask', lens = 'structure' }) {
  const where = repo.path ? `${repo.path}/${file}` : file;
  const parts = project ? [`## The project\n\n${project}`] : [];
  parts.push(`## The file\n\n\`${where}\` in ${repo.name}${repo.branch ? ` (branch ${repo.branch})` : ''}. The current directory holds the project's repos at their default branches (${layout || repo.name}); Read, Grep and Glob work there.`);
  if (text != null && text.length <= MAX_INLINE) {
    const numbered = text.split('\n').map((l, i) => `${String(i + 1).padStart(4)}  ${l}`).join('\n');
    parts.push(`## Its code, with line numbers\n\n${fenced(numbered)}`);
  } else parts.push(`The file is long: read the parts you need with Read (\`${where}\`).`);
  const past = thread.filter((x) => x.a || x.lesson).slice(-THREAD_SHOWN);
  if (past.length) parts.push(`## The conversation so far\n\n${past.map((x) => `Q${x.sel ? lineSpan(x.sel) : ''}: ${x.q}\nA: ${x.a ?? `(a lesson on ${x.lesson.concept}) ${x.lesson.plain}`}`).join('\n\n')}`);
  if (selection) parts.push(`## The selected code (\`${where}\`${lineSpan(selection)})\n\n${fenced(selection.text)}`);
  parts.push({
    guide: `## Key parts\n\nFind the parts of this file that matter most for understanding it, at most ${MAX_KEYS}, each on the line its declaration starts on.`,
    visual: `## What to draw\n\nEvery file you name is a path from the current directory, as Glob prints it.\n\n${CODE_LENS_TASK[lens]?.(selection ? 'the selected lines' : 'this file')}`,
    teach: `## Teach me\n\nTeach the one concept ${selection ? 'the selected code' : 'this file'} shows that matters most for someone learning this language or framework.`,
  }[mode] ?? `## The question${selection ? ' (about the selected code)' : ''}\n\n${question}`);
  return parts.join('\n\n');
}

// ---------- Used in: who imports a file, found with git grep ----------

const SCRIPT = /\.(tsx?|jsx?|mjs|cjs)$/;
const SPEC = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"\n]+)['"]/g;
const TEST_FILE = /(^|\/)(tests?|__tests__|e2e|stories)\/|\.(test|spec|stories)\.[a-z]+$|Test\.java$/;

/** How a file nothing imports is reached instead: 'route' (a framework finds it by its name), 'resource' (over HTTP), 'test', or null. */
export const reachedBy = (p) => (/(^|\/)(page|layout|route|loading|error|not-found|template|default|middleware)\.[jt]sx?$/.test(p) ? 'route'
  : /(Resource|Controller)\.java$/.test(p) ? 'resource' : TEST_FILE.test(p) ? 'test' : null);

/**
 * A repo's import aliases from its tsconfig.json (`"@/*": ["./src/*"]` → ['@/', 'src/']), their targets taken from
 * its baseUrl (`"baseUrl": "src"` with `"@/*": ["*"]` → ['@/', 'src/']).
 */
export function tsAliases(tsconfig) {
  const t = String(tsconfig ?? '');
  const base = path.posix.normalize(t.match(/"baseUrl"\s*:\s*"([^"\n]*)"/)?.[1] || '.');
  const out = [];
  for (const m of t.matchAll(/"([^"*\n]+)\*"\s*:\s*\[\s*"([^"*\n]*)\*"/g)) {
    const dir = path.posix.normalize(path.posix.join(base, m[2] || '.'));
    out.push([m[1], dir === '.' ? '' : `${dir.replace(/\/$/, '')}/`]);
  }
  return out;
}

/**
 * What git grep looks for to find a script's importers: its name without the extension, or an index file's folder
 * (`ui/index.ts` is imported as `./ui`). A repo-root index keeps its own name: its folder, `.`, is on nearly every line.
 */
export function importStem(p) {
  const base = path.posix.basename(p).replace(/\.[^.]+$/, '');
  const dir = path.posix.dirname(p);
  return base === 'index' && dir !== '.' ? path.posix.basename(dir) : base;
}

/** Whether an import specifier written in `importer` names `target` (all paths from the repo's root). */
export function importsTarget(spec, importer, target, aliases = []) {
  let to = null;
  if (spec.startsWith('.')) to = path.posix.normalize(path.posix.join(path.posix.dirname(importer), spec));
  else for (const [prefix, dir] of aliases) if (spec.startsWith(prefix)) { to = path.posix.normalize(dir + spec.slice(prefix.length)); break; }
  if (!to) return false;
  const bare = target.replace(/\.[^./]+$/, '');
  // ESM TypeScript names its .ts files by their output: './money.js' is money.ts
  const out = /\.[cm]?tsx?$/.test(target) && to.replace(/\.[cm]?jsx?$/, '');
  return to === target || to === bare || out === bare || (bare.endsWith('/index') && to === bare.slice(0, -6));
}

/**
 * The names an import statement brings in, from its text (`import X, { A, B as C } from …` → X, A, C;
 * `import * as N` → N). `export … from` brings in none: it passes them on.
 */
export function importedNames(stmt) {
  const s = String(stmt).replace(/\s+/g, ' ');
  if (/^\s*export\b/.test(s)) return [];
  const names = [];
  const head = s.match(/\bimport\s+(?:type\s+)?([\s\S]*?)\s+from\b/)?.[1] ?? '';
  const def = head.match(/^([A-Za-z_$][\w$]*)/)?.[1];
  if (def && def !== 'type') names.push(def);
  const ns = head.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/)?.[1];
  if (ns) names.push(ns);
  for (const part of head.match(/\{([^}]*)\}/)?.[1].split(',') ?? []) {
    const m = part.trim().replace(/^type\s+/, '').match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
    if (m) names.push(m[2] ?? m[1]);
  }
  const req = s.match(/\b(?:const|let|var)\s+(\{[^}]*\}|[A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?(?:require|import)\s*\(/)?.[1];
  if (req) for (const m of req.matchAll(/(?:\w+\s*:\s*)?([A-Za-z_$][\w$]*)/g)) names.push(m[1]);
  return [...new Set(names)];
}

/**
 * Where a script file is used: each file whose import names it, with the lines that use what it imports (the import
 * itself when nothing else names it). `hits`: git grep's `path:line:text` lines for the file's stem; `read(path)` → text.
 */
export function scriptUsers({ target, hits, read, aliases }) {
  const found = new Map(); // file → its import statements of the target: [{ start, end }] (0-based, end exclusive)
  for (const h of hits) {
    const m = h.match(/^(.+?):(\d+):(.*)$/);
    if (!m || m[1] === target || !SCRIPT.test(m[1])) continue;
    const [, file, n, line] = m;
    if (![...line.matchAll(SPEC)].some((x) => importsTarget(x[1], file, target, aliases))) continue;
    if (!found.has(file)) found.set(file, []);
    found.get(file).push({ n: Number(n), line });
  }
  const users = [];
  for (const [file, specs] of found) {
    const text = read(file);
    if (text == null) continue; // unreadable now (a link, over 1 MB): nothing to show of it
    const lines = text.split('\n');
    const stmts = specs.filter(({ n }) => n <= lines.length).map(({ n, line }) => {
      // the statement this specifier ends: back to the line its import (or export, or const) starts on; a dynamic
      // import() or require() inside other code is its own line
      let start = n - 1;
      const head = /^\s*(import|export|const|let|var)\b/;
      if (!head.test(lines[start]) && !(/\b(import|require)\s*\(/.test(line) && !/^\s*\}/.test(line))) {
        while (start > 0 && n - 1 - start < 40 && !head.test(lines[start])) start--;
      }
      return { start, end: n };
    });
    if (!stmts.length) continue;
    const names = [...new Set(stmts.flatMap((s) => importedNames(lines.slice(s.start, s.end).join('\n'))))];
    const res = names.map((x) => wordRe(x));
    const inStmt = (i) => stmts.some((s) => i >= s.start && i < s.end);
    const uses = [];
    lines.forEach((l, i) => {
      if (inStmt(i)) return;
      if (res.some((re) => re.test(l)) && !/^\s*(\/\/|\*|\/\*)/.test(l)) uses.push({ line: i + 1, text: l });
    });
    const first = stmts[0].start;
    users.push({ path: file, names, reexport: stmts.every((s) => /^\s*export\b/.test(lines[s.start])), uses: uses.length ? uses : [{ line: first + 1, text: lines[first] ?? '' }] });
  }
  return users;
}

/**
 * Where a Java class is used: each other .java file that imports it (by name or its package's `*`), sits in its
 * package, or names it fully qualified, with the lines that name it. `hits`: git grep -w lines for its name.
 */
export function javaUsers({ target, text, hits, read }) {
  const name = path.posix.basename(target, '.java');
  const pkgOf = (t) => String(t).match(/^\s*package\s+([\w.]+)\s*;/m)?.[1] ?? '';
  const pkg = pkgOf(text);
  const imports = pkg && new RegExp(`^\\s*import\\s+${escRe(pkg)}\\.(${escRe(name)}|\\*)\\s*;`, 'm');
  // the fields, parameters and variables of its type: `AdminOrderService orders` makes `orders.list()` a use too
  const typed = new RegExp(`\\b${escRe(name)}(?:<[^<>;]*>)?\\s+([a-z_$][\\w$]*)\\s*[;=,)]`, 'g');
  const byFile = new Map();
  for (const h of hits) {
    const m = h.match(/^(.+?):(\d+):/);
    if (m && m[1] !== target && m[1].endsWith('.java')) byFile.set(m[1], true);
  }
  const out = [];
  const re = wordRe(name);
  for (const file of byFile.keys()) {
    const t = read(file) ?? '';
    const theirs = pkgOf(t);
    const sees = (pkg && (theirs === pkg || imports.test(t) || t.includes(`${pkg}.${name}`))) || (!pkg && !theirs);
    if (!sees) continue;
    const vars = [...new Set([...t.matchAll(typed)].map((x) => x[1]))];
    const res = [re, ...vars.map((v) => wordRe(v))];
    const uses = [];
    t.split('\n').forEach((l, i) => {
      if (res.some((x) => x.test(l)) && !/^\s*(import|package)\b|^\s*(\/\/|\*|\/\*)/.test(l)) uses.push({ line: i + 1, text: l });
    });
    if (uses.length) out.push({ path: file, names: [name, ...vars], uses });
  }
  return out;
}

/**
 * The use to show as an example: in a file that isn't a test, a line that renders, calls or builds what is imported
 * (`<Name`, `Name(`, `new Name`), the file with the most uses first. Null when there is none.
 */
export function pickExample(users) {
  let best = null;
  for (const u of users) {
    if (u.reexport || !u.names.length) continue;
    const n = u.names.map(escRe).join('|');
    const acts = new RegExp(`<(${n})\\b|\\b(${n})\\s*\\(|\\bnew\\s+(${n})\\b|\\b(${n})\\.\\w`);
    const act = u.uses.find((x) => acts.test(x.text));
    if (!act) continue;
    const score = (TEST_FILE.test(u.path) ? 0 : 1000) + u.uses.length;
    if (!best || score > best.score) best = { score, path: u.path, line: act.line };
  }
  return best && { path: best.path, line: best.line };
}

/**
 * The Code view's server side, for one project. deps: { source (source.mjs: `main()`, the repos at their default
 * branches), def() (its project.json), dir (its folder), project() (what it is, for prompts), claude, model,
 * explore: { model, minutes, tourMinutes }, env, redact, askSystem, teachSystem, guideSystem, visualSystem, tourSystem,
 * onCost(usd), fetchFn }.
 * - `tree(fresh)`: { repos: [{ name, path, branch, sha, files: [path…] }], error }, the tracked files of each repo;
 *   `fresh` fetches the default branches now rather than when the last look is old.
 * - `file(repo, path)`: { repo, path, text, blob, thread, guide, visuals, lens }, a tracked text file.
 * - `ask({ repo, path, question, selection, teach })`: answers (or teaches) and returns the file's thread.
 * - `guide({ repo, path, force })`: { blob, summary, stack, items }, the file's key parts, kept until the file changes.
 * - `visualize({ repo, path, lens, selection, force })`: { blob, visuals }, a diagram of the file or some of its lines
 *   added to the file's diagrams (by `lens`, or `lens:from-to`), kept until the file changes.
 * - `usages(repo, path)`: { supported, users: [{ path, uses: [{ line, text }] }], more, example }.
 * - `tours(repo)`: the walkthroughs the repo offers, each with its state (written, steps, stale, writing, error).
 * - `tour({ repo, topic })`: a written walkthrough, its lines found again in the code as it is now; null if unwritten.
 * - `writeTour({ repo, topic, force })`: starts writing it with the model (unless written and not `force`) and returns
 *   at once, as `tours(repo)`: a walkthrough takes minutes, longer than a request should wait. `writing(repo, topic)`
 *   is the write on its way, for the tests.
 */
export function createExplorer(deps) {
  const { source, def, redact = (s) => s, onCost = () => {} } = deps;
  const cfg = deps.explore ?? {};
  const dir = path.join(deps.dir, 'explore');
  fs.mkdirSync(dir, { recursive: true });
  const docCache = new Map();
  const listings = new Map(); // tree key → Promise of its repos, each with a Set of its files (a tree never changes)
  const docHosts = () => (Array.isArray(def().runtime?.docHosts) ? def().runtime.docHosts.filter((h) => typeof h === 'string' && /^[a-z0-9.-]{3,100}$/i.test(h)) : []);

  /** A tree's repos and their tracked files, listed once per tree. */
  function listing(co) {
    if (!listings.has(co.key)) {
      const value = Promise.all(co.repos.map(async (name) => {
        const rel = co.paths[name];
        const root = rel ? path.join(co.root, rel) : co.root;
        const files = await run('git', ['-C', root, 'ls-files', '-z'], { timeoutMs: 20_000 });
        if (files.code !== 0) return { name, path: rel, root, error: 'not checked out', files: [] };
        // a submodule is listed but can't be read: the view hides nothing, file() says why
        const list = files.stdout.split('\0').filter(Boolean);
        return { name, path: rel, root, sha: co.shas?.[name] ?? null, branch: repoBy(def(), name)?.defaultBranch ?? null, files: list, tracked: new Set(list) };
      }));
      listings.set(co.key, value);
      // a repo git couldn't list just now (a timeout, a lock) is listed again next time, not for as long as the tree lasts
      const drop = () => listings.get(co.key) === value && listings.delete(co.key);
      value.then((repos) => repos.some((r) => r.error) && drop(), drop);
      if (listings.size > 2) listings.delete(listings.keys().next().value); // source.mjs keeps two trees
    }
    return listings.get(co.key);
  }

  /** The listing entry of a repo of the project (by its name only), or a thrown reason. */
  const entryOf = (t, repoName) => {
    if (!def().repos.some((x) => x.name === repoName)) throw new Error(`no such repo: ${String(repoName).slice(0, 40)}`);
    const tr = t.find((x) => x.name === repoName);
    if (!tr?.tracked) throw new Error(`${String(repoName).slice(0, 40)} isn’t checked out`);
    return tr;
  };

  /** Runs `fn(checkout, listing)` on the repos at their default branches; the tree is kept until it is done. */
  async function withTree(fn, fresh = false) {
    const co = await source.main({ fresh });
    try {
      return await fn(co, await listing(co));
    } finally {
      co.release();
    }
  }

  async function tree(fresh = false) {
    return withTree(async (co, t) => ({ repos: t.map(({ tracked, root, ...r }) => r), error: co.error ?? null }), fresh);
  }

  /**
   * The text of a repo's tracked file `p` from its listing `tr`, or the reason it can't be shown: the one rule for
   * what the explorer reads (a file git tracks, not a link, under 1 MB, not binary), for files and walkthrough steps.
   */
  function trackedText(tr, p) {
    if (!tr?.tracked?.has(p)) return { why: 'only files git tracks are shown' };
    const text = checkoutFiles(tr.root).read(p);
    if (text == null) return { why: 'that file can’t be shown (a link, a folder, missing, or over 1 MB)' };
    if (text.slice(0, 8000).includes('\0')) return { why: 'that file is binary' };
    return { text };
  }

  /** A tracked file of a repo in listing `t`, or a thrown reason. */
  function readTracked(t, repoName, rel) {
    const r = entryOf(t, repoName);
    const p = tourPath(str(rel, 500));
    if (!p) throw new Error('not a file path');
    const { text, why } = trackedText(r, p);
    if (why) throw new Error(why);
    return { r, p, text };
  }

  /** A file's record of `kind` (chat, guide, visual) in the explorer's folder. */
  const recordFile = (r, p, kind) => path.join(dir, `${crypto.createHash('sha256').update(`${r.name}\n${p}`).digest('hex').slice(0, 24)}.${kind}.json`);
  const readRecord = (r, p, kind) => {
    try {
      return JSON.parse(fs.readFileSync(recordFile(r, p, kind), 'utf8'));
    } catch {
      return null;
    }
  };
  const writeRecord = (r, p, kind, data) => {
    try {
      writeJsonAtomic(recordFile(r, p, kind), data);
    } catch {
      // shown now; only its record is lost
    }
  };
  const readThread = (r, p) => readRecord(r, p, 'chat') ?? [];
  /** What every prompt starts from: the project, and where its repos are in the tree. */
  const context = (co) => ({ project: deps.project?.(), layout: layoutLine(co.paths) });
  /** One read-only model call from the tree's root, with secret files out of reach. */
  const callModel = async (co, { system, prompt, schema = null, minutes = cfg.minutes ?? 5, knob = 'explore.minutes' }) => {
    const answer = await askClaude({
      claude: deps.claude, system, prompt, model: cfg.model || deps.model, timeoutMs: minutes * 60_000, timeoutKnob: knob,
      env: deps.env, cwd: co.root, schema, tools: ['Read', 'Grep', 'Glob'], deny: co.deny,
    });
    onCost(answer.costUsd);
    return answer;
  };
  const blobOf = (text) => crypto.createHash('sha1').update(text).digest('hex');
  /** The file's key parts as last found, while the file is still what they were found in; else null. */
  const keptGuide = (r, p, blob) => {
    const kept = readRecord(r, p, 'guide');
    return kept?.blob === blob ? kept : null;
  };
  /** The file's diagrams as last drawn, while the file is still what they were drawn from; else none. */
  const keptVisuals = (r, p, blob) => {
    const kept = readRecord(r, p, 'visual');
    return kept?.blob === blob ? kept.items : {};
  };

  async function file(repoName, rel) {
    return withTree(async (co, t) => {
      const { r, p, text } = readTracked(t, repoName, rel);
      const blob = blobOf(text);
      // the key parts come along when they're known, so marking them again needs no second request
      return { repo: r.name, path: p, text: redact(text), blob, thread: readThread(r, p), guide: keptGuide(r, p, blob), visuals: keptVisuals(r, p, blob), lens: suggestFileLens(p, text) };
    });
  }

  const busy = new Set(); // `repo\npath` with a question on its way: one per file at a time

  async function ask({ repo: repoName, path: rel, question, selection, teach = false }) {
    return withTree(async (co, t) => {
      const { r, p, text } = readTracked(t, repoName, rel);
      const q = teach ? 'Teach me' : str(question, MAX_QUESTION);
      if (!q) throw new Error('type a question first');
      const sel = cleanSelection(selection);
      const key = `${r.name}\n${p}`;
      if (busy.has(key)) throw new Error('the last question about this file is still being answered');
      busy.add(key);
      const thread = readThread(r, p);
      const entry = { q: redact(q), at: Date.now(), ...(teach && { teach: true }), ...(sel && { sel: { ...sel, text: redact(sel.text) } }) };
      try {
        const prompt = explorePrompt({ ...context(co), repo: r, file: p, text, selection: sel, thread, question: q, mode: teach ? 'teach' : 'ask' });
        const answer = await callModel(co, { system: teach ? deps.teachSystem : deps.askSystem, prompt, schema: teach ? TEACH_SCHEMA : null });
        if (teach) {
          const lesson = cleanLesson(answer.out);
          lesson.docs = await checkDocs(answer.out?.docs, { fetchFn: deps.fetchFn, cache: docCache, hosts: docHosts() });
          // each text redacted on its own: in JSON a secret with a quote or a backslash is escaped, and wouldn't match
          entry.lesson = JSON.parse(JSON.stringify(lesson), (k, v) => (typeof v === 'string' ? redact(v) : v));
        } else entry.a = redact(answer.text);
      } catch (err) {
        entry.error = redact(String(err.message ?? err).slice(0, 300));
      } finally {
        busy.delete(key);
      }
      thread.push(entry);
      writeRecord(r, p, 'chat', thread.slice(-THREAD_KEPT));
      return { thread: thread.slice(-THREAD_KEPT) };
    });
  }

  const guiding = new Map(); // `repo\npath\nblob` → the key parts on their way: a second press waits for the same answer

  /** The file's key parts: from the record while the file is unchanged (unless `force`), else from the model. */
  async function guide({ repo: repoName, path: rel, force = false }) {
    return withTree(async (co, t) => {
      const { r, p, text } = readTracked(t, repoName, rel);
      const blob = blobOf(text);
      const kept = !force && keptGuide(r, p, blob);
      if (kept) return kept;
      const key = `${r.name}\n${p}\n${blob}`;
      if (!guiding.has(key)) {
        guiding.set(key, (async () => {
          const answer = await callModel(co, { system: deps.guideSystem, prompt: explorePrompt({ ...context(co), repo: r, file: p, text, mode: 'guide' }), schema: GUIDE_SCHEMA });
          // each text redacted on its own: in JSON a secret with a quote or a backslash is escaped, and wouldn't match
          const g = placeGuide(answer.out, text);
          const out = {
            blob, at: Date.now(), summary: redact(g.summary), stack: g.stack.map((x) => redact(x)), dropped: g.dropped,
            items: g.items.map((k) => ({ ...k, name: redact(k.name), what: redact(k.what), why: redact(k.why), concept: redact(k.concept) })),
          };
          writeRecord(r, p, 'guide', out);
          return out;
        })().finally(() => guiding.delete(key)));
      }
      return guiding.get(key);
    });
  }

  /**
   * The tree's tracked files by their path from its root (`web/src/x.tsx`), as a diagram's nodes name them: `read` →
   * the text or null, `exists`, `locate`. A child repo's files are its own, never the root repo's (they aren't in its
   * listing), and a file git doesn't track is not there.
   */
  function workspace(co, t) {
    const files = new Map(t.map((r) => [r.name, { r, files: checkoutFiles(r.root) }]));
    const inRepo = (p) => {
      const x = files.get(repoOf(p, co.paths));
      return x?.r.tracked ? { x, rel: x.r.path ? p.slice(x.r.path.length + 1) : p } : null;
    };
    const locate = (p) => {
      const at = inRepo(p);
      return at?.x.r.tracked.has(at.rel) ? at : null;
    };
    // a folder git tracks files in (a package node) is there too, as the Changes view's checkout says
    const isFolder = (p) => {
      const at = inRepo(p);
      return !!at?.rel && foldersOf(at.x.r).has(at.rel);
    };
    return { locate, read: (p) => { const at = locate(p); return at ? at.x.files.read(at.rel) : null; }, exists: (p) => !!locate(p) || isFolder(p) };
  }

  const drawing = new Map(); // `repo\npath\nblob\nview` → the diagram on its way: a second press waits for the same one

  /** A diagram of the file (or the selected lines) in one view, from the record unless `force`, else drawn. */
  async function visualize({ repo: repoName, path: rel, lens, selection, force = false }) {
    if (!LENSES.includes(lens)) throw new Error(`no such view: ${String(lens).slice(0, 40)}`);
    return withTree(async (co, t) => {
      const { r, p, text } = readTracked(t, repoName, rel);
      const blob = blobOf(text);
      const sel = cleanSelection(selection);
      if (selection && !sel?.from) throw new Error('select some lines of code to draw them');
      const view = sel ? `${lens}:${sel.from}-${sel.to}` : lens;
      const kept = keptVisuals(r, p, blob);
      if (!force && kept[view]) return { blob, visuals: kept };
      const key = `${r.name}\n${p}\n${blob}\n${view}`;
      if (!drawing.has(key)) {
        drawing.set(key, (async () => {
          const answer = await callModel(co, { system: deps.visualSystem, prompt: explorePrompt({ ...context(co), repo: r, file: p, text, selection: sel, mode: 'visual', lens }), schema: VISUAL_SCHEMA });
          const ws = workspace(co, t);
          const full = r.path ? `${r.path}/${p}` : p;
          // nothing changed (an empty diff index): a diagram of the code as it is
          const drawn = drawGraph(answer.out, {
            lens, read: ws.read, exists: ws.exists, index: new Map(), paths: co.paths, redact,
            mark: (g) => {
              for (const n of g.nodes) {
                // what is drawn from: the open file (or its selected lines), set apart like a change is in the Changes view
                if (n.file === full && (!sel || (n.line <= sel.to && (n.endLine || n.line) >= sel.from))) n.state = 'here';
                // the repo and path a click opens
                const at = n.file && ws.locate(n.file);
                if (at) Object.assign(n, { repo: at.x.r.name, rel: at.rel });
              }
            },
          });
          if (sel) Object.assign(drawn, { from: sel.from, to: sel.to });
          // read again now: another view may have been drawn meanwhile. The whole file's views stay; of the selections, the latest
          const items = { ...keptVisuals(r, p, blob), [view]: drawn };
          const order = Object.keys(items).sort((a, b) => (a.includes(':') - b.includes(':')) || items[b].at - items[a].at);
          const all = Object.fromEntries(order.slice(0, MAX_DRAWN).map((k) => [k, items[k]]));
          writeRecord(r, p, 'visual', { blob, items: all });
          return { blob, visuals: all };
        })().finally(() => drawing.delete(key)));
      }
      return drawing.get(key);
    });
  }

  /**
   * Where the file is used in its repo, without a model: the files that import it (TypeScript and JavaScript, through
   * relative paths and the tsconfig's aliases) or use the class (Java), each with its lines that use it, and one
   * typical use to show as an example. Other files: { supported: false }.
   */
  async function usages(repoName, rel) {
    return withTree(async (co, t) => {
      const { r, p, text } = readTracked(t, repoName, rel);
      const java = p.endsWith('.java');
      if (!java && !SCRIPT.test(p)) return { supported: false, users: [] };
      const files = checkoutFiles(r.root);
      const texts = new Map(); // each file read once: the finders and the example share it
      const read = (f) => {
        if (!texts.has(f)) texts.set(f, r.tracked.has(f) ? files.read(f) : null);
        return texts.get(f);
      };
      const stem = java ? path.posix.basename(p, '.java') : importStem(p);
      const globs = java ? ['*.java'] : ['*.ts', '*.tsx', '*.js', '*.jsx', '*.mjs', '*.cjs'];
      const g = await run('git', ['-C', r.root, 'grep', '-n', '-I', '--no-color', ...(java ? ['-w'] : []), '-F', '-e', stem, '--', ...globs], { timeoutMs: 20_000 });
      // 1 is no match; anything else (an error, or killed on the timeout: -1) is no answer, not "nothing uses it"
      if (g.code !== 0 && g.code !== 1) throw new Error('couldn’t search the repo');
      const hits = g.stdout.split('\n').filter(Boolean);
      const users = java ? javaUsers({ target: p, text, hits, read }) : scriptUsers({ target: p, hits, read, aliases: tsAliases(read('tsconfig.json')) });
      users.sort((a, b) => TEST_FILE.test(a.path) - TEST_FILE.test(b.path) || a.path.localeCompare(b.path));
      const ex = pickExample(users);
      let example = null;
      if (ex) {
        const lines = (read(ex.path) ?? '').replace(/\n$/, '').split('\n');
        const from = Math.max(1, ex.line - 3), to = Math.min(lines.length, ex.line + 5);
        example = { path: ex.path, line: ex.line, from, code: redact(lines.slice(from - 1, to).join('\n')) };
      }
      return {
        supported: true, repo: r.name, java, reached: users.length ? null : reachedBy(p),
        users: users.slice(0, MAX_USERS).map((u) => ({ path: u.path, reexport: !!u.reexport, count: u.uses.length, uses: u.uses.slice(0, USES_SHOWN).map((x) => ({ line: x.line, text: redact(x.text.trim().slice(0, 200)) })) })),
        more: Math.max(0, users.length - MAX_USERS),
        example,
      };
    });
  }

  // ---------- Walkthroughs (tours.mjs) ----------

  const tourDir = path.join(dir, 'tours');
  fs.mkdirSync(tourDir, { recursive: true });
  const tourFile = (repo, topic) => path.join(tourDir, `${repo}.${topic}.json`); // both checked against the catalog first
  const writing = new Map(); // `repo\ntopic` → the walkthrough on its way: a second press waits for the same one
  const tourErrors = new Map(); // `repo\ntopic` → why the last write failed, until one succeeds

  /** The project's own topics (tours.json next to its project.json), read on every look: you may edit it any time. */
  function ownTopics() {
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(deps.dir, 'tours.json'), 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') return { topics: [], errors: [`tours.json: ${String(err.message).slice(0, 120)}`] };
    }
    return cleanTopics(raw, def().repos.map((r) => r.name));
  }
  const signals = new WeakMap(); // a listing entry → signalsOf its files
  /** What a repo offers, from its listing entry: the topics, the project's own included, and why some of those were left out. */
  function catalog(tr) {
    if (!signals.has(tr)) signals.set(tr, signalsOf(tr.files));
    const d = def();
    const own = ownTopics();
    const repo = { name: tr.name, root: d.root === tr.name, many: d.repos.length > 1 };
    return { repo, signals: signals.get(tr), own };
  }

  /**
   * What is at a repo's path, for checking a walkthrough's steps: { file: text } for a tracked text file, { folder:
   * Map of entry name → 'file' | 'folder' } for a folder with tracked files ('' is the root), else null. Only what git
   * tracks, as readTracked: a step can't lead into a secret or out of the repo.
   */
  const folderIndex = new WeakMap(); // a repo's listing → its folders, each with its entries' kinds ('' is the root)
  const foldersOf = (tr) => {
    if (!folderIndex.has(tr)) {
      const dirs = new Map();
      for (const f of tr.files) {
        const parts = f.split('/');
        for (let i = 0; i < parts.length; i++) {
          const d = parts.slice(0, i).join('/');
          if (!dirs.has(d)) dirs.set(d, new Map());
          dirs.get(d).set(parts[i], i === parts.length - 1 ? 'file' : 'folder');
        }
      }
      folderIndex.set(tr, dirs);
    }
    return folderIndex.get(tr);
  };
  function lookerOf(t) {
    return (repoName, p) => {
      const tr = t.find((x) => x.name === repoName);
      if (!tr?.tracked) return null;
      if (p && tr.tracked.has(p)) {
        const { text } = trackedText(tr, p);
        return text == null ? null : { file: text };
      }
      const entries = foldersOf(tr).get(p);
      return entries ? { folder: entries } : null;
    };
  }

  /**
   * A kept walkthrough against the code as it is now: each step's lines found again by its anchor, a step whose folder
   * or file is gone left out. `stale` when a step's file changed or a step was lost since it was written.
   */
  function freshen(rec, look) {
    let stale = false;
    const steps = [];
    for (const s of rec.steps) {
      const at = look(s.repo, s.path);
      if (!at || !!at.folder !== (s.kind === 'folder')) {
        stale = true;
        continue;
      }
      if (at.folder) {
        // a named entry that left the folder is left out, as placeTour does when it is written; each one kept says
        // whether it is a file or a folder, so the player needn't wait for the Code view's file list to tell
        const children = s.children?.flatMap((c) => (at.folder.has(c.name) ? [{ ...c, kind: at.folder.get(c.name) }] : []));
        if (children && children.length !== s.children.length) stale = true;
        steps.push(children ? { ...s, children } : s);
        continue;
      }
      if (blobOf(at.file) === s.blob) {
        steps.push(s);
        continue;
      }
      stale = true;
      const span = s.kind === 'lines' && placeAnchor(at.file, s.anchor, s.line, s.end);
      steps.push(s.kind !== 'lines' ? s : span ? { ...s, ...span } : { ...s, kind: 'file', line: undefined, end: undefined });
    }
    return { ...rec, steps, stale };
  }

  const readTour = (repo, topic) => {
    try {
      const rec = JSON.parse(fs.readFileSync(tourFile(repo, topic), 'utf8'));
      return Array.isArray(rec?.steps) ? rec : null; // a damaged record reads as unwritten, not as a failed list
    } catch {
      return null;
    }
  };

  const freshened = new WeakMap(); // a listing → `repo\ntopic\nwritten` → the catalog's view of a kept walkthrough
  /** A kept walkthrough as the code is now (freshen), worked out once per tree and write: it reads and hashes every step's file. */
  function freshOf(t, rec) {
    if (!freshened.has(t)) freshened.set(t, new Map());
    const seen = freshened.get(t);
    const fk = `${rec.repo}\n${rec.topic}\n${rec.at}`;
    if (!seen.has(fk)) seen.set(fk, freshen(rec, lookerOf(t)));
    return seen.get(fk);
  }

  /** The repo's listing entry and its topic `id`, or a thrown reason. */
  function topicIn(t, repoName, id) {
    const tr = entryOf(t, repoName);
    const { repo, signals: sig, own } = catalog(tr);
    return { tr, x: topicOf(repo, sig, own.topics, id) };
  }

  function toursOf(t, repoName) {
    const tr = entryOf(t, repoName);
    const { repo, signals: sig, own } = catalog(tr);
    return {
      repo: tr.name,
      errors: own.errors,
      topics: topicsFor(repo, sig, own.topics).map((x) => {
        const key = `${tr.name}\n${x.id}`;
        const rec = readTour(tr.name, x.id);
        const fresh = rec && freshOf(t, rec);
        return {
          id: x.id, title: x.title, blurb: x.blurb, own: !!x.own, writing: writing.has(key), error: tourErrors.get(key) ?? null,
          ...(fresh && { at: fresh.at, steps: fresh.steps.length, stale: fresh.stale }),
        };
      }),
    };
  }
  const tours = (repoName) => withTree(async (co, t) => toursOf(t, repoName));

  async function tour({ repo: repoName, topic }) {
    return withTree(async (co, t) => {
      const { tr, x } = topicIn(t, repoName, topic);
      const rec = readTour(tr.name, x.id);
      return rec && { ...freshOf(t, rec), title: x.title };
    });
  }

  async function writeTour({ repo: repoName, topic, force = false }) {
    return withTree(async (co, t) => {
      const { tr, x } = topicIn(t, repoName, topic);
      const key = `${tr.name}\n${x.id}`;
      if (!writing.has(key) && (force || !readTour(tr.name, x.id))) {
        tourErrors.delete(key);
        // the write takes minutes: it holds a tree of its own, not this request's
        const job = withTree(async (co2, t2) => {
          const tr2 = entryOf(t2, tr.name);
          const t0 = Date.now();
          const names = co2.repos;
          const answer = await callModel(co2, {
            system: deps.tourSystem, schema: tourSchema(names), minutes: cfg.tourMinutes ?? 10, knob: 'explore.tourMinutes',
            prompt: tourPrompt({ ...context(co2), repo: tr2, branch: tr2.branch, topic: x, outline: outlineOf(tr2.files) }),
          });
          const look = lookerOf(t2);
          const placed = placeTour(answer.out, { look, place: placeAnchor, repos: names });
          if (placed.steps.length < MIN_STEPS) throw new Error(`the walkthrough came back with ${placed.steps.length} step${placed.steps.length === 1 ? '' : 's'} that could be found in the code; try again`);
          // each text redacted on its own: in JSON a secret with a quote or a backslash is escaped, and wouldn't match
          const steps = await Promise.all(placed.steps.map(async (s) => {
            const at = look(s.repo, s.path);
            return {
              ...s, title: redact(s.title), say: redact(s.say), notice: s.notice.map((n) => redact(n)), concept: redact(s.concept),
              docs: (await checkDocs(s.docs, { fetchFn: deps.fetchFn, cache: docCache, hosts: docHosts() })).map((d) => ({ ...d, title: redact(d.title) })),
              ...(s.children && { children: s.children.map((c) => ({ name: c.name, what: redact(c.what) })) }),
              ...(at?.file != null && { blob: blobOf(at.file) }),
            };
          }));
          const rec = {
            repo: tr2.name, topic: x.id, at: Date.now(), ms: Date.now() - t0, costUsd: answer.costUsd ?? 0, dropped: placed.dropped,
            intro: redact(placed.intro), recap: redact(placed.recap), tryIt: placed.tryIt.map((y) => ({ ...y, task: redact(y.task) })), steps,
          };
          writeJsonAtomic(tourFile(tr2.name, x.id), rec);
          return rec;
        }).catch((err) => {
          tourErrors.set(key, redact(String(err.message ?? err).slice(0, 300)));
        }).finally(() => writing.delete(key));
        writing.set(key, job);
      }
      return toursOf(t, tr.name);
    });
  }

  return { tree, file, ask, guide, visualize, usages, tours, tour, writeTour, writing: (repo, topic) => writing.get(`${repo}\n${topic}`) };
}
