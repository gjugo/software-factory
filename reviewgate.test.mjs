import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeReview, missingChecks, reviewGate } from './reviewgate.mjs';

const COMPLETE = [
  { check: '/simplify', result: '2 cleanups applied' },
  { check: '/code-review high --fix', result: '3 findings, 3 fixed' },
  { check: '/security-review', result: 'no findings' },
  { check: 'tests', result: 'unit 412 ✓' },
];
const without = (name) => COMPLETE.filter((e) => !e.check.startsWith(name));

test('a complete review misses nothing', () => {
  assert.deepEqual(missingChecks(COMPLETE), []);
});

test('no review misses every check', () => {
  const all = ['/simplify', '/code-review', '/security-review (run, or skipped with a reason)', 'tests'];
  assert.deepEqual(missingChecks(undefined), all);
  assert.deepEqual(missingChecks([]), all);
  assert.deepEqual(missingChecks('ran everything'), all);
  assert.deepEqual(missingChecks(null), all);
});

test('a single missing check is named, and only it', () => {
  assert.deepEqual(missingChecks(without('/simplify')), ['/simplify']);
  assert.deepEqual(missingChecks(without('/code-review')), ['/code-review']);
  assert.deepEqual(missingChecks(without('/security-review')), ['/security-review (run, or skipped with a reason)']);
  assert.deepEqual(missingChecks(without('tests')), ['tests']);
});

test('an entry with no result does not count', () => {
  assert.deepEqual(missingChecks([...without('/simplify'), { check: '/simplify', result: ' ' }]), ['/simplify']);
});

test('/security-review skipped with a reason counts; a bare skip does not', () => {
  const withSec = (result) => [...without('/security-review'), { check: '/security-review', result }];
  assert.deepEqual(missingChecks(withSec('skipped: docs and tests only, no attack surface')), []);
  assert.deepEqual(missingChecks(withSec('Skipped — pure styling')), []);
  for (const bare of ['skipped', 'Skipped.', 'not run', 'n/a']) assert.deepEqual(missingChecks(withSec(bare)), ['/security-review (skipped without a reason)'], bare);
});

test('a skip worded another way is still a bare skip', () => {
  const withSec = (result) => [...without('/security-review'), { check: '/security-review', result }];
  for (const bare of ['Skipping.', 'was skipped', 'did not run', 'Not applicable']) assert.deepEqual(missingChecks(withSec(bare)), ['/security-review (skipped without a reason)'], bare);
  assert.deepEqual(missingChecks(withSec('Not run — no attack surface')), []);
});

test('/simplify, /code-review and the tests may not be skipped, even with a reason', () => {
  const skip = (name, result) => [...without(name), { check: name, result }];
  assert.deepEqual(missingChecks(skip('/simplify', 'skipped: small change')), ['/simplify']);
  assert.deepEqual(missingChecks(skip('/code-review', 'not run')), ['/code-review']);
  assert.deepEqual(missingChecks(skip('tests', 'skipped')), ['tests']);
  assert.deepEqual(missingChecks(skip('tests', 'unit 40 ✓, e2e skipped (no stack)')), []);
});

test('a send-back’s review replaces the same checks and keeps the build’s others', () => {
  const merged = mergeReview(without('/simplify'), [{ check: '/simplify', result: '1 cleanup' }, { check: 'tests', result: 'unit 413 ✓' }]);
  assert.deepEqual(missingChecks(merged), []);
  assert.equal(merged.filter((e) => e.check === 'tests').length, 1);
  assert.deepEqual(mergeReview(null, COMPLETE), COMPLETE);
  const relevel = mergeReview(COMPLETE, [{ check: '/code-review medium --fix', result: 'no findings' }]);
  assert.deepEqual(relevel.filter((e) => e.check.startsWith('/code-review')).map((e) => e.check), ['/code-review medium --fix']);
});

test('test tiers named other ways count as the tests entry', () => {
  for (const check of ['node --test', 'unit tests', 'E2E']) assert.deepEqual(missingChecks([...without('tests'), { check, result: 'ok' }]), [], check);
});

test('entries that are not {check, result} count for nothing', () => {
  assert.equal(missingChecks(['/simplify: done', null, 42]).length, 4);
});

test('a complete build goes straight to QA', () => {
  assert.deepEqual(reviewGate({ devReview: COMPLETE }, 'build'), { missing: [], sendBack: false });
});

test('an incomplete build is sent back once, then goes on to QA with the missing checks', () => {
  const job = { devReview: without('/simplify') };
  assert.deepEqual(reviewGate(job, 'build'), { missing: ['/simplify'], sendBack: true });
  job.fixKind = 'review'; // the project's sendToFix sets it when it sends the build back
  assert.deepEqual(reviewGate(job, 'fix'), { missing: ['/simplify'], sendBack: false });
});

test('a build finished by a continue session is gated too', () => {
  assert.equal(reviewGate({ fixKind: 'continue' }, 'fix').sendBack, true);
});

test('a QA fix round is not gated', () => {
  assert.equal(reviewGate({ fixKind: null, devReview: [] }, 'fix'), null);
});

test('tests skipped with a reason count when the factory runs the suites: the developer may not', () => {
  const skip = (result) => [...without('tests'), { check: 'tests', result }];
  const gated = (result, kind) => reviewGate({ devReview: skip(result) }, kind ?? 'build', { gated: true });
  assert.deepEqual(gated('skipped: copy only, no test covers it'), { missing: [], sendBack: false });
  assert.deepEqual(gated('not run: nothing related, the factory runs the suites'), { missing: [], sendBack: false });
  assert.deepEqual(gated('skipped'), { missing: ['tests (skipped without a reason)'], sendBack: true });
  assert.deepEqual(reviewGate({ devReview: without('tests') }, 'build', { gated: true }), { missing: ['tests'], sendBack: true });
  assert.deepEqual(missingChecks(skip('skipped: copy only')), ['tests'], 'without gates they always run');
});
