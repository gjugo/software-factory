// Walkthroughs in the Code view: a senior developer leading a newcomer through one topic of a repo (how it is laid
// out, the life of a request, sign-in…), step by step, folder by folder and file by file. The model writes a
// walkthrough once; this module owns what may be in it: every step names a folder or a file git tracks, its lines are
// found again in the code as it is today, and its documentation links are checked (explore.mjs). Pure functions here;
// explore.mjs reads the files, calls the model and keeps the result.
//
// The topics are the factory's, written for no stack in particular; which a repo offers follows from its files
// (signalsOf). A project adds its own in tours.json, next to its project.json (cleanTopics).
import { SLUG_RE } from './projects.mjs';
import { str } from './util.mjs';

export const MIN_STEPS = 3;
const MAX_STEPS = 12;
const MAX_EXTRAS = 20;

const UI_FILE = /\.(tsx|jsx|vue|svelte|astro|html?|css|scss|sass|less|erb|cshtml|razor|blade\.php|dart|swift|kt)$/;
const UI_DIR = /(^|\/)(components?|pages|views|screens|layouts|templates|app|public|static|styles)\//;
const SERVER = /(^|\/)(api|routes?|controllers?|handlers?|resources?|endpoints?|server|services?|middlewares?)(\/|\.)|(Controller|Resource|Handler|Router|Service)\.\w+$|(^|\/)(main|app|server)\.(go|py|rb|java|kt|cs|rs|ts|js|mjs)$/;
const DB = /(^|\/)(migrations?|db|database|schema|entities|entity|models?|repositor(y|ies)|prisma)(\/|\.)|\.sql$|schema\.prisma$|(Entity|Repository)\.\w+$/;
const I18N = /(^|\/)(locales?|i18n|l10n|lang|translations?|messages)\/|\.(po|pot|xlf|xliff|arb)$|(^|\/)messages[._-][\w-]+\.(json|properties|ya?ml)$/;
const TESTS = /(^|\/)(tests?|__tests__|spec|specs|e2e|cypress|playwright)\/|[._-](test|spec)\.\w+$|Tests?\.\w+$|_test\.(go|py)$/;
const DEPLOY = /(^|\/)(Dockerfile|docker-compose[\w.-]*\.ya?ml|compose\.ya?ml|Procfile|fly\.toml|vercel\.json|netlify\.toml|render\.yaml|app\.yaml|cloudbuild[\w.-]*\.ya?ml|Jenkinsfile|\.gitlab-ci\.yml)$|(^|\/)(\.github\/workflows|k8s|kubernetes|helm|terraform|infra|deploy|\.circleci)\//;
const AUTH = /(auth|login|signin|sign-in|session|permission|role|guard|policy|policies|oauth|jwt|passport|security)/i;

/**
 * What a repo's tracked files show it has, for which topics it offers: ui, server, db, i18n, tests, deploy, auth. A
 * cheap guess from paths alone; a topic it gets wrong is still a walk of what is there (the prompt says so).
 */
export function signalsOf(files) {
  const has = (re) => files.some((f) => re.test(f));
  return {
    ui: files.filter((f) => UI_FILE.test(f) || UI_DIR.test(f)).length >= 3,
    server: has(SERVER),
    db: has(DB),
    i18n: has(I18N),
    tests: has(TESTS),
    deploy: has(DEPLOY),
    auth: has(AUTH),
  };
}

/**
 * The topics a walkthrough can cover, in the order a newcomer would take them. `when(signals, repo)`: whether a repo
 * offers it (`repo.root`: the project's root repo, with the others inside it; `repo.many`: the project has several).
 * `brief`: what the mentor must cover, given to the model as the assignment.
 */
