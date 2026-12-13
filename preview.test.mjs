import assert from 'node:assert/strict';
import test from 'node:test';
import { createPreview } from './preview.mjs';

/** A preview whose machine records what it is asked to check out, then stops there (no services in a test). */
function setup() {
  const lines = [];
  let plan = null;
  let ended = null;
  const preview = createPreview({
    config: { agents: ['ana'], preview: { index: 19, openBrowser: false } },
    openLog: () => ({ id: 'run-1', log: { push: (kind, text) => lines.push(text) }, end: (ok) => { ended = ok; } }),
    onChange: () => undefined,
    activity: () => undefined,
  });
  const machines = {
    ports: () => ({ web: 1 }),
    release: async () => undefined,
    prepare: async (name, p) => {
      plan = p;
      throw new Error('no machine in a test');
    },
  };
  const def = { slug: 'shop', name: 'Shop', runtime: { start: 'echo up', services: [{ key: 'web' }] }, repos: [{ name: 'api', github: 'o/api', defaultBranch: 'main' }, { name: 'web', github: 'o/web', defaultBranch: 'develop' }] };
  return { preview, project: { def, machines }, lines, plan: () => plan, ended: () => ended };
}

test('a preview checks out the refs its caller names, says them in its first line, and the default branch elsewhere', async () => {
  const s = setup();
  s.preview.start(s.project, { id: '16', issue: 16, column: 'phases' }, { api: 'origin/factory/feature-16-x' }, 'phases landed so far: #17 (1 of 2)');
  for (let i = 0; i < 50 && s.ended() === null; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(s.plan(), { api: { detach: 'origin/factory/feature-16-x' }, web: { detach: 'origin/develop' } });
  assert.equal(s.lines[0], '── preview of #16 (phases landed so far: #17 (1 of 2)): api @ origin/factory/feature-16-x, web @ origin/develop');
  assert.equal(s.ended(), false);
});

test('a merged or closed issue is not previewed', () => {
  const s = setup();
  assert.throws(() => s.preview.start(s.project, { id: '5', issue: 5, column: 'merged' }, {}), /#5 is merged/);
});
