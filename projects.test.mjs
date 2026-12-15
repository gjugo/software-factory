import assert from 'node:assert/strict';
import test from 'node:test';
import { basePorts, dbServer, childRepos, fill, issueRepos, jobId, layout, mergeOrder, newProject, parentRepo, ports, prepareOrder, runtimeEnv, slugify, validateProject, validateRuntime } from './projects.mjs';

const collie = () => ({
  ...newProject({
    name: 'Collie',
    repos: [
      { github: 'eon-ideas/collie' },
      { github: 'eon-ideas/collie-api' },
      { github: 'eon-ideas/collie-ui' },
    ],
    root: 'collie',
    issues: { mode: 'one', repo: 'eon-ideas/collie' },
  }),
  runtime: {
    services: [{ key: 'api', base: 8080, ready: '/q/health/ready' }, { key: 'ui', base: 3000, open: true }],
    start: './scripts/dev.sh start {{services}}',
    env: { COLLIE_API_PORT: '{{port.api}}', COLLIE_DEV_DB: '{{db.dev}}' },
    db: { kind: 'postgres-docker', container: 'postgres', user: 'postgres', source: 'eservices', dev: 'collie_{{agent}}', test: 'eservices-test-{{agent}}' },
  },
});

test('a well-formed project validates', () => {
  assert.deepEqual(validateProject(collie()), []);
});

test('slugify makes a folder-safe slug', () => {
  assert.equal(slugify('My Shop 2!'), 'my-shop-2');
  assert.equal(slugify('  Čaj & kava  '), 'caj-kava');
});

test('the root and the issues repo must be among the repos', () => {
  const def = { ...collie(), root: 'nope', issues: { mode: 'one', repo: 'other/repo' } };
  const e = validateProject(def).join(' | ');
  assert.match(e, /root "nope"/);
  assert.match(e, /issues repository/);
});

test('two repos with the same folder name are refused', () => {
  const def = collie();
  def.repos.push({ name: 'collie-ui', github: 'someone/collie-ui', defaultBranch: 'main' });
  assert.match(validateProject(def).join(' '), /two repositories are called collie-ui/);
});

test('service ports that would collide on some machine are refused', () => {
  const e = validateRuntime({ services: [{ key: 'api', base: 8080 }, { key: 'web', base: 3080 }] });
  assert.match(e.join(' '), /collides/);
});

test('start without a service to watch is refused', () => {
  assert.match(validateRuntime({ start: 'npm run dev' }).join(' '), /at least one service/);
});

