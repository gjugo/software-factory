import assert from 'node:assert/strict';
import test from 'node:test';
import { branchSlug, createFamily, editLinks, namer, parseRef, pickChildren } from './family.mjs';

const REPOS = [
  { name: 'shop', github: 'acme/shop' },
  { name: 'shop-api', github: 'acme/shop-api' },
  { name: 'shop-ui', github: 'acme/shop-ui' },
];
const parent = { repo: 'acme/shop', number: 118, headRef: 'docs/platform-fee-2-65', body: 'Docs follow the fee change.' };
const pr = (repo, number, headRefName, body = '') => ({ repo, number, headRefName, body, title: `t${number}`, state: 'MERGED', url: `https://github.com/${repo}/pull/${number}` });

test('branchSlug drops the type part', () => {
  assert.equal(branchSlug('feat/platform-fee-2-65'), 'platform-fee-2-65');
  assert.equal(branchSlug('Docs/Platform-Fee'), 'platform-fee');
  assert.equal(branchSlug('no-type'), 'no-type');
});

test('namer finds a PR by full name, short name or link, and not by a longer number or another repo', () => {
  assert.ok(namer('acme/shop-api', 102)('see acme/shop-api#102 first'));
  assert.ok(namer('acme/shop-api', 102)('(shop-api#102)'));
  assert.ok(namer('acme/shop-api', 102)('https://github.com/acme/shop-api/pull/102'));
  assert.ok(!namer('acme/shop-api', 102)('shop-api#1020'));
  assert.ok(!namer('acme/shop', 118)('shop-api#118'), 'shop-api#118 is not shop#118');
  assert.ok(namer('acme/shop', 118)('Part of acme/shop#118'));
});

test('pickChildren matches the branch, links either way, and your corrections', () => {
  const candidates = [
    pr('acme/shop-api', 102, 'feat/platform-fee-2-65'),
    pr('acme/shop-ui', 181, 'fix/other', 'Follows acme/shop#118.'),
    pr('acme/shop-ui', 5, 'feat/unrelated'),
    pr('acme/shop', 99, 'feat/platform-fee-2-65'), // the parent's own repo: never a child
  ];
  const got = pickChildren({ ...parent, body: 'and shop-ui#5' }, candidates);
  assert.deepEqual(got.map((c) => [c.number, c.why]), [[102, 'branch'], [181, 'names the parent'], [5, 'parent names it']]);
  const fixed = pickChildren(parent, candidates, { add: [{ repo: 'acme/shop-ui', number: 7 }], remove: [{ repo: 'acme/shop-api', number: 102 }] });
  assert.deepEqual(fixed.map((c) => [c.number, c.why]), [[181, 'names the parent'], [7, 'added by you']]);
  const known = pickChildren(parent, candidates, { add: [{ repo: 'acme/shop-ui', number: 5 }] }).find((c) => c.number === 5);
  assert.deepEqual([known.title, known.state, known.why], ['t5', 'MERGED', 'added by you'], 'a PR added by hand shows its title and state when it is a recent one');
});

test('pickChildren ignores a short branch name: it would match unrelated work', () => {
  assert.deepEqual(pickChildren({ ...parent, headRef: 'docs/fee' }, [pr('acme/shop-api', 3, 'feat/fee')]), []);
});

test('parseRef takes a short name, a full name or a link to a configured repo, nothing else', () => {
  const kids = REPOS.slice(1);
  assert.deepEqual(parseRef('shop-api#12', kids), { repo: 'acme/shop-api', number: 12 });
  assert.deepEqual(parseRef(' acme/shop-ui#3 ', kids), { repo: 'acme/shop-ui', number: 3 });
  assert.deepEqual(parseRef('https://github.com/acme/shop-ui/pull/181/files', kids), { repo: 'acme/shop-ui', number: 181 });
  assert.throws(() => parseRef('shop#118', kids), /not one of/);
  assert.throws(() => parseRef('evil/repo#1', kids), /not one of/);
  assert.throws(() => parseRef('--repo=x#1', kids), /name a pull request/);
  assert.throws(() => parseRef('shop-api#0', kids), /not a pull request number/);
});

test('editLinks keeps a PR in one list: the last thing you did', () => {
  const ref = { repo: 'acme/shop-ui', number: 7 };
  const added = editLinks(undefined, ref, true);
  assert.deepEqual(added, { add: [ref], remove: [] });
  assert.deepEqual(editLinks(added, ref, false), { add: [], remove: [ref] });
});

test('createFamily lists the child repos once per minute, one call at a time, and keeps the last list when GitHub fails', async () => {
  let calls = 0;
  let fail = false;
  const gh = { recentPrs: async (repo) => { calls++; await null; if (fail) throw new Error('down'); return [{ number: 102, headRefName: 'feat/x', body: '', title: 't', state: 'OPEN', url: 'u', repo: 'ignored' }]; } };
  const fam = createFamily({ gh, childRepos: () => REPOS.slice(1) });
  const [a, b] = await Promise.all([fam.candidates(), fam.candidates()]);
  assert.equal(calls, 2, 'one call per child repo, shared by both callers');
  assert.deepEqual(a.map((c) => c.repo), ['acme/shop-api', 'acme/shop-ui']);
  assert.deepEqual(a, b);
  const realNow = Date.now;
  Date.now = () => realNow() + 61_000;
  try {
    fail = true;
    assert.deepEqual(await fam.candidates(), a, 'the last list when GitHub fails');
    const before = calls;
    await fam.candidates();
    assert.equal(calls, before, 'a failing GitHub is asked again a minute later, not on every view');
  } finally {
    Date.now = realNow;
  }
  assert.throws(() => fam.parseRef('shop#1'), /not one of/);
});
