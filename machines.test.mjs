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
  return { def, project, m: createMachines({ project, home: path.join(fx.root, 'home'), factoryDir: fx.root }) };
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

// ---------- runtime.db.port: a Postgres per machine, through a fake docker ----------

/** A `docker` on the PATH that keeps containers and their databases in a file, and writes down every call. */
function fakeDocker(t, fx) {
  const bin = path.join(fx.root, 'bin');
  const file = path.join(fx.root, 'docker.json');
  fs.mkdirSync(bin);
  const source = { Image: 'sha256:1', Config: { Image: 'pg:17', Cmd: ['postgres'], Env: ['POSTGRES_PASSWORD=hunter2', 'PATH=/bin'], Labels: {} }, HostConfig: {}, State: { Running: true }, dbs: ['shop'] };
  fs.writeFileSync(file, JSON.stringify({ calls: [], containers: { pg: source } }));
  fs.writeFileSync(path.join(bin, 'docker'), `#!${process.execPath}
const fs = require('fs'); const file = ${JSON.stringify(file)};
const s = JSON.parse(fs.readFileSync(file)); const a = process.argv.slice(2); const c = s.containers;
const dumps = a[0] === 'container' || (a[0] === 'exec' && /^pg_dump/.test(a[2])); const end = (code, out = '') => { if (!dumps) fs.writeFileSync(file, JSON.stringify(s)); process.stdout.write(out); process.exit(code); };
if (!dumps) s.calls.push(a.join(' ')); // these run beside others: they only read
if (a[0] === 'container') { if (c[a[2]]) end(0, JSON.stringify([c[a[2]]])); process.stderr.write('Error: No such container: ' + a[2]); process.exit(1); }
if (a[0] === 'run') {
  const v = (f) => a[a.indexOf(f) + 1]; const Labels = Object.fromEntries(a.flatMap((x, n) => (x === '--label' ? [a[n + 1].split('=')] : [])));
  c[v('--name')] = { Config: { Image: 'pg:17', Labels, got: process.env.POSTGRES_PASSWORD }, HostConfig: { PortBindings: { '5432/tcp': [{ HostPort: v('-p').split(':')[1] }] } }, State: { Running: !process.env.DIES }, dbs: [] };
  end(0, 'id');
}
if (a[0] === 'start') { c[a[1]].State.Running = true; end(0); }
if (a[0] === 'stop') { for (const n of a.slice(1)) c[n].State.Running = false; end(0); }
if (a[0] === 'rm') { delete c[a.at(-1)]; end(0); }
if (a[0] === 'ps') { const [k, l] = a[a.indexOf('--filter') + 1].slice(6).split('='); const at = /publish=(\\d+)/.exec(a.join(' '))?.[1]; end(0, Object.keys(c).filter((n) => c[n].State.Running && c[n].Config.Labels?.[k] === l && (!at || c[n].HostConfig.PortBindings['5432/tcp'][0].HostPort === at)).join('\\n')); }
if (a[0] === 'logs') end(0, 'Error: superuser password is not specified');
const i = a[1] === '-i' ? 2 : 1; const box = c[a[i]]; const cmd = a[i + 1]; const db = a.at(-1);
if (!box?.State.Running) end(1);
if (cmd === 'pg_dumpall') end(0, 'roles');
if (cmd === 'pg_dump') end(process.env.DUMP_FAILS ? 1 : 0, 'dump of ' + db);
if (cmd === 'createdb') { box.dbs.push(db.slice(0, 63)); end(0); } // as Postgres keeps a name: 63 bytes at most
if (cmd === 'dropdb') { if (/^stuck/.test(db)) end(1); box.dbs = box.dbs.filter((x) => x !== db.slice(0, 63)); end(0); }
if (cmd === 'psql' && /datistemplate/.test(db)) end(0, ['postgres', ...box.dbs].join('\\n'));
if (cmd === 'psql' && a.includes('-tAc')) end(0, box.dbs.includes(/datname='(.*)'/.exec(db)[1].slice(0, 63)) ? '1' : '');
if (cmd === 'psql') { (box.loaded ??= {})[db] = fs.readFileSync(0, 'utf8'); if (box.loaded[db] === 'roles') box.password = 'the source\\'s hash'; end(0); }
if (cmd === 'sh' && /PGPASSWORD/.test(a[i + 3])) end(box.changed ? 2 : 0);
if (cmd === 'sh' && /ALTER ROLE .* PASSWORD/.test(a[i + 3])) { box.password = box.Config.got; end(0); }
end(0);
`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}:${before}`;
  t.after(() => {
    process.env.PATH = before;
    delete process.env.DUMP_FAILS;
    delete process.env.DIES;
  });
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  return { read, calls: (re) => read().calls.filter((c) => re.test(c)), change: (fn) => { const s = read(); fn(s.containers); fs.writeFileSync(file, JSON.stringify(s)); } };
}

function dbMachines(fx, port) {
  const made = machinesFor(fx, null);
  made.def.runtime.db = { kind: 'postgres-docker', container: 'pg', user: 'postgres', source: 'shop', dev: 'shop_{{agent}}', test: 'shop-test-{{agent}}', ...(port && { port }) };
  return made;
}

test('with db.port each machine gets its own Postgres, made like the source’s, with a copy of the source in it', async (t) => {
  const fx = fixture();
  const docker = fakeDocker(t, fx);
  const { def, project, m } = dbMachines(fx, 5432);
  await m.prepare('ana', {}, 11);
  await m.prepare('bruno', {}, 12);
  const { containers: c } = docker.read();
  assert.deepEqual(Object.keys(c), ['pg', 'sf-demo-ana-db', 'sf-demo-bruno-db']);
  assert.deepEqual(c['sf-demo-ana-db'].dbs, ['shop_ana', 'shop-test-ana']);
  assert.equal(c['sf-demo-ana-db'].loaded.shop_ana, 'dump of shop');
  assert.equal(c['sf-demo-ana-db'].loaded.postgres, 'roles', 'the source\'s roles, which the copy\'s owners and grants name');
  assert.deepEqual(c.pg.dbs, ['shop'], 'nothing is made in your own container');
  assert.deepEqual(docker.calls(/^run /).map((x) => /-p (\S+)/.exec(x)[1]), ['127.0.0.1:6532:5432', '127.0.0.1:6632:5432'], 'on this laptop only');
  assert.equal(c['sf-demo-ana-db'].Config.got, 'hunter2', 'the same password as yours');
  assert.equal(c['sf-demo-ana-db'].password, 'hunter2', 'and still so after the source\'s roles, whose stored password may be another or unusable here');
  assert.equal(docker.calls(/hunter2/).length, 0, 'never on a command line');
  assert.equal(docker.calls(/ALTER ROLE/).length, docker.calls(/SET log_statement = 'none';[\s\S]*ALTER ROLE/).length, 'nor in the server\'s log, when it logs every statement');

  // the next session finds it as it is; stopped (a reboot), it is started again
  await m.prepare('ana', {}, 11);
  docker.change((all) => Object.assign(all['sf-demo-ana-db'], { State: { Running: false }, password: 'the source\'s hash' }));
  await m.prepare('ana', {}, 11);
  assert.equal(docker.read().containers['sf-demo-ana-db'].password, 'hunter2', 'one left with the wrong password is put right');
  assert.deepEqual([docker.calls(/^run /).length, docker.calls(/^start /).length, docker.calls(/ createdb /).length], [2, 1, 4]);

  // another port: replaced, with a fresh copy
  def.runtime.db.port = 5433;
  await m.prepare('ana', {}, 11);
  assert.equal(docker.calls(/^rm -f -v sf-demo-ana-db$/).length, 1);
  assert.equal(docker.read().containers['sf-demo-ana-db'].HostConfig.PortBindings['5432/tcp'][0].HostPort, '6533');

  await assert.rejects(m.prepare('ana', {}), /no machine number for ana/, 'never the shared container instead');

  // the project leaves the factory: its servers stop, yours doesn't
  docker.change((all) => (all.other = { Config: { Labels: { 'software-factory.project': `${project.dir}-2` } }, HostConfig: {}, State: { Running: true }, dbs: [] }));
  await m.stopServers();
  assert.deepEqual(Object.entries(docker.read().containers).filter(([, x]) => x.State.Running).map(([n]) => n).sort(), ['other', 'pg']);
});

test('a machine whose source changed is made again; a port another machine still holds is freed first', async (t) => {
  const fx = fixture();
  const docker = fakeDocker(t, fx);
  const { m } = dbMachines(fx, 5432);
  await m.prepare('ana', {}, 11);
  docker.change((all) => (all.pg.Config.Env[0] = 'POSTGRES_PASSWORD=swordfish'));
  await m.prepare('ana', {}, 11);
  assert.equal(docker.read().containers['sf-demo-ana-db'].Config.got, 'swordfish');
  assert.equal(docker.calls(/^rm /).length, 1);
  // ana left the agents' list: bruno is number 11 now, and ana's server still runs on that port
  await m.prepare('bruno', {}, 11);
  const { containers: c } = docker.read();
  assert.deepEqual([c['sf-demo-ana-db'].State.Running, c['sf-demo-bruno-db'].State.Running, c.pg.State.Running], [false, true, true]);
});

test('a source whose password changed since its container was made: its roles bring the right one, which stays', async (t) => {
  const fx = fixture();
  const docker = fakeDocker(t, fx);
  docker.change((all) => (all.pg.changed = true));
  await dbMachines(fx, 5432).m.prepare('ana', {}, 11);
  assert.equal(docker.read().containers['sf-demo-ana-db'].password, 'the source\'s hash');
});

test('a Postgres that stops as it starts is said at once, with its own words', async (t) => {
  const fx = fixture();
  fakeDocker(t, fx);
  process.env.DIES = '1';
  const started = Date.now();
  await assert.rejects(dbMachines(fx, 5432).m.prepare('ana', {}, 11), /stopped as it started: Error: superuser password is not specified/);
  assert.ok(Date.now() - started < 20_000);
});

test('a container of that name the factory didn’t make is left alone, and said', async (t) => {
  const fx = fixture();
  const docker = fakeDocker(t, fx);
  const { m } = dbMachines(fx, 5432);
  docker.change((all) => (all['sf-demo-ana-db'] = { Config: { Image: 'x', Labels: null }, HostConfig: {}, State: { Running: true }, dbs: ['mine'] }));
  await assert.rejects(m.prepare('ana', {}, 11), /sf-demo-ana-db exists that this factory didn't make/);
  assert.deepEqual(docker.read().containers['sf-demo-ana-db'].dbs, ['mine']);
});

test('without db.port the databases stay in your container; a copy that fails leaves no half database behind', async (t) => {
  const fx = fixture();
  const docker = fakeDocker(t, fx);
  const { m } = dbMachines(fx);
  process.env.DUMP_FAILS = '1';
  await assert.rejects(m.prepare('ana', {}, 11));
  assert.deepEqual(docker.read().containers.pg.dbs, ['shop']);
  delete process.env.DUMP_FAILS;
  await m.prepare('ana', {}, 11);
  await m.refreshDatabase('ana', 11);
  const { containers: c } = docker.read();
  assert.deepEqual(Object.keys(c), ['pg']);
  assert.deepEqual([...c.pg.dbs].sort(), ['shop', 'shop-test-ana', 'shop_ana']);
  assert.equal(docker.calls(/ dropdb .* shop$/).length, 0);
});

test('after a session the databases its tests made are dropped from its own Postgres, never from yours', async (t) => {
  const fx = fixture();
  const docker = fakeDocker(t, fx);
  const { def, m } = dbMachines(fx, 5432);
  def.runtime.services = []; // release stops whatever listens on the machine's ports, here those of this laptop
  await m.prepare('ana', {}, 11);
  docker.change((all) => {
    all['sf-demo-ana-db'].dbs.push('stuck-1', 'unit-1', 'shop-e2e-7');
    all.pg.dbs.push('yours');
  });
  await assert.rejects(m.release('ana', 11), /kept stuck-1: dropdb failed/, 'one that won\'t go is said');
  const { containers: c } = docker.read();
  assert.deepEqual(c['sf-demo-ana-db'].dbs, ['shop_ana', 'shop-test-ana', 'stuck-1'], 'and the others go all the same');
  assert.deepEqual(c.pg.dbs, ['shop', 'yours']);
  assert.equal(docker.calls(/ dropdb .* postgres$/).length, 0, 'nor the server\'s own');

  // a container of that name the factory didn't make: left alone
  docker.change((all) => { all['sf-demo-ana-db'].Config.Labels = null; all['sf-demo-ana-db'].dbs.push('unit-2'); });
  await m.release('ana', 11);
  assert.ok(docker.read().containers['sf-demo-ana-db'].dbs.includes('unit-2'));

  // without db.port the databases are in your container: nothing is dropped there
  delete def.runtime.db.port;
  await m.prepare('ana', {}, 11);
  docker.change((all) => all.pg.dbs.push('unit-3'));
  await m.release('ana', 11);
  assert.ok(docker.read().containers.pg.dbs.includes('unit-3'));
});

test('a dev database whose name Postgres cut to 63 bytes is still the machine\'s own, and stays', async (t) => {
  const fx = fixture();
  const docker = fakeDocker(t, fx);
  const { def, m } = dbMachines(fx, 5432);
  def.runtime.services = [];
  def.runtime.db.dev = `${'d'.repeat(60)}_{{agent}}`;
  await m.prepare('ana', {}, 11);
  await m.release('ana', 11);
  assert.deepEqual(docker.read().containers['sf-demo-ana-db'].dbs, [`${'d'.repeat(60)}_an`, 'shop-test-ana']);
});

test('the suites the guard refuses go out with the folder of their repo, and a repo without one is named too', () => {
  const fx = fixture();
  const suites = (root, gates) => {
    const { def, m } = machinesFor(fx, root);
    def.runtime.gates = gates;
    return m.env('ana', 1).FACTORY_SUITES;
  };
  const gates = [{ repo: 'api', name: 'unit', run: 'npm test', full: 'npm test$' }, { repo: 'api', name: 'e2e', run: 'npm run e2e', full: 'npm run e2e$' }, { repo: 'ws', name: 'lint', run: 'npm run lint' }];
  assert.equal(suites('ws', gates), '\t\napi\tnpm test$\napi\tnpm run e2e$');
  assert.equal(suites(null, gates), 'ws\t\napi\tnpm test$\napi\tnpm run e2e$');
  assert.equal(suites('ws', gates.slice(2)), '', 'no suite of the factory’s: nothing to refuse');
});