export const TOPICS = [
  {
    id: 'map', title: 'Map of the project', when: () => true,
    blurb: 'The folders that matter, the main config files and the few dependencies everything rests on.',
    brief: `Give the lay of the land. Walk the folder tree from the root down, one step per folder that matters (skip
folders a newcomer can ignore, and say they can), and say what lives in each and why it is there. Then the main
config files: the build or package file (package.json, pom.xml, pyproject.toml, go.mod, a .csproj, Cargo.toml…),
naming ONLY the main dependencies the app is built on (the framework, the UI library, the database layer, testing) and
what each is for, then the other config that shapes the app (compiler or bundler config, an example environment file,
a Dockerfile, a Makefile or scripts). End with how to run it locally (the script or command, pointing at where it is
defined).`,
  },
  {
    id: 'request', title: 'Life of a request', when: (s) => s.server || s.ui,
    blurb: 'One page or call followed from where it starts through the code to the data and back.',
    brief: `Follow ONE real, typical request end to end, in the order it travels: where it starts (a page the user
opens, a button, an HTTP call, a command, a scheduled job), the route or handler that receives it, anything it passes
on the way in (middleware, filters, auth), the code that does the work, where data is read or written, and how the
answer goes back out and is shown. When the request crosses into another of the project's repos, follow it there and
name that repo on the step.`,
  },
  {
    id: 'crud', title: 'Create, update, delete and validation', when: (s) => s.server || s.db,
    blurb: 'How one real thing is created, changed and removed, and where each rule that checks the input lives.',
    brief: `Pick ONE real thing the app manages and show how it is created, updated and deleted: the form or the
request (its fields and any client-side validation), what happens on submit, the endpoint or handler, the input's
validation, the code that does the work and its transaction, where it is stored, and how an error comes back to the
user. Point at every place a rule checks the input, and say why the same rule may be checked in two places.`,
  },
  {
    id: 'auth', title: 'Sign-in and permissions', when: (s) => s.auth && (s.server || s.ui),
    blurb: 'Who you are (authentication) and what you may do (authorization), from the sign-in to the permission check.',
    brief: `Explain authentication and authorization separately. Authentication: how a user signs in, where the token or
session is created, stored and sent with each request, and how the server verifies it. Authorization: where roles or
ownership are checked (route protection, middleware, decorators or annotations, owner checks in the code that does the
work), and what happens when a check fails. Show the one check a newcomer is most likely to forget.`,
  },
  {
    id: 'core', title: 'The business core', when: (s) => s.server || s.db,
    blurb: 'The code that holds the real rules of the domain, and why it lives where it does.',
    brief: `Show where the business rules live, the code that would hurt most to get wrong: the central things the app
deals with, their states and who may change them, any calculation that matters (prices, totals, limits, schedules),
and what follows from a change (notifications, jobs). Explain each rule in business words first, then the code that
enforces it, and why it lives where it does.`,
  },
  {
    id: 'data', title: 'Data model and database', when: (s) => s.db,
    blurb: 'The central data and its relations, how the schema changes, queries and transactions.',
    brief: `Explain how data is stored: the central tables, documents or entities and how they relate, where the schema
is created and changed (migrations), how data is read and written (an ORM, a query builder, plain SQL), soft delete if
used, transactions, and anything a newcomer will trip over.`,
  },
  {
    id: 'routing', title: 'Pages, routing and layouts', when: (s) => s.ui,
    blurb: 'How a URL becomes a screen: the router, shared layouts, and where data is loaded.',
    brief: `Explain how a URL or a navigation becomes a screen: how routes are declared (folders or a route table),
dynamic segments, the layouts and what they share, loading and error states, where data is loaded for a page, and
anything that rewrites or guards routes.`,
  },
  {
    id: 'ui', title: 'UI building blocks and styling', when: (s) => s.ui,
    blurb: 'Design tokens and global styles, the shared components and how a form is built.',
    brief: `Show how the screens are built: where the design tokens and global styles are, the styling approach and how
it is set up, the shared components and how a screen is composed from them, the form pattern, the shared dialogs and
notifications, and icons.`,
  },
  {
    id: 'seo', title: 'SEO and analytics', when: (s) => s.ui && s.server,
    blurb: 'Page titles and metadata, the sitemap and robots rules, structured data, consent and analytics events.',
    brief: `Show how pages are made findable and measured: page metadata (titles, descriptions, Open Graph, canonical
and alternate languages), sitemap and robots, structured data if any, any cookie consent and how it gates analytics,
and where analytics events are sent and named. If the app has none of this, say so and show what it has.`,
  },
  {
    id: 'i18n', title: 'Translations', when: (s) => s.i18n,
    blurb: 'How every text exists in each language, and how the language is chosen.',
    brief: `Explain how the app is translated: the library or setup, the message files and how the code reads a
message, how the language is chosen, localized URLs or formats if any, and how to add a new text without breaking the
other languages (and any test that guards it).`,
  },
  {
    id: 'services', title: 'Outside services', when: (s) => s.server || s.ui,
    blurb: 'The outside services the app talks to: where each is called and how it is faked locally.',
    brief: `Show each outside service the app talks to (payments, email, storage, search, analytics, other APIs): where
its client is configured, the one place it is called from, how callbacks or webhooks come back if any, and how each is
stubbed or switched off locally and in tests.`,
  },
  {
    id: 'config', title: 'Config, errors and logging', when: () => true,
    blurb: 'Environment variables and settings, how errors are caught and shown, and what gets logged.',
    brief: `Explain how the app is configured per environment (environment variables, settings files, which values are
secret and where they come from), how errors are caught, mapped and shown to the user, and what is logged and where.`,
  },
  {
    id: 'tests', title: 'Tests', when: (s) => s.tests,
    blurb: 'The kinds of tests, a typical one of each, and how to run them.',
    brief: `Show the test setup: the kinds of tests (unit, integration, end-to-end), where each lives and how it is
configured, one typical test of each kind walked through, the test data or fixtures, and the commands that run them.`,
  },
  {
    id: 'deploy', title: 'Build and deploy', when: (s) => s.deploy,
    blurb: 'From a commit to a running app: the build, the CI workflows and where it is deployed.',
    brief: `Follow the code from a commit to production: the build, any container image, the CI workflows, the deploy
configuration and where it runs, and how a change reaches staging and production.`,
  },
  {
    id: 'workspace', title: 'The workspace', when: (s, repo) => repo.root && repo.many,
    blurb: 'How the project’s repos fit together inside this one, and what lives at the top.',
    brief: `Explain the workspace: how the project's other repos sit inside this one and why, what each is for, the
scripts and files at the top that tie them together, and any docs or planning kept here.`,
  },
];

