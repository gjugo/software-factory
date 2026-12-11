import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createExplorer, placeAnchor } from './explore.mjs';
import { cleanTopics, outlineOf, placeTour, signalsOf, topicOf, topicsFor, TOPICS, tourPath, tourPrompt, tourSchema } from './tours.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' });

const WEB = ['package.json', 'src/app/page.tsx', 'src/app/layout.tsx', 'src/components/Button.tsx', 'src/app/login/page.tsx', 'messages/en.json', 'tests/home.spec.ts'];
const API = ['go.mod', 'cmd/server/main.go', 'internal/handlers/orders.go', 'migrations/001_init.sql', 'Dockerfile', '.github/workflows/ci.yml'];

test('a repo offers the walkthroughs its files fit; a root repo of several the workspace', () => {
  const ids = (files, repo = { name: 'x', root: false, many: false }, extras = []) => topicsFor(repo, signalsOf(files), extras).map((t) => t.id);
  const web = ids(WEB);
  for (const id of ['map', 'routing', 'ui', 'i18n', 'tests', 'auth', 'config']) assert.ok(web.includes(id), `web offers ${id}`);
  assert.ok(!web.includes('data') && !web.includes('deploy'), 'no migrations or deploy files: no data or deploy walkthrough');
  const api = ids(API);
  for (const id of ['map', 'request', 'data', 'crud', 'deploy']) assert.ok(api.includes(id), `api offers ${id}`);
  assert.ok(!api.includes('ui') && !api.includes('i18n') && !api.includes('workspace'));
  assert.ok(ids(['README.md'], { name: 'hub', root: true, many: true }).includes('workspace'));
  assert.ok(!ids(['README.md'], { name: 'hub', root: true, many: false }).includes('workspace'), 'one repo: nothing to fit together');
  assert.deepEqual(ids(['README.md']), ['map', 'config'], 'a repo of docs still has a map');

  const sig = signalsOf(API);
  const repo = { name: 'api', root: false, many: true };
  assert.equal(topicOf(repo, sig, [], 'map').title, 'Map of the project');
  assert.throws(() => topicOf(repo, sig, [], 'ui'), /isn’t offered for api/);
  assert.throws(() => topicOf(repo, sig, [], 'nope'), /no such walkthrough/);
  assert.equal(new Set(TOPICS.map((t) => t.id)).size, TOPICS.length, 'ids are unique: they name the kept files');
  for (const t of TOPICS) assert.match(t.id, /^[a-z0-9]+$/, 'an id is safe in a file name');
  assert.deepEqual(tourSchema(['api', 'web']).properties.steps.items.properties.repo.enum, ['api', 'web'], 'a step names one of the project’s repos');
});

test('a project’s own topics are checked: a bad one is left out and said why, never thrown', () => {
  const { topics, errors } = cleanTopics([
    { id: 'billing', title: 'Billing', brief: 'Follow an invoice.', repos: ['api'] },
    { id: 'everywhere', title: 'Everywhere', brief: 'b' },
    { id: 'map', title: 'Mine', brief: 'b' },
    { id: '../x', title: 'T', brief: 'b' },
    { id: 'empty', title: '', brief: 'b' },
    { id: 'billing', title: 'Again', brief: 'b' },
    { id: 'gone', title: 'Gone', brief: 'b', repos: ['api', 'nope'] },
  ], ['api', 'web']);
  assert.deepEqual(topics.map((t) => [t.id, t.repos]), [['billing', ['api']], ['everywhere', ['api', 'web']], ['gone', ['api']]]);
  assert.equal(errors.length, 5);
  assert.match(errors.join('\n'), /"map" is taken[\s\S]*lower-case[\s\S]*title and a brief[\s\S]*"billing" is taken[\s\S]*unknown repo/);
  assert.deepEqual(cleanTopics({ id: 'x' }, ['api']).topics, []);
  assert.match(cleanTopics({ id: 'x' }, ['api']).errors[0], /a list of topics/);
  const offered = topicsFor({ name: 'web', root: false, many: true }, signalsOf(WEB), topics).map((t) => t.id);
  assert.ok(offered.includes('everywhere') && !offered.includes('billing'), 'an own topic is offered for its repos only');
});

test('a step path stays inside its repo', () => {
  assert.equal(tourPath('src/app/'), 'src/app');
  assert.equal(tourPath('./src'), 'src');
  assert.equal(tourPath(''), '');
  assert.equal(tourPath('.'), '');
  assert.equal(tourPath('.github/workflows'), '.github/workflows', 'a dot that starts a name is kept');
  assert.equal(tourPath('./.env.example'), '.env.example');
  for (const bad of ['../x', 'src/../../x', '/etc/hosts', 'a\\b', 'a//b']) assert.equal(tourPath(bad), null, bad);
});

