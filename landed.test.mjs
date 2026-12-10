import assert from 'node:assert/strict';
import test from 'node:test';
import { allMerged, namedPrs } from './landed.mjs';

const REPOS = [
  { name: 'shop', github: 'acme/shop' },
  { name: 'shop-api', github: 'acme/shop-api' },
  { name: 'shop-ui', github: 'acme/shop-ui' },
  { name: 'shop-admin', github: 'acme/shop-admin' },
];

test('a title naming a repo and a PR number gives that PR', () => {
  assert.deepEqual(namedPrs('Resolve merge conflicts on shop-api PR #102', REPOS), [{ repo: 'acme/shop-api', number: 102 }]);
  assert.deepEqual(namedPrs('Fix shop-admin pull request #31', REPOS), [{ repo: 'acme/shop-admin', number: 31 }]);
});

test('the longest repo name wins: shop-ui is not read as shop', () => {
  assert.deepEqual(namedPrs('shop-ui PR #181 and shop PR #7', REPOS), [
    { repo: 'acme/shop-ui', number: 181 },
    { repo: 'acme/shop', number: 7 },
  ]);
});

test('a PR link counts; the same PR named twice counts once', () => {
  const text = 'shop-api PR #102, see https://github.com/acme/shop-api/pull/102 and https://github.com/acme/shop-ui/pull/9';
  assert.deepEqual(namedPrs(text, REPOS), [
    { repo: 'acme/shop-api', number: 102 },
    { repo: 'acme/shop-ui', number: 9 },
  ]);
});

test('issue numbers, other repos and a repo name inside another word are not PRs', () => {
  assert.deepEqual(namedPrs('Depends on #102; see other/repo PR #3 and https://github.com/other/repo/pull/4', REPOS), []);
  assert.deepEqual(namedPrs('my-shop-api PR #5', REPOS), []);
  assert.deepEqual(namedPrs(undefined, REPOS), []);
});

test('the work is in only when every PR it waits on is merged', () => {
  assert.equal(allMerged(['MERGED', 'MERGED']), true);
  assert.equal(allMerged(['MERGED', 'OPEN']), false);
  assert.equal(allMerged(['MERGED', 'CLOSED']), false);
  assert.equal(allMerged([]), false);
});