/**
 * A project's own topics from its tours.json, checked: [{ id, title, blurb?, brief, repos? }]. `repos`: names of the
 * project's repos (none: every repo). Returns { topics, errors }: a bad entry is left out and said why, never thrown.
 */
export function cleanTopics(raw, repoNames) {
  const errors = [];
  const topics = [];
  if (raw == null) return { topics, errors };
  if (!Array.isArray(raw)) return { topics, errors: ['tours.json: a list of topics, [{ "id", "title", "brief" }]'] };
  for (const [i, t] of raw.slice(0, MAX_EXTRAS).entries()) {
    const id = String(t?.id ?? '');
    const at = `tours.json #${i + 1}`;
    // a slug's shape: the id becomes part of a file name (explore.mjs → tourFile)
    if (!SLUG_RE.test(id)) errors.push(`${at}: id is lower-case letters, digits and -`);
    else if (TOPICS.some((x) => x.id === id) || topics.some((x) => x.id === id)) errors.push(`${at}: the id "${id}" is taken`);
    else if (!str(t.title, 80) || !str(t.brief, 3000)) errors.push(`${at}: a title and a brief are needed`);
    else {
      const repos = Array.isArray(t.repos) ? t.repos.filter((n) => repoNames.includes(n)) : repoNames;
      if (Array.isArray(t.repos) && repos.length !== t.repos.length) errors.push(`${at}: unknown repo left out`);
      topics.push({ id, title: str(t.title, 80), blurb: str(t.blurb, 300), brief: str(t.brief, 3000), repos, own: true });
    }
  }
  if (raw.length > MAX_EXTRAS) errors.push(`tours.json: only the first ${MAX_EXTRAS} topics are offered`);
  return { topics, errors };
}

/**
 * The topics a repo offers: the factory's that fit its files, then the project's own. `repo`: { name, root, many };
 * `signals`: signalsOf its files; `extras`: cleanTopics(...).topics.
 */
export const topicsFor = (repo, signals, extras = []) => [
  ...TOPICS.filter((t) => t.when(signals, repo)),
  ...extras.filter((t) => t.repos.includes(repo.name)),
];

/** The topic `id` a repo offers, or a thrown reason. */
export function topicOf(repo, signals, extras, id) {
  const t = topicsFor(repo, signals, extras).find((x) => x.id === id);
  if (t) return t;
  const known = [...TOPICS, ...extras].find((x) => x.id === id);
  throw new Error(known ? `${known.title} isn’t offered for ${String(repo.name).slice(0, 40)}` : `no such walkthrough: ${String(id).slice(0, 40)}`);
}

/** Documentation links as the model gives them (checked by explore.mjs's checkDocs): Teach me's and a step's. */
export const DOCS = {
  type: 'array',
  maxItems: 3,
  items: { type: 'object', required: ['title', 'url'], properties: { title: { type: 'string' }, url: { type: 'string', description: 'A page on the official documentation site.' } } },
};

