import assert from 'node:assert/strict';
import test from 'node:test';
import { missingChecks, reviewGate, sendBackWhy } from './reviewgate.mjs';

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

test('test tiers named other ways count as the tests entry', () => {
  for (const check of ['node --test', 'unit tests', 'E2E']) assert.deepEqual(missingChecks([...without('tests'), { check, result: 'ok' }]), [], check);
});

test('a complete build goes straight to QA', () => {
  assert.deepEqual(reviewGate({ devReview: COMPLETE }, 'build'), { gated: true, missing: [], sendBack: false });
});

test('an incomplete build is sent back once, then goes on to QA with the missing checks', () => {
  const job = { devReview: without('/simplify') };
  assert.deepEqual(reviewGate(job, 'build'), { gated: true, missing: ['/simplify'], sendBack: true });
  // the project sets these when it sends it back
  Object.assign(job, { reviewSentBack: true, fixKind: 'review' });
  assert.deepEqual(reviewGate(job, 'fix'), { gated: true, missing: ['/simplify'], sendBack: false });
});

test('a build finished by a continue session is gated too', () => {
  assert.equal(reviewGate({ fixKind: 'continue' }, 'fix').sendBack, true);
});

test('a QA fix round is not gated', () => {
  assert.deepEqual(reviewGate({ fixKind: null }, 'fix'), { gated: false, missing: [], sendBack: false });
});

test('the send-back message lists exactly the missing checks', () => {
  const why = sendBackWhy(['/simplify', 'tests']);
  assert.match(why.split('\n')[0], /^Adversarial review incomplete: your report is missing \/simplify, tests\.$/);
});