test('the outline lists folders three levels down with counts, and the root files', () => {
  const o = outlineOf(['package.json', 'src/app/page.tsx', 'src/app/layout.tsx', 'src/lib/api.ts', 'src/app/x/y/z.ts']);
  assert.match(o, /^src\/ \(4\)$/m);
  assert.match(o, /^ {2}app\/ \(3\)$/m);
  assert.match(o, /^ {4}x\/ \(1\)$/m);
  assert.doesNotMatch(o, /y\//, 'no deeper than three levels');
  assert.match(o, /Files at the root: package\.json/);
  // over the limit the deepest folders go first: src/ stays though many folders come before it in the alphabet
  const big = outlineOf([...Array.from({ length: 10 }, (_, i) => `public/p${i}/a/x.png`), 'src/app/page.tsx'], 6);
  assert.match(big, /^src\/ \(1\)$/m);
  assert.match(big, /… \d+ more folders/);
});

const PAGE = "import { api } from '@/lib/api'\n\n// the home page\nexport default async function Home() {\n  const data = await api()\n  return <main>{data}</main>\n}\n";

/** A fake repo for placeTour: what is at each path. */
const look = (repo, p) => ({
  'web:': { folder: new Set(['src', 'package.json']) },
  'web:src': { folder: new Set(['app', 'lib']) },
  'web:src/app/page.tsx': { file: PAGE },
  'web:package.json': { file: '{\n  "name": "x",\n  "dependencies": {\n    "next": "16"\n  }\n}\n' },
  'api:src/main/java/OrderResource.java': { file: 'class OrderResource {\n  @POST\n  public Response create() {\n    return null;\n  }\n}\n' },
})[`${repo}:${p}`] ?? null;

test('placeTour keeps the steps that are in the code, found again by their anchor', () => {
  const out = {
    intro: 'Hi', recap: 'Bye',
    steps: [
      { title: 'The root', repo: 'web', path: '', kind: 'folder', say: 's', children: [{ name: 'src', what: 'code' }, { name: 'nope', what: 'x' }, { name: 'src', what: 'twice' }, { name: 'src/app', what: 'nested' }] },
      { title: 'Deps', repo: 'web', path: 'package.json', kind: 'lines', anchor: '"dependencies"', line: 1, end: 3, say: 's' },
      { title: 'Home', repo: 'web', path: 'src/app/page.tsx', kind: 'lines', anchor: 'Home', line: 1, end: 4, say: 's', notice: ['a', '', 'b', 'c', 'd'] },
      { title: 'Lost', repo: 'web', path: 'src/app/page.tsx', kind: 'lines', anchor: 'Gone', line: 2, say: 's' },
      { title: 'The API', repo: 'api', path: 'src/main/java/OrderResource.java', kind: 'lines', anchor: 'create', line: 3, end: 5, say: 's' },
      { title: 'Missing', repo: 'web', path: 'src/app/nope.tsx', kind: 'file', say: 's' },
      { title: 'Out', repo: 'web', path: '../api/x', kind: 'file', say: 's' },
      { title: 'Unknown repo', repo: 'other', path: 'src', kind: 'folder', say: 's' },
      { title: 'Not a folder', repo: 'web', path: 'src/app/page.tsx', kind: 'folder', say: 's' },
      { title: 'Not a file', repo: 'web', path: 'src', kind: 'file', say: 's' },
    ],
    tryIt: [{ task: 'Find it', repo: 'web', path: 'src/app/page.tsx' }, { task: 'Nowhere', repo: 'web', path: 'nope.ts' }, { task: '' }],
  };
  const t = placeTour(out, { look, place: placeAnchor, repos: ['hub', 'web', 'api'] });
  assert.deepEqual(t.steps.map((s) => s.title), ['The root', 'Deps', 'Home', 'Lost', 'The API']);
  assert.equal(t.dropped, 5);
  assert.deepEqual(t.steps[0].children, [{ name: 'src', what: 'code' }], 'children that aren’t in the folder, twice, or nested are dropped');
  assert.deepEqual([t.steps[1].line, t.steps[1].end], [3, 5], 'a config key is found where it is; the end moves with it');
  assert.deepEqual([t.steps[2].kind, t.steps[2].line, t.steps[2].end], ['lines', 4, 7], 'an identifier is found on its declaration, not the comment');
  assert.deepEqual(t.steps[2].notice, ['a', 'b', 'c']);
  assert.equal(t.steps[3].kind, 'file', 'an anchor not in the file shows the whole file');
  assert.equal(t.steps[3].line, undefined);
  assert.equal(t.steps[4].repo, 'api', 'a step may cross into another repo');
  assert.deepEqual(t.tryIt, [{ task: 'Find it', repo: 'web', path: 'src/app/page.tsx' }, { task: 'Nowhere' }]);
});

test('the prompt carries the project, the repo, its folders and the topic’s brief', () => {
  const topic = TOPICS.find((t) => t.id === 'auth');
  const p = tourPrompt({ project: 'Acme: acme/hub, acme/web', layout: 'hub at the root, web in web/', repo: { name: 'web', path: 'web' }, branch: 'main', topic, outline: 'src/ (3)' });
  assert.match(p, /^## The project\n\nAcme/);
  assert.match(p, /web \(branch main\), in the folder `web\/`/);
  assert.match(p, /\(hub at the root, web in web\/\)/);
  assert.match(p, /src\/ \(3\)/);
  assert.match(p, /## The walkthrough: Sign-in and permissions\n\nExplain authentication and authorization separately/);
});

/** A workspace with a child repo web: tracked code, an untracked file, a gitignored secret and a tracked symlink. */
function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tours-'));
  const ui = path.join(root, 'web');
  fs.mkdirSync(path.join(ui, 'src/app'), { recursive: true });
  fs.mkdirSync(path.join(ui, 'src/lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'README.md'), '# hub\n');
  fs.writeFileSync(path.join(root, '.gitignore'), 'web/\n');
  fs.writeFileSync(path.join(ui, 'src/app/page.tsx'), PAGE);
  fs.writeFileSync(path.join(ui, 'src/lib/api.ts'), 'export const api = async () => 1\n');
  fs.writeFileSync(path.join(ui, 'package.json'), '{\n  "dependencies": { "next": "16" }\n}\n');
  fs.writeFileSync(path.join(ui, '.gitignore'), '.env*\n');
  fs.writeFileSync(path.join(ui, '.env.local'), 'SECRET=1');
  fs.symlinkSync('/etc/hosts', path.join(ui, 'hosts-link'));
  for (const r of [root, ui]) {
    git(r, 'init', '-q', '-b', 'main');
    git(r, 'add', '-A');
    git(r, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  }
  fs.writeFileSync(path.join(ui, 'src/app/draft.tsx'), 'untracked');
  return root;
}

const STEPS = [
  { title: 'The code', repo: 'web', path: 'src', kind: 'folder', say: 'All the code. sk-live-1', children: [{ name: 'app', what: 'pages' }, { name: 'lib', what: 'helpers' }] },
  { title: 'The home page', repo: 'web', path: 'src/app/page.tsx', kind: 'lines', anchor: 'Home', line: 4, end: 7, say: 'It loads data.', docs: [{ title: 'Pages', url: 'https://nextjs.org/docs/app/getting-started/layouts-and-pages' }, { title: 'Blog', url: 'https://dev.to/x' }, { title: 'Gone', url: 'https://react.dev/gone' }] },
  { title: 'The API client', repo: 'web', path: 'src/lib/api.ts', kind: 'file', say: 'Calls the API.' },
  { title: 'The workspace', repo: 'hub', path: 'README.md', kind: 'file', say: 'The root.' },
  { title: 'A secret', repo: 'web', path: '.env.local', kind: 'file', say: 'x' },
  { title: 'A draft', repo: 'web', path: 'src/app/draft.tsx', kind: 'file', say: 'x' },
  { title: 'A link', repo: 'web', path: 'hosts-link', kind: 'file', say: 'x' },
];

const PATHS = { hub: '', web: 'web' };
/** A project of two repos, hub at the root and web inside it, read from `root` as if it were the default branches. */
const fixture = (root, dir) => ({
  dir,
  project: () => 'Acme: acme/hub, acme/web',
  source: { main: async () => ({ root, repos: Object.keys(PATHS), paths: PATHS, shas: {}, key: `k-${root}`, release: () => {} }) },
  def: () => ({ name: 'Acme', root: 'hub', repos: [{ name: 'hub', github: 'acme/hub', defaultBranch: 'main' }, { name: 'web', github: 'acme/web', defaultBranch: 'main' }] }),
});

/** An explorer whose model answers with `reply.json` in its home, counting its calls. */
function setup(steps = STEPS) {
  const root = workspace();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'toursh-'));
  const reply = path.join(home, 'reply.json');
  fs.writeFileSync(reply, JSON.stringify({ structured_output: { intro: 'Welcome.', recap: 'Done.', steps, tryIt: [{ task: 'Find the API call.', repo: 'web', path: 'src/lib/api.ts' }] }, total_cost_usd: 0.25 }));
  const stub = path.join(home, 'claude.cjs');
  fs.writeFileSync(stub, `#!/usr/bin/env node
const fs = require('fs');
let input = ''; process.stdin.on('data', (c) => (input += c)).on('end', () => {
  const n = Number(fs.existsSync(${JSON.stringify(path.join(home, 'calls'))}) ? fs.readFileSync(${JSON.stringify(path.join(home, 'calls'))}, 'utf8') : 0) + 1;
  fs.writeFileSync(${JSON.stringify(path.join(home, 'calls'))}, String(n));
  fs.writeFileSync(${JSON.stringify(path.join(home, 'args.json'))}, JSON.stringify({ args: process.argv.slice(2), input }));
  process.stdout.write(fs.readFileSync(${JSON.stringify(reply)}, 'utf8'));
});
`);
  fs.chmodSync(stub, 0o755);
  const fetched = [];
  let cost = 0;
  const ex = createExplorer({
    ...fixture(root, home), claude: stub, tourSystem: 'mentor',
    redact: (s) => s.replaceAll('sk-live-1', '[redacted]'), onCost: (usd) => (cost += usd),
    fetchFn: async (url) => (fetched.push(url), url.endsWith('/gone') ? { status: 404, ok: false } : { status: 200, ok: true }),
  });
  const calls = () => Number(fs.existsSync(path.join(home, 'calls')) ? fs.readFileSync(path.join(home, 'calls'), 'utf8') : 0);
  return { root, home, reply, ex, fetched, calls, cost: () => cost, args: () => JSON.parse(fs.readFileSync(path.join(home, 'args.json'), 'utf8')) };
}

test('a walkthrough is written in the background, its steps checked, and kept', async () => {
  const s = setup();
  const started = await s.ex.writeTour({ repo: 'web', topic: 'map' });
  assert.equal(started.topics.find((t) => t.id === 'map').writing, true, 'the reply comes at once, while it is written');
  await s.ex.writing('web', 'map');
  const call = s.args();
  assert.equal(call.args[call.args.indexOf('--system-prompt') + 1], 'mentor');
  assert.equal(call.args[call.args.indexOf('--tools') + 1], 'Read,Grep,Glob');
  assert.match(call.input, /## The walkthrough: Map of the project/);
  assert.match(call.input, /^src\/ \(2\)$/m, 'the model is given the folders git tracks');
  assert.doesNotMatch(call.input, /draft\.tsx|\.env\.local/);

  const t = await s.ex.tour({ repo: 'web', topic: 'map' });
  assert.deepEqual(t.steps.map((x) => x.title), ['The code', 'The home page', 'The API client', 'The workspace'], 'untracked, ignored and linked files are left out');
  assert.equal(t.dropped, 3);
  assert.equal(t.title, 'Map of the project');
  assert.equal(t.stale, false);
  assert.equal(t.steps[0].say, 'All the code. [redacted]', 'what the mentor says is redacted');
  assert.deepEqual([t.steps[1].line, t.steps[1].end], [4, 7]);
  assert.deepEqual(t.steps[1].docs, [{ title: 'Pages', url: 'https://nextjs.org/docs/app/getting-started/layouts-and-pages', checked: true }], 'a link off the official sites, or dead, is dropped');
  assert.ok(!s.fetched.some((u) => u.includes('dev.to')), 'a link off the allow-list isn’t even fetched');
  assert.deepEqual(t.tryIt, [{ task: 'Find the API call.', repo: 'web', path: 'src/lib/api.ts' }]);
  assert.equal(s.cost(), 0.25);

  const list = await s.ex.tours('web');
  assert.deepEqual(list.topics.find((x) => x.id === 'map'), { id: 'map', title: 'Map of the project', blurb: list.topics[0].blurb, own: false, writing: false, error: null, at: t.at, steps: 4, stale: false });
  assert.ok(!list.topics.some((x) => x.id === 'workspace'), 'web offers no workspace walkthrough');
  assert.ok((await s.ex.tours('hub')).topics.some((x) => x.id === 'workspace'), 'the root repo of several does');

  await s.ex.writeTour({ repo: 'web', topic: 'map' });
  assert.equal(s.ex.writing('web', 'map'), undefined, 'written already: not written again');
  assert.equal(s.calls(), 1);
  await s.ex.writeTour({ repo: 'web', topic: 'map', force: true });
  await s.ex.writing('web', 'map');
  assert.equal(s.calls(), 2, 'Rewrite asks the model again');
});

test('a kept walkthrough follows the code: lines found again, a lost step left out, and marked changed', async () => {
  const s = setup();
  await s.ex.writeTour({ repo: 'web', topic: 'map' });
  await s.ex.writing('web', 'map');
  const page = path.join(s.root, 'web/src/app/page.tsx');
  // a tree never changes (it is a commit's): a new explorer reads the edited files as a new tree
  const reread = () => createExplorer(fixture(s.root, s.home)).tour({ repo: 'web', topic: 'map' });
  fs.writeFileSync(page, `// one\n// two\n${PAGE}`);
  let t = await reread();
  assert.deepEqual([t.steps[1].kind, t.steps[1].line, t.steps[1].end], ['lines', 6, 9], 'two lines added above: the range moves down two');
  assert.equal(t.stale, true);
  fs.writeFileSync(page, 'export const nothing = 1\n');
  t = await reread();
  assert.equal(t.steps[1].kind, 'file', 'the anchor is gone: the whole file');
  git(path.join(s.root, 'web'), 'rm', '-q', 'src/lib/api.ts');
  t = await reread();
  assert.ok(!t.steps.some((x) => x.path === 'src/lib/api.ts'), 'a file git no longer tracks is left out');
  assert.deepEqual(t.steps[0].children.map((c) => c.name), ['app'], 'a folder entry that is gone is left out');
  assert.equal(s.calls(), 1, 'reading a walkthrough never asks the model');
});

test('a folder step says which of its entries are files and which are folders', async () => {
  const root = { title: 'The repo', repo: 'web', path: '', kind: 'folder', say: 's', children: [{ name: 'package.json', what: 'deps' }, { name: 'src', what: 'code' }] };
  const s = setup([root, ...STEPS.slice(0, 3)]);
  await s.ex.writeTour({ repo: 'web', topic: 'map' });
  await s.ex.writing('web', 'map');
  const t = await s.ex.tour({ repo: 'web', topic: 'map' });
  assert.deepEqual(t.steps[0].children.map((c) => [c.name, c.kind]), [['package.json', 'file'], ['src', 'folder']], 'the player needn’t wait for the file list to tell');
  assert.deepEqual(t.steps[1].children.map((c) => c.kind), ['folder', 'folder']);
});

test('a walkthrough with too few steps in the code fails, and says why', async () => {
  const s = setup(STEPS.slice(3));
  await s.ex.writeTour({ repo: 'web', topic: 'request' });
  await s.ex.writing('web', 'request');
  const t = (await s.ex.tours('web')).topics.find((x) => x.id === 'request');
  assert.match(t.error, /came back with 1 step that could be found/);
  assert.equal(t.steps, undefined);
  assert.equal(await s.ex.tour({ repo: 'web', topic: 'request' }), null);
  await assert.rejects(s.ex.writeTour({ repo: 'web', topic: 'seo/../x' }), /no such walkthrough/);
  await assert.rejects(s.ex.writeTour({ repo: 'nope', topic: 'map' }), /no such repo/);
});

test('a project’s own topic is offered beside the factory’s, written like them, and tours.json errors are shown', async () => {
  const s = setup();
  fs.writeFileSync(path.join(s.home, 'tours.json'), JSON.stringify([{ id: 'billing', title: 'Billing', brief: 'Follow an invoice from the cart.', repos: ['web'] }, { id: 'map', title: 'x', brief: 'y' }]));
  const list = await s.ex.tours('web');
  assert.deepEqual(list.topics.filter((t) => t.own).map((t) => t.id), ['billing']);
  assert.match(list.errors[0], /"map" is taken/);
  assert.ok(!(await s.ex.tours('hub')).topics.some((t) => t.id === 'billing'), 'only for the repos it names');
  await s.ex.writeTour({ repo: 'web', topic: 'billing' });
  await s.ex.writing('web', 'billing');
  assert.match(s.args().input, /## The walkthrough: Billing\n\nFollow an invoice from the cart\./);
  assert.equal((await s.ex.tour({ repo: 'web', topic: 'billing' })).title, 'Billing');
  fs.writeFileSync(path.join(s.home, 'tours.json'), '{ not json');
  assert.match((await s.ex.tours('web')).errors[0], /^tours\.json: /, 'a damaged file is reported, the factory’s topics still offered');
});