/** The walkthrough's JSON (passed to `claude --json-schema`); `repos`: the project's repo names. */
export const tourSchema = (repos) => ({
  type: 'object',
  required: ['intro', 'steps', 'recap'],
  properties: {
    intro: { type: 'string', description: 'What this walkthrough shows and why it matters, as the mentor would open it: 2 or 3 short sentences.' },
    steps: {
      type: 'array',
      maxItems: MAX_STEPS,
      items: {
        type: 'object',
        required: ['title', 'repo', 'path', 'kind', 'say'],
        properties: {
          title: { type: 'string', description: 'A short heading, at most 6 words: "The app folder", "Where the order is saved".' },
          repo: { type: 'string', enum: repos, description: 'The repo the folder or file is in.' },
          path: { type: 'string', description: 'The folder or file, from that repo\'s root, as git lists it (src/app/layout.tsx); "" for the repo\'s root folder.' },
          kind: { type: 'string', enum: ['folder', 'file', 'lines'], description: 'folder: a folder; file: a whole file; lines: some lines of a file, found by anchor.' },
          anchor: { type: 'string', description: 'For lines: the identifier or exact text on the first line to show, as written in the code (createOrder, "dependencies", DATABASE_URL).' },
          line: { type: 'integer', description: 'For lines: the line the anchor is on.' },
          end: { type: 'integer', description: 'For lines: the last line to show.' },
          say: { type: 'string', description: 'What the mentor says here: what it is, why it is built this way, how it connects to the step before. At most 120 words, plain words; `path:line` in backticks to point.' },
          notice: { type: 'array', maxItems: 3, items: { type: 'string' }, description: 'What to look for in the code on screen: 1 to 3 short bullets.' },
          concept: { type: 'string', description: 'The official concept this step shows (a React hook, a middleware, a database migration), when there is one; else empty.' },
          docs: DOCS,
          children: {
            type: 'array',
            maxItems: 10,
            description: 'For a folder: the entries in it worth knowing, each with what it holds.',
            items: { type: 'object', required: ['name', 'what'], properties: { name: { type: 'string', description: 'The entry\'s name inside the folder, no slashes.' }, what: { type: 'string', description: 'At most 12 words.' } } },
          },
        },
      },
    },
    recap: { type: 'string', description: 'What to remember: 2 to 4 short sentences.' },
    tryIt: {
      type: 'array',
      maxItems: 3,
      description: 'Small tasks to try alone, to check you understood.',
      items: { type: 'object', required: ['task'], properties: { task: { type: 'string', description: 'One task, one or two sentences.' }, repo: { type: 'string', enum: repos }, path: { type: 'string', description: 'The file to start from, if any.' } } },
    },
  },
});

/**
 * The prompt for one walkthrough: the project, the repo, its folders (so the model starts from the real layout instead
 * of guessing), and the topic's brief. `layout`: where each repo sits in the current directory (visual.mjs layoutLine).
 */
export function tourPrompt({ project, layout, repo, branch, topic, outline }) {
  return [
    ...(project ? [`## The project\n\n${project}`] : []),
    `## The repo\n\n${repo.name}${branch ? ` (branch ${branch})` : ''}, ${repo.path ? `in the folder \`${repo.path}/\`` : 'at the root of the current directory'}. The current directory holds the project's repos at their default branches (${layout}); Read, Grep and Glob work there. A step's \`path\` is from ITS repo's root, without the repo's folder.`,
    `## Its folders (tracked files per folder)\n\n${outline}`,
    `## The walkthrough: ${topic.title}\n\n${topic.brief}`,
  ].join('\n\n');
}

/**
 * The folders of a repo's tracked files, three levels deep with their file counts, and the root's own files: a map the
 * model starts from. At most `max` lines: the deepest level goes first, so a big repo keeps every top folder (src/
 * isn't cut for coming late in the alphabet).
 */
