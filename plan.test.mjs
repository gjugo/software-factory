import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { check } from './bin/guard.mjs';
import { planComment, planFromComment, planImages, supersededComment } from './plan.mjs';
import { planTask } from './prompts.mjs';
import { sessionEnv } from './terminal.mjs';

const PLAN = '### Summary\nAdd a filter.\n\n### Open questions\n1. Which default? A or B. Recommend A.';

test('a plan comment gives back the plan it was made from', () => {
  const body = planComment({ version: 2, text: PLAN, agent: 'ana', approveLabel: 'factory:plan-approved', images: [] });
  assert.equal(planFromComment(body), PLAN);
  assert.match(body, /## Factory plan v2/);
  assert.match(body, /factory:plan-approved/);
});

test('your edit on GitHub is what planFromComment returns; line endings and trailing spaces are not an edit', () => {
  const body = planComment({ version: 1, text: PLAN, agent: 'ana', approveLabel: 'x', images: [] });
  assert.equal(planFromComment(body.replace(/\n/g, '  \r\n')), PLAN);
  const edited = body.replace('Recommend A.', 'Recommend A. Manager: B.');
  assert.equal(planFromComment(edited), PLAN.replace('Recommend A.', 'Recommend A. Manager: B.'));
});

test('a comment whose markers were deleted has no plan to read', () => {
  assert.equal(planFromComment('## Factory plan v1\n\njust text'), null);
});

test('only uploaded images are shown, with their captions', () => {
  const body = planComment({ version: 1, text: PLAN, agent: 'ana', approveLabel: 'x', images: [{ name: '01.png', caption: 'Proposed, desktop', url: 'https://x/01.png?raw=true' }, { name: '02.png', caption: 'Not uploaded', url: null }] });
  assert.match(body, /!\[Proposed, desktop\]\(https:\/\/x\/01\.png\?raw=true\)/);
  assert.doesNotMatch(body, /Not uploaded/);
});

test('a superseded plan keeps its text, folded, with a link to the next one', () => {
  const body = supersededComment({ version: 1, text: PLAN, newUrl: 'https://github.com/o/r/issues/1#issuecomment-9' });
  assert.match(body, /~~Factory plan v1~~/);
  assert.match(body, /issuecomment-9/);
  assert.match(body, /<details>/);
});

test('planImages keeps image files inside the allowed folders only, symlinks out included', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-test-'));
  const run = path.join(root, 'run');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(run);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(run, 'a.png'), 'png');
  fs.writeFileSync(path.join(run, 'notes.txt'), 'txt');
  fs.writeFileSync(path.join(outside, 'secret.png'), 'png');
  fs.symlinkSync(path.join(outside, 'secret.png'), path.join(run, 'link.png'));
  const got = planImages(
    [
      { file: path.join(run, 'a.png'), caption: 'ok' },
      { file: path.join(run, 'notes.txt') },
      { file: path.join(outside, 'secret.png') },
      { file: path.join(run, 'link.png') },
      { file: path.join(run, '..', 'outside', 'secret.png') },
      { file: path.join(run, 'missing.png') },
      null,
    ],
    [run],
  );
  assert.deepEqual(got.map((g) => path.basename(g.file)), ['a.png']);
  fs.rmSync(root, { recursive: true, force: true });
});

test("the planner may write in its run's output folder, not in the repos", () => {
  const env = { FACTORY_ROLE: 'plan', FACTORY_WORKDIR: '/m/work/collie', FACTORY_TMP: '/m/tmp', FACTORY_OUT: '/runs/r1/out' };
  assert.equal(check({ tool_name: 'Write', tool_input: { file_path: '/runs/r1/out/home.txt' } }, env), null);
  assert.match(check({ tool_name: 'Write', tool_input: { file_path: '/runs/r2/out/x.txt' } }, env), /don't change files/);
  assert.match(check({ tool_name: 'Edit', tool_input: { file_path: '/m/work/collie/collie-ui/app/page.tsx' } }, env), /don't change files/);
  assert.match(check({ tool_name: 'Bash', tool_input: { command: 'git commit -m x' } }, env), /don't commit/);
});

test('a key meant for another role is taken out of the session environment', () => {
  const env = sessionEnv({ OPENAI_API_KEY: 'sk-x', PATH: '/bin' }, { OPENAI_API_KEY: null });
  assert.equal('OPENAI_API_KEY' in env, false);
  assert.equal(env.PATH, '/bin');
  assert.equal(sessionEnv({ PATH: '/bin' }, { OPENAI_API_KEY: 'sk-x' }).OPENAI_API_KEY, 'sk-x');
});

test("a revision shows the planner only the manager's replies since its last version", () => {
  const job = {
    issue: 7, title: 'Filters', body: 'b', url: 'u',
    plan: { version: 1, text: PLAN, seenUntil: 100, images: [] },
    comments: [
      { author: 'gj', at: 50, body: 'old question answered before v1', factory: false },
      { author: 'factory', at: 120, body: 'plan comment', factory: true },
      { author: 'gj', at: 150, body: '1: B please', factory: false },
    ],
  };
  const t = planTask(job, { resumed: true, discuss: false, note: '' });
  assert.match(t, /1: B please/);
  assert.doesNotMatch(t, /old question answered/);
});
