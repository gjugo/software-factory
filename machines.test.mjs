// Machines against real git: two local "GitHub" repos (bare), your checkouts of them, and a machine prepared in each
// layout. No network: the clones come from your checkouts' origin, which is the bare repo.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createMachines } from './machines.mjs';
import { newProject } from './projects.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-machines-'));
  const repo = (name, files) => {
    const bare = path.join(root, 'remote', `${name}.git`);
    const local = path.join(root, 'local', name);
    fs.mkdirSync(bare, { recursive: true });
    git(bare, 'init', '--bare', '-q', '-b', 'main');
    fs.mkdirSync(local, { recursive: true });
    git(local, 'init', '-q', '-b', 'main');
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(local, f), text);
    git(local, 'add', '-A');
    git(local, 'commit', '-q', '-m', 'first');
    git(local, 'remote', 'add', 'origin', bare);
    git(local, 'push', '-q', 'origin', 'main');
    return local;
  };
  const ws = repo('ws', { 'CLAUDE.md': '# workspace\n', '.gitignore': 'node_modules\n' });
  const api = repo('api', { 'README.md': 'api\n', '.gitignore': '.env.local\n' });
  fs.writeFileSync(path.join(api, '.env.local'), 'SECRET=1\n'); // gitignored config in your checkout
  return { root, ws, api };
}

function machinesFor(fx, root) {
  const def = {
    ...newProject({ name: 'Demo', repos: [{ github: 'acme/ws', local: fx.ws }, { github: 'acme/api', local: fx.api }], root, issues: { mode: 'one', repo: 'acme/ws' } }),
    runtime: { services: [{ key: 'api', base: 8080 }], localFiles: [{ repo: 'api', path: '.env.local' }] },
  };
  const project = { def, dir: path.join(fx.root, 'home', 'projects', def.slug) };
  return { def, m: createMachines({ project, home: path.join(fx.root, 'home'), factoryDir: fx.root }) };
}

test('nested layout: the root repo is the work folder, the other repo inside it and ignored by it', async () => {
  const fx = fixture();
  const { m } = machinesFor(fx, 'ws');
  const work = await m.prepare('ana', { ws: { branch: 'factory/issue-1-x', from: 'origin/main' }, api: { branch: 'factory/issue-1-x', from: 'origin/main' } });
  assert.equal(work, m.workDir('ana'));
  assert.ok(fs.existsSync(path.join(work, 'CLAUDE.md')), 'the root repo is checked out in the work folder');
  assert.equal(git(path.join(work, 'api'), 'rev-parse', '--abbrev-ref', 'HEAD'), 'factory/issue-1-x');
  assert.equal(git(work, 'status', '--porcelain'), '', 'the nested repo does not show as untracked in the root');
  assert.equal(fs.readFileSync(path.join(work, 'api', '.env.local'), 'utf8'), 'SECRET=1\n', 'local config copied from your checkout');
  // A second session resets and re-points the same worktrees.
  await m.prepare('ana', {});
  assert.equal(git(path.join(work, 'api'), 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'detached at the default branch');
});

test('side-by-side layout: one folder per repo, and a CLAUDE.md that lists them', async () => {
  const fx = fixture();
  const { m } = machinesFor(fx, null);
  const work = await m.prepare('bruno', {});
  assert.ok(fs.existsSync(path.join(work, 'ws', 'CLAUDE.md')));
  assert.ok(fs.existsSync(path.join(work, 'api', 'README.md')));
  const note = fs.readFileSync(path.join(work, 'CLAUDE.md'), 'utf8');
  assert.match(note, /`ws\/`: acme\/ws/);
  assert.match(note, /`api\/`: acme\/api/);
});

test('unpushed commits on a branch survive a reset to another start point', async () => {
  const fx = fixture();
  const { m } = machinesFor(fx, null);
  const work = await m.prepare('cara', { api: { branch: 'b', from: 'origin/main' } });
  fs.writeFileSync(path.join(work, 'api', 'x.txt'), 'x');
  git(path.join(work, 'api'), 'add', 'x.txt');
  git(path.join(work, 'api'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'local only');
  assert.deepEqual(await m.aheadOfMain('cara', 'b'), [{ repo: 'acme/api', commits: 1 }]);
  await m.prepare('cara', { api: { branch: 'b', from: 'origin/main' } });
  assert.match(git(path.join(work, 'api'), 'for-each-ref', '--format=%(refname)', 'refs/factory-kept/'), /refs\/factory-kept\/b\//);
});