test('env cannot override the factory’s own variables or PATH', () => {
  const e = validateRuntime({ env: { PATH: '/tmp', FACTORY_HOME: 'x', GOOD_ONE: 'y' } }).join(' ');
  assert.match(e, /PATH is the factory's/);
  assert.match(e, /FACTORY_HOME is the factory's/);
  assert.doesNotMatch(e, /GOOD_ONE/);
});

test('install cwd cannot leave the work folder', () => {
  assert.match(validateRuntime({ install: [{ cwd: '../x', run: 'pnpm i' }] }).join(' '), /inside the work folder/);
});

test('nested layout: the root is the work folder, the others inside it, the root prepared first', () => {
  const def = collie();
  assert.deepEqual(layout(def).rel, { collie: '', 'collie-api': 'collie-api', 'collie-ui': 'collie-ui' });
  assert.equal(prepareOrder({ ...def, repos: [...def.repos].reverse() })[0].name, 'collie');
});

test('side-by-side layout: every repo in its own folder', () => {
  const def = { ...collie(), root: null };
  assert.deepEqual(layout(def).rel, { collie: 'collie', 'collie-api': 'collie-api', 'collie-ui': 'collie-ui' });
});

test('merge order: the named ones first, the root last', () => {
  const def = collie();
  assert.deepEqual(mergeOrder(def), ['collie-api', 'collie-ui', 'collie']);
  assert.deepEqual(mergeOrder({ ...def, mergeOrder: ['collie-ui'] }), ['collie-ui', 'collie-api', 'collie']);
});

test('issues from one repo or all, and job ids that stay unique across repos', () => {
  const def = collie();
  assert.deepEqual(issueRepos(def), ['eon-ideas/collie']);
  assert.equal(jobId(def, 'eon-ideas/collie', 12), '12');
  const all = { ...def, issues: { mode: 'all' } };
  assert.deepEqual(issueRepos(all), ['eon-ideas/collie', 'eon-ideas/collie-api', 'eon-ideas/collie-ui']);
  assert.notEqual(jobId(all, 'eon-ideas/collie-api', 12), jobId(all, 'eon-ideas/collie-ui', 12));
  assert.match(jobId(all, 'eon-ideas/collie-api', 12), /^[\w-]+$/);
});

test('ports per machine, and the runtime env with its templates filled in', () => {
  const def = collie();
  assert.deepEqual(ports(def, 2), { api: 8280, ui: 3200 });
  assert.deepEqual(ports(def, 0), {});
  const env = runtimeEnv(def, 'ana', 1);
  assert.equal(env.FACTORY_PORT_API, '8180');
  assert.equal(env.COLLIE_API_PORT, '8180');
  assert.equal(env.COLLIE_DEV_DB, 'collie_ana');
  assert.equal(env.FACTORY_TEST_DB, 'eservices-test-ana');
  // The CEO's machine (index 0) runs no stack: no ports and no runtime env pointing at them.
  assert.equal(runtimeEnv(def, 'ceo', 0).COLLIE_API_PORT, undefined);
});

test('fill leaves unknown placeholders alone', () => {
  assert.equal(fill('{{a}}-{{b.c}}-{{zz}}', { a: 1, b: { c: 2 } }), '1-2-{{zz}}');
});

test("a database template without {{agent}} is refused: a refresh would drop a shared one, or the source itself", () => {
  const rt = (dev, test) => ({ db: { kind: 'postgres-docker', container: 'pg', user: 'u', source: 'shop', dev, ...(test ? { test } : {}) } });
  assert.match(validateRuntime(rt('shop'), collie()).join(' '), /db\.dev: must contain \{\{agent\}\}/);
  assert.match(validateRuntime(rt('shop_{{agent}}', 'shop_test'), collie()).join(' '), /db\.test: must contain \{\{agent\}\}/);
  assert.match(validateRuntime(rt('--if-exists{{agent}}'), collie()).join(' '), /db\.dev: a name template/, 'never an option');
  assert.deepEqual(validateRuntime(rt('shop_{{agent}}', 'shop-test-{{agent}}'), collie()), []);
});

test('db.port gives each machine its own Postgres: container, port and env, and its base can collide like a service\'s', () => {
  const def = collie();
  assert.equal(dbServer(def, 'ana', 11), null, 'without db.port the databases stay in the source\'s container');
  assert.equal(runtimeEnv(def, 'ana', 11).FACTORY_DB_PORT, undefined);
  def.runtime.db.port = 5432;
  def.runtime.env.DB_PORT = '{{db.port}}';
  assert.deepEqual(validateRuntime(def.runtime, def), []);
  assert.deepEqual(dbServer(def, 'ana', 11), { container: 'sf-collie-ana-db', port: 6532 });
  assert.equal(dbServer(def, 'ceo', 0), null);
  const env = runtimeEnv(def, 'ana', 11);
  assert.deepEqual([env.FACTORY_DB_PORT, env.DB_PORT], ['6532', '6532']);
  assert.ok(basePorts(def.runtime).includes(5432), 'other projects see it taken');
  assert.match(validateRuntime(def.runtime, def, new Set([32])).join(' '), /db\.port: .*another project/);
  def.runtime.db.port = 5480; // the api is on 8080
  assert.match(validateRuntime(def.runtime, def).join(' '), /db\.port: .*collides with another of this project's/);
  def.runtime.db.port = '5432';
  assert.match(validateRuntime(def.runtime, def).join(' '), /db\.port: base port between/);
  delete def.runtime.db.port;
  assert.match(validateRuntime(def.runtime, def).join(' '), /\{\{db\.port\}\} needs db\.port/);
});

test('a runtime list given as text or an object is reported, not thrown on or crashed on later', () => {
  assert.match(validateRuntime({ forbiddenHosts: 'staging.shop.com' }, collie()).join(' '), /forbiddenHosts: a list/);
  assert.match(validateRuntime({ services: { api: 8080 } }, collie()).join(' '), /services: a list/);
  assert.match(validateRuntime({ install: [null] }, collie()).join(' '), /install: each entry must be an object/);
});

test("a service whose machines would share ports with another project's is refused (the agents are shared)", () => {
  const rt = { services: [{ key: 'web', base: 3100 }] };
  assert.match(validateRuntime(rt, collie(), new Set([0])).join(' '), /collides with a port of another project/);
  assert.deepEqual(validateRuntime(rt, collie(), new Set([80])), []);
});

test('the parent repo of a change across repos: the issues repo, else the root, else none', () => {
  const repos = [{ name: 'app', github: 'o/app' }, { name: 'api', github: 'o/api' }];
  assert.equal(parentRepo({ repos, root: 'app', issues: { mode: 'one', repo: 'o/api' } }), 'o/api');
  assert.equal(parentRepo({ repos, root: 'app', issues: { mode: 'all' } }), 'o/app');
  assert.equal(parentRepo({ repos, root: null, issues: { mode: 'all' } }), null);
  assert.equal(parentRepo({ repos: repos.slice(0, 1), root: null, issues: { mode: 'one', repo: 'o/app' } }), null, 'one repo: no children to find');
  assert.deepEqual(childRepos({ repos, root: 'app', issues: { mode: 'all' } }).map((r) => r.name), ['api']);
  assert.deepEqual(childRepos({ repos, root: null, issues: { mode: 'all' } }), [], 'no parent: no children');
});