export function outlineOf(files, max = 160) {
  const dirs = new Map();
  const rootFiles = [];
  for (const f of files) {
    const parts = f.split('/');
    if (parts.length === 1) rootFiles.push(f);
    for (let d = 1; d <= Math.min(3, parts.length - 1); d++) {
      const k = parts.slice(0, d).join('/');
      dirs.set(k, (dirs.get(k) ?? 0) + 1);
    }
  }
  let kept = [...dirs].map(([d, n]) => ({ d, n, depth: d.split('/').length }));
  const all = kept.length;
  for (let depth = 3; kept.length > max && depth > 1; depth--) kept = kept.filter((x) => x.depth < depth);
  const lines = kept.sort((a, b) => a.d.localeCompare(b.d)).map(({ d, n, depth }) => `${'  '.repeat(depth - 1)}${d.split('/').at(-1)}/ (${n})`);
  const out = [...lines.slice(0, max), ...(all > Math.min(lines.length, max) ? [`… ${all - Math.min(lines.length, max)} more folders`] : [])];
  return `${out.join('\n')}\n\nFiles at the root: ${rootFiles.slice(0, 60).join(', ')}${rootFiles.length > 60 ? ' …' : ''}`;
}

/** A folder or file path from a repo's root ('' for the root), or null when it could leave it. */
export function tourPath(p) {
  // only a leading `./` goes: a dot that starts a name (.github, .env.example) is part of it
  const s = String(p ?? '').trim().replace(/^(?:\.\/+)+/, '').replace(/\/+$/, '');
  if (!s || s === '.') return '';
  if (s.length > 500 || s.startsWith('/') || s.includes('\\') || s.includes('\0') || s.split('/').some((x) => x === '..' || x === '.' || !x)) return null;
  return s;
}

/**
 * A walkthrough as the model wrote it, each step checked against the code: `look(repo, path)` says what is there,
 * `{ file: text }` for a tracked text file, `{ folder: Map of entry name → kind }` for a folder with tracked files, or null.
 * - A step in no known repo, on a path that isn't there, or whose kind doesn't match what is there, is dropped.
 * - A lines step's range is found again by its anchor (`place(text, anchor, line, end)` → { line, end } or null);
 *   one whose anchor isn't in the file shows the whole file instead.
 * - A folder's children that aren't in it are dropped.
 * `repos`: the project's repo names. Returns { intro, steps, recap, tryIt, dropped }; the steps' docs are left to
 * checkDocs.
 */
export function placeTour(out, { look, place, repos }) {
  const steps = [];
  let dropped = 0;
  for (const raw of Array.isArray(out?.steps) ? out.steps.slice(0, MAX_STEPS * 2) : []) {
    if (steps.length >= MAX_STEPS) break;
    const repo = repos.includes(raw?.repo) ? raw.repo : null;
    const p = tourPath(raw?.path);
    const at = repo && p != null ? look(repo, p) : null;
    // what is there must be what the model said: a folder, or a file (whole or some lines)
    if (!at || !!at.folder !== (raw.kind === 'folder')) {
      dropped++;
      continue;
    }
    const kind = at.folder ? 'folder' : raw.kind === 'lines' ? 'lines' : 'file';
    const step = {
      title: str(raw.title, 80) || p || repo, repo, path: p, kind,
      say: str(raw.say, 1500), notice: (Array.isArray(raw.notice) ? raw.notice : []).map((x) => str(x, 240)).filter(Boolean).slice(0, 3),
      concept: str(raw.concept, 80), docs: Array.isArray(raw.docs) ? raw.docs.slice(0, 3) : [],
    };
    if (kind === 'lines') {
      const anchor = str(raw.anchor, 120);
      const span = anchor && place(at.file, anchor, Math.trunc(Number(raw.line)) || 0, Math.trunc(Number(raw.end)) || 0);
      if (span) Object.assign(step, { anchor, line: span.line, end: span.end });
      else step.kind = 'file';
    }
    if (kind === 'folder') {
      const seen = new Set();
      step.children = (Array.isArray(raw.children) ? raw.children : [])
        .map((c) => ({ name: str(c?.name, 120).replace(/\/+$/, ''), what: str(c?.what, 160) }))
        .filter((c) => c.name && !c.name.includes('/') && at.folder.has(c.name) && !seen.has(c.name) && seen.add(c.name))
        .slice(0, 10);
    }
    steps.push(step);
  }
  const tryIt = (Array.isArray(out?.tryIt) ? out.tryIt : []).slice(0, 3).map((t) => {
    const task = { task: str(t?.task, 400) };
    const p = repos.includes(t?.repo) ? tourPath(t?.path) : null;
    if (p && look(t.repo, p)?.file != null) Object.assign(task, { repo: t.repo, path: p });
    return task;
  }).filter((t) => t.task);
  return { intro: str(out?.intro, 800), steps, recap: str(out?.recap, 1000), tryIt, dropped };
}
