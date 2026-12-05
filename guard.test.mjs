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
