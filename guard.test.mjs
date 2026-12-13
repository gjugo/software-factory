import assert from 'node:assert/strict';
import test from 'node:test';
import { check } from './bin/guard.mjs';

const bash = (command, env = {}) => check({ tool_name: 'Bash', tool_input: { command } }, { FACTORY_ROLE: 'dev', FACTORY_WORKDIR: '/w', ...env });

test("the project's own hosts are blocked, from FACTORY_FORBIDDEN_HOSTS", () => {
  const env = { FACTORY_FORBIDDEN_HOSTS: 'shop\\.example\\.com\nstaging\\.shop' };
  assert.match(bash('curl https://shop.example.com/api', env), /local stack/);
  assert.match(bash('curl -s https://staging.shop.io/x', env), /local stack/);
  assert.equal(bash('curl http://localhost:8180/health', env), null);
});

test('cloud hosting is blocked for every project, and a bad project pattern is skipped, not fatal', () => {
  assert.match(bash('curl https://my-api-abc.run.app/'), /local stack/);
  assert.equal(bash('curl http://localhost:3100/', { FACTORY_FORBIDDEN_HOSTS: '([' }), null);
});

test("the factory's own files are off limits", () => {
  const read = (file) => check({ tool_name: 'Read', tool_input: { file_path: file } }, {});
  assert.ok(read('/Users/x/.software-factory/projects/shop/state.json'));
  assert.ok(read('/Users/x/.software-factory/projects/shop/project.json'));
  assert.ok(read('/Users/x/.software-factory/projects/shop/test-accounts.json'));
  assert.equal(read('/Users/x/.software-factory/projects/shop/machines/ana/work/shop/README.md'), null);
});

test('a project host pattern anchored at the host still catches a URL with a path', () => {
  const env = { FACTORY_FORBIDDEN_HOSTS: '\\.shop\\.com$' };
  assert.match(bash('curl -s https://api.shop.com/v1/orders', env), /local stack/);
  assert.match(bash('wget http://user@staging.shop.com:8443/x', env), /local stack/);
  assert.equal(bash('curl http://localhost:3100/shop.com.html', env), null);
});

test("the factory's files are off limits through the session's variables and a home elsewhere", () => {
  const env = { FACTORY_HOME: '/tmp/sf-try', FACTORY_PROJECT_DIR: '/tmp/sf-try/projects/shop' };
  assert.ok(bash('cat "$FACTORY_PROJECT_DIR/state.json"', env));
  assert.ok(bash('cat ${FACTORY_PROJECT_DIR}/project.json', env));
  assert.ok(bash('cat $FACTORY_HOME/lan-token', env));
  assert.ok(check({ tool_name: 'Read', tool_input: { file_path: '/tmp/sf-try/env.json' } }, env));
  assert.ok(check({ tool_name: 'Read', tool_input: { file_path: '/tmp/sf-try/projects/shop/state.json' } }, env));
  assert.equal(check({ tool_name: 'Read', tool_input: { file_path: '/tmp/sf-try/projects/shop/machines/ana/work/shop/web/state.json' } }, env), null);
  assert.equal(bash('node "$FACTORY_BIN/account.mjs" list', env), null);
});

test("a feature branch takes pushes only from the plan's own fix session (FACTORY_BRANCH)", () => {
  const own = { FACTORY_BRANCH: 'factory/feature-16-feature-branches' };
  const phase = { FACTORY_BRANCH: 'factory/issue-17-phase-one' };
  // the parent's fix session pushes its own branch, in any spelling
  assert.equal(bash('git push origin factory/feature-16-feature-branches', own), null);
  assert.equal(bash('git push -u origin HEAD:refs/heads/factory/feature-16-feature-branches', own), null);
  // a phase pushes its own branch and opens its PR into the feature branch
  assert.equal(bash('git push -u origin factory/issue-17-phase-one', phase), null);
  assert.equal(bash('git push -u origin factory/issue-17-phase-one && gh pr create --base factory/feature-16-feature-branches --title x', phase), null);
  // but never pushes the feature branch itself, however it is written
  for (const cmd of [
    'git push origin factory/feature-16-feature-branches',
    'git push origin HEAD:factory/feature-16-feature-branches',
    'git push origin HEAD:refs/heads/factory/feature-16-feature-branches',
    'git push https://github.com/o/r.git HEAD:"factory/feature-16-feature-branches"',
    "git push upstream 'factory/feature-16-feature-branches'",
    'B=factory/feature-16-feature-branches; git push origin "HEAD:$B"',
  ]) assert.match(bash(cmd, phase) ?? '', /feature branch/, cmd);
  // nor another plan's feature branch, from the parent's own session
  assert.match(bash('git push origin HEAD:factory/feature-x', own), /feature branch/);
  assert.match(bash('git push origin HEAD:factory/feature-x', {}), /feature branch/);
  // nor through the API's merges and refs
  assert.match(bash('gh api repos/o/r/merges -f base=factory/feature-16-feature-branches -f head=main', phase), /feature branch/);
  // a force push stays refused, own branch or not
  assert.match(bash('git push origin +factory/feature-16-feature-branches', own), /force-push/);
});
