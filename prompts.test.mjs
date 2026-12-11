import assert from 'node:assert/strict';
import test from 'node:test';
import { qaTask } from './prompts.mjs';

const JOB = { issue: 8, title: 'A change', round: 0, prs: [{ repo: 'acme/app', number: 3, url: 'https://github.com/acme/app/pull/3' }] };

test('the QA task names the checks missing from the developer’s review', () => {
  const task = qaTask({ ...JOB, reviewMissing: ['/simplify', 'tests'] });
  assert.match(task, /missing \/simplify, tests\. Report each one/);
});

test('a complete review adds no such line', () => {
  assert.doesNotMatch(qaTask({ ...JOB, reviewMissing: [] }), /incomplete/);
  assert.doesNotMatch(qaTask(JOB), /incomplete/);
});
