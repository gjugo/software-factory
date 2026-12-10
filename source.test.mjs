import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkoutFiles, createSource, DENY_ALWAYS, secretDenies } from './source.mjs';

const sh = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' }).trim();

/** A "GitHub" remote per repo, seeded with `files`, and your checkout of it (its origin is what the source clones). */
function repo(tmp, name, files) {
  const seed = path.join(tmp, 'seed', name);
  fs.mkdirSync(seed, { recursive: true });
  sh(seed, 'init', '-q', '-b', 'main');
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(seed, f)), { recursive: true });
    if (typeof text === "object") fs.symlinkSync(text.link, path.join(seed, f));
    else fs.writeFileSync(path.join(seed, f), text);
  }
  sh(seed, 'add', '-A');
  sh(seed, 'commit', '-qm', 'init');
  const remote = path.join(tmp, 'remotes', `${name}.git`);
  execFileSync('git', ['clone', '-q', '--bare', seed, remote]);
  const local = path.join(tmp, 'mine', name);
  execFileSync('git', ['clone', '-q', remote, local]);
  return { seed, remote, local };
}

/** Pushes a commit changing `file` to the remote's main. */
function push(r, file, text) {
  fs.writeFileSync(path.join(r.local, file), text);
  sh(r.local, 'commit', '-qam', 'more');
  sh(r.local, 'push', '-q', 'origin', 'main');
}

test('main() checks out every repo at its default branch, laid out like a work folder; a push makes a new tree', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'main-src-'));
  const shop = repo(tmp, 'shop', { 'README.md': 'shop\n', 'hosts': { link: '/etc/hosts' } });
  const web = repo(tmp, 'web', { 'src/app.ts': 'one\n' });
  const def = { repos: [{ name: 'shop', github: 'o/shop', defaultBranch: 'main', local: shop.local }, { name: 'web', github: 'o/web', defaultBranch: 'main', local: web.local }], root: 'shop' };
  const source = createSource({ dir: path.join(tmp, 'project'), def: () => def });
  const [a, b] = await Promise.all([source.main(), source.main()]);
  assert.equal(a.root, b.root, 'two looks at once share one fetch and one tree');
  assert.deepEqual(a.paths, { shop: '', web: 'web' });
  assert.equal(a.read('README.md'), 'shop\n');
  assert.equal(a.read('web/src/app.ts'), 'one\n', 'a repo nested in the root sits in its folder');
  assert.equal(a.shas.web, sh(web.remote, 'rev-parse', 'main'));
  assert.ok(!fs.lstatSync(path.join(a.root, 'hosts')).isSymbolicLink(), 'a symlink is checked out as a plain file');
  assert.equal(a.read('../../etc/hosts'), null, 'nothing outside the tree is read');
  assert.equal(a.dirOf('o/web'), 'web');
  b.release();

  push(web, 'src/app.ts', 'two\n');
  const cached = await source.main();
  assert.equal(cached.root, a.root, 'a recent look is not fetched again');
  cached.release();
  const fresh = await source.main({ fresh: true });
  assert.notEqual(fresh.root, a.root, 'new commits: a new tree');
  assert.equal(fresh.read('web/src/app.ts'), 'two\n');
  assert.equal(a.read('web/src/app.ts'), 'one\n', 'the tree still being read stays as it was');
  fresh.release();

  push(web, 'src/app.ts', 'three\n');
  const third = await source.main({ fresh: true });
  third.release();
  push(web, 'src/app.ts', 'four\n');
  const newest = await source.main({ fresh: true });
  const trees = fs.readdirSync(path.join(tmp, 'project', 'code-src'));
  assert.ok(trees.includes(path.basename(a.root)), 'a tree in use is never removed');
  assert.deepEqual(trees.sort(), [a.root, third.root, newest.root].map((r) => path.basename(r)).sort(), 'the oldest released tree is pruned, one older one kept');
  a.release();

  fs.rmSync(web.remote, { recursive: true, force: true }); // offline, or the repo gone
  const kept = await source.main({ fresh: true });
  assert.equal(kept.root, newest.root, 'a failed fetch keeps the tree there is');
  assert.match(kept.error, /git/);
  kept.release();
  newest.release();
});

test('main() answers an old look at once and refreshes it behind the reader', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'main-lazy-'));
  const web = repo(tmp, 'web', { 'a.txt': 'one\n' });
  const def = { repos: [{ name: 'web', github: 'o/web', defaultBranch: 'main', local: web.local }], root: 'web' };
  const source = createSource({ dir: path.join(tmp, 'project'), def: () => def, mainMinutes: 0 });
  const first = await source.main();
  push(web, 'a.txt', 'two\n');
  const stale = await source.main();
  assert.equal(stale.root, first.root, 'an old look is read at once, not waited for');
  const next = await source.main({ fresh: true });
  assert.equal(next.read('a.txt'), 'two\n');
  for (const co of [first, stale, next]) co.release();
});

test('secretDenies: the fixed patterns and each local file of the project, inside the tree only', () => {
  const def = { runtime: { localFiles: [{ repo: 'api', path: 'config/app.properties' }, { repo: 'api', path: '../../x' }, { repo: 'gone', path: 'a' }] } };
  const rules = secretDenies(def, '/t', { shop: '', api: 'api' });
  assert.deepEqual(rules, [...DENY_ALWAYS, 'Read(//t/api/config/app.properties)']);
});

test('checkoutFiles reads regular files inside the root only', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'files-'));
  fs.writeFileSync(path.join(root, 'a.txt'), 'a');
  fs.symlinkSync('/etc/hosts', path.join(root, 'link'));
  const f = checkoutFiles(root);
  assert.equal(f.read('a.txt'), 'a');
  assert.equal(f.read('link'), null, 'not through a symlink');
  assert.equal(f.read('../x'), null);
  assert.equal(f.read(root), null, 'the root itself is not a file in it');
  assert.equal(f.exists('/etc/hosts'), false);
  assert.equal(f.exists('a.txt'), true);
});
