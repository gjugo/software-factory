import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { approveTogether, baseCheck, baseOf, conflictFix, createFeatureBranches, deleteEmptyFeatureBranches, featureBranch, featurePrBody, featureReport, featureVars, openFeaturePrs, phaseFeature, syncFeatureBranches } from './feature.mjs';
import { featureRef, refName } from './github.mjs';
import { fixTask, qaTask, rolePrompt } from './prompts.mjs';

const def = {
  repos: [
    { name: 'web', github: 'o/web', defaultBranch: 'main' },
    { name: 'api', github: 'o/api', defaultBranch: 'develop' },
  ],
  mergeOrder: ['api'],
};
const FEATURE = 'factory/feature-16-gift-cards';
const parent = { id: '16', repo: 'o/api', issue: 16, title: 'Gift cards', phases: [{ n: 1, title: 'API', issue: 17 }, { n: 2, title: 'UI', issue: 18 }], feature: { branch: FEATURE, at: 1, repos: { 'o/web': { created: 1 }, 'o/api': { created: 1 } } } };
const phase = { id: '17', repo: 'o/api', issue: 17, part: { of: 16, n: 1, total: 2, title: 'API' }, prs: [] };

/** A gh that answers from `data` and records every call. */
function fakeGh(data = {}) {
  const calls = [];
  const rec = (name, fn) => async (...args) => {
    calls.push([name, ...args]);
    return fn(...args);
  };
  return {
    calls,
    createBranch: rec('createBranch', (repo) => {
      if (data.failCreate?.includes(repo)) throw new Error('HTTP 403');
    }),
    compare: rec('compare', (repo) => {
      if (data.gone?.includes(repo)) throw new Error('HTTP 404');
      return data.ahead?.[repo] ?? 0;
    }),
    mergeInto: rec('mergeInto', (repo) => {
      if (data.failMerge?.includes(repo)) throw new Error('HTTP 502');
      return data.merge?.[repo] ?? 'up-to-date';
    }),
    fastForward: rec('fastForward', () => undefined),
    deleteBranch: rec('deleteBranch', (repo, name) => featureRef(name)),
    prsForBranch: rec('prsForBranch', (repo) => data.open?.[repo] ?? []),
    prCreate: rec('prCreate', (repo) => ({ number: 100 + calls.filter((c) => c[0] === 'prCreate').length, url: `https://github.com/${repo}/pull/1` })),
  };
}

test("the feature branch is named after the plan's issue: its id (a repo-number one in all mode) and title", () => {
  assert.equal(featureBranch({ id: '16', title: 'Gift cards at checkout!' }), 'factory/feature-16-gift-cards-at-checkout');
  assert.equal(featureBranch({ id: 'api-16', title: 'Phases on a feature branch' }), 'factory/feature-api-16-phases-on-a-feature-branch');
  assert.equal(refName(featureBranch({ id: 'web-3', title: '../../etc; rm -rf /' })), 'factory/feature-web-3-etc-rm-rf');
});

test('a branch name reaches gh only as a plain ref name', () => {
  for (const bad of ['-f', 'a..b', 'x y', 'a;b', 'a/', '$(id)', '', 'a//b']) assert.throws(() => refName(bad), /not a branch name/, bad);
  assert.equal(refName('factory/feature-1-x'), 'factory/feature-1-x');
});

test("a phase of a together-plan builds on and targets the feature branch; anything else its repo's default", () => {
  const [web, api] = def.repos;
  assert.equal(baseOf(phase, parent, api), FEATURE);
  assert.equal(baseOf(phase, parent, web), FEATURE);
  assert.equal(baseOf(phase, { ...parent, feature: undefined }, api), 'develop'); // approved each on its own
  assert.equal(baseOf({ ...phase, part: undefined }, parent, api), 'develop'); // not a phase
  assert.equal(baseOf(parent, null, web), 'main'); // the parent itself: its PRs go to the default branch
  assert.equal(phaseFeature(phase, null), null); // a phase whose parent left the board
});

test('approve-plan takes together as a boolean, true when left out, and refuses anything else', () => {
  assert.equal(approveTogether({}), true);
  assert.equal(approveTogether({ together: true }), true);
  assert.equal(approveTogether({ together: false }), false);
  for (const bad of ['yes', 'false', 1, 0, null, {}, []]) assert.throws(() => approveTogether({ together: bad }), /true or false/, String(bad));
});

test('the feature branch is created in every repo; after a failure only the rest are created', async () => {
  const feature = { branch: FEATURE, repos: {} };
  const gh = fakeGh({ failCreate: ['o/api'] });
  await assert.rejects(createFeatureBranches({ gh, repos: def.repos, feature, now: 5 }), /o\/api: HTTP 403 \(1 of 2 repos have it\)/);
  assert.deepEqual(feature.repos, { 'o/web': { created: 5 } });
  const again = fakeGh();
  await createFeatureBranches({ gh: again, repos: def.repos, feature, now: 6 });
  assert.deepEqual(again.calls, [['createBranch', 'o/api', FEATURE, 'develop']]);
  assert.deepEqual(feature.repos, { 'o/web': { created: 5 }, 'o/api': { created: 6 } });
});

test("a together-phase's PR aimed at the default branch goes back once, then waits for you; never to QA", () => {
  const job = { ...phase, prs: [{ repo: 'o/api', number: 7, state: 'OPEN', base: 'develop' }, { repo: 'o/web', number: 8, state: 'OPEN', base: FEATURE }] };
  const first = baseCheck(job, FEATURE);
  assert.match(first.sendBack, /o\/api#7 targets develop/);
  assert.match(first.sendBack, /gh pr edit 7 -R o\/api --base factory\/feature-16-gift-cards/);
  assert.doesNotMatch(first.sendBack, /o\/web#8/);
  assert.match(baseCheck({ ...job, baseSentBack: true }, FEATURE).needsYou, /even after it was sent back/);
  assert.equal(baseCheck({ ...job, prs: [job.prs[1]] }, FEATURE), null);
  assert.equal(baseCheck({ ...job, prs: [{ ...job.prs[0], state: 'MERGED' }] }, FEATURE), null);
});

test('when every phase has landed, one PR per repo that is ahead opens, feature into default, in merge order', async () => {
  const gh = fakeGh({ ahead: { 'o/web': 3, 'o/api': 2 } });
  const phases = [{ n: 1, title: 'API', issue: 17, prs: [{ repo: 'o/api', number: 7, url: 'https://github.com/o/api/pull/7' }] }, { n: 2, title: 'UI', issue: 18, prs: [{ repo: 'o/web', number: 8, url: 'https://github.com/o/web/pull/8' }] }];
  const prs = await openFeaturePrs({ gh, def, parent, phases });
  const created = gh.calls.filter((c) => c[0] === 'prCreate');
  assert.deepEqual(created.map((c) => [c[1], c[2].base, c[2].head]), [['o/api', 'develop', FEATURE], ['o/web', 'main', FEATURE]]);
  assert.deepEqual(prs.map((p) => [p.repo, p.number, p.base]), [['o/api', 101, 'develop'], ['o/web', 102, 'main']]);
  const body = created[0][2].body;
  assert.match(body, /Part of o\/api#16/);
  assert.match(body, /- #17: phase 1, API \(https:\/\/github\.com\/o\/api\/pull\/7\)\n- #18: phase 2, UI\n/);
  assert.match(body, /Merge order: o\/api, o\/web/);
});

test('a repo the phases never changed gets no PR', async () => {
  const gh = fakeGh({ ahead: { 'o/web': 0, 'o/api': 4 } });
  const prs = await openFeaturePrs({ gh, def, parent, phases: [] });
  assert.deepEqual(prs.map((p) => p.repo), ['o/api']);
  assert.deepEqual(gh.calls.filter((c) => c[0] === 'prCreate').map((c) => c[1]), ['o/api']);
  assert.doesNotMatch(gh.calls.find((c) => c[0] === 'prCreate')[2].body, /Merge order/);
});

test('opening the feature PRs again finds the ones already open instead of opening a second', async () => {
  const gh = fakeGh({ ahead: { 'o/web': 1, 'o/api': 1 }, open: { 'o/api': [{ number: 55, url: 'https://github.com/o/api/pull/55', state: 'OPEN', baseRefName: 'develop' }], 'o/web': [{ number: 9, state: 'CLOSED', url: 'x' }] } });
  const prs = await openFeaturePrs({ gh, def, parent, phases: [] });
  assert.deepEqual(prs.map((p) => [p.repo, p.number]), [['o/api', 55], ['o/web', 101]]);
  assert.deepEqual(gh.calls.filter((c) => c[0] === 'prCreate').map((c) => c[1]), ['o/web']);
});

test("the feature's QA hears the phases' summaries and that each passed its own review and QA", () => {
  const r = featureReport([{ n: 1, issue: 17, summary: 'API built', prs: [{ url: 'https://github.com/o/api/pull/7' }] }, { n: 2, issue: 18, prs: [] }]);
  assert.equal(r.devSummary, 'Phase 1 (#17): API built');
  assert.match(r.devReview[0].result, /every phase passed its own adversarial review .* and QA before it landed: #17 \(https:\/\/github\.com\/o\/api\/pull\/7\); #18/);
  assert.match(featurePrBody({ parent, phases: [], repo: 'o/api', order: ['o/api'] }), /landed on `factory\/feature-16-gift-cards`/);
});

test("the feature's report and PR name what a phase left undone instead of claiming every phase passed", () => {
  const phases = [{ n: 1, issue: 17, summary: 'API', prs: [], reviewMissing: ['/security-review (run, or skipped with a reason)'] }, { n: 2, issue: 18, prs: [], byHand: true }];
  const { result } = featureReport(phases).devReview[0];
  assert.doesNotMatch(result, /every phase passed/);
  assert.match(result, /#17 reached QA with its adversarial review missing \/security-review/);
  assert.match(result, /#18 was merged on GitHub by hand/);
  const body = featurePrBody({ parent, phases, repo: 'o/api', order: ['o/api'] });
  assert.doesNotMatch(body, /Each phase passed/);
  assert.match(body, /Left undone in the phases:\n- #17 reached QA/);
});

test('a repo the feature branch was never created in (added to the project since) is not compared', async () => {
  const gh = fakeGh({ ahead: { 'o/api': 2 } });
  const only = { ...parent, feature: { ...parent.feature, repos: { 'o/api': { created: 1 } } } };
  const prs = await openFeaturePrs({ gh, def, parent: only, phases: [] });
  assert.deepEqual(gh.calls.filter((c) => c[0] === 'compare').map((c) => c[1]), ['o/api']);
  assert.deepEqual(prs.map((p) => p.repo), ['o/api']);
});

test("a together-phase's developer reviews, and QA diffs, against the feature branch, not the default branch", () => {
  const FACTORY = path.dirname(fileURLToPath(import.meta.url));
  const dev = rolePrompt(FACTORY, 'dev', featureVars(FEATURE));
  assert.match(dev, /3\. Run the adversarial review below, in its order\. Your branch starts from the feature branch factory\/feature-16-gift-cards/);
  assert.match(dev, /\/code-review high --fix origin\/factory\/feature-16-gift-cards\.\.\.HEAD/);
  assert.match(dev, /against the feature branch factory\/feature-16-gift-cards, never the default branch/);
  const qa = rolePrompt(FACTORY, 'qa', featureVars(FEATURE));
  assert.match(qa, /git -C <repo> diff origin\/factory\/feature-16-gift-cards\.\.\.HEAD/);
  assert.match(qa, /--log-opts="origin\/factory\/feature-16-gift-cards\.\.HEAD"/);
  // any other session: the default branch, and no review range of its own
  assert.match(rolePrompt(FACTORY, 'dev', featureVars(null)), /3\. Run the adversarial review below, in its order\.\n/);
  assert.match(rolePrompt(FACTORY, 'qa', featureVars(null)), /diff origin\/<default branch>\.\.\.HEAD/);
});

test('QA and a fix of the whole feature are told it is the feature, on its branch', () => {
  const job = { ...parent, branch: FEATURE, round: 0, prs: [{ repo: 'o/api', number: 55, url: 'u' }] };
  for (const text of [qaTask(job, null), fixTask(job, 'QA failed', true, null)]) {
    assert.match(text, /This is the whole feature of the plan on this issue, not one phase/);
    assert.match(text, /landed on the feature branch factory\/feature-16-gift-cards \(#17 \(phase 1, API\), #18 \(phase 2, UI\)\)/);
    assert.match(text, /git push origin factory\/feature-16-gift-cards/);
  }
  assert.doesNotMatch(qaTask({ ...job, prs: [] }, null), /whole feature/); // not before its PRs are open
  assert.doesNotMatch(qaTask({ ...phase, round: 0, prs: [] }, parent), /whole feature of the plan/);
});

test('a fork PR with the same head branch name is never taken for the feature PR', async () => {
  const fork = { number: 66, url: 'https://github.com/o/api/pull/66', state: 'OPEN', baseRefName: 'develop', isCrossRepository: true };
  const gh = fakeGh({ ahead: { 'o/api': 1 }, open: { 'o/api': [fork] } });
  const prs = await openFeaturePrs({ gh, def, parent, phases: [] });
  assert.deepEqual(prs.map((p) => [p.repo, p.number]), [['o/api', 101]]);
});

const fresh = () => ({ branch: FEATURE, at: 1, repos: { 'o/web': { created: 1 }, 'o/api': { created: 1 } } });

test('syncing merges each default branch into the feature branch: merged and up to date both record the time', async () => {
  const feature = fresh();
  const gh = fakeGh({ ahead: { 'o/web': 2, 'o/api': 1 }, merge: { 'o/web': 'merged', 'o/api': 'up-to-date' } });
  const conflicts = await syncFeatureBranches({ gh, repos: def.repos, feature, now: 5 });
  assert.deepEqual(conflicts, []);
  assert.deepEqual(gh.calls.filter((c) => c[0] === 'mergeInto').map((c) => c.slice(1)), [['o/web', FEATURE, 'main'], ['o/api', FEATURE, 'develop']]);
  assert.deepEqual([feature.repos['o/web'].syncedAt, feature.repos['o/api'].syncedAt], [5, 5]);
});

test('a conflict is recorded on its repo (kept, with its first time) and returned; a later clean merge clears it', async () => {
  const feature = fresh();
  const conflicting = fakeGh({ ahead: { 'o/web': 2, 'o/api': 1 }, merge: { 'o/api': 'conflict' } });
  assert.deepEqual((await syncFeatureBranches({ gh: conflicting, repos: def.repos, feature, now: 5 })).map((r) => r.github), ['o/api']);
  assert.deepEqual(feature.repos['o/api'].conflict, { at: 5 });
  assert.equal(feature.repos['o/api'].syncedAt, undefined);
  assert.equal(feature.repos['o/web'].syncedAt, 5);
  await syncFeatureBranches({ gh: conflicting, repos: def.repos, feature, now: 9 });
  assert.deepEqual(feature.repos['o/api'].conflict, { at: 5 });
  await syncFeatureBranches({ gh: fakeGh({ ahead: { 'o/api': 1 }, merge: { 'o/api': 'merged' } }), repos: def.repos, feature, now: 12 });
  assert.equal(feature.repos['o/api'].conflict, undefined);
  assert.equal(feature.repos['o/api'].syncedAt, 12);
});

test('a feature branch with nothing of its own is fast-forwarded, never given a merge commit (it would count as ahead)', async () => {
  const feature = fresh();
  const gh = fakeGh({ ahead: { 'o/web': 0, 'o/api': 3 } });
  await syncFeatureBranches({ gh, repos: def.repos, feature, now: 5 });
  assert.deepEqual(gh.calls.filter((c) => c[0] === 'fastForward').map((c) => c.slice(1)), [['o/web', FEATURE, 'main']]);
  assert.deepEqual(gh.calls.filter((c) => c[0] === 'mergeInto').map((c) => c[1]), ['o/api']);
  assert.equal(feature.repos['o/web'].syncedAt, 5);
});

test('a repo that fails to sync keeps its error and does not stop the others; a repo without the branch is skipped', async () => {
  const feature = { branch: FEATURE, repos: { 'o/web': { created: 1 } } };
  const gh = fakeGh({ ahead: { 'o/web': 1 }, failMerge: ['o/web'] });
  assert.deepEqual(await syncFeatureBranches({ gh, repos: def.repos, feature, now: 5 }), []);
  assert.match(feature.repos['o/web'].syncError, /HTTP 502/);
  assert.equal(gh.calls.filter((c) => c[1] === 'o/api').length, 0);
});

test("the conflict fix names each repo's merge, and says merge, never rebase", () => {
  const text = conflictFix(fresh(), [def.repos[1]]);
  assert.match(text, /o\/api: factory\/feature-16-gift-cards conflicts with develop\. Merge origin\/develop into factory\/feature-16-gift-cards, resolve, run the gates and push\./);
  assert.match(text, /Merge, never rebase/);
});

test("after the merge, the feature branch goes only where it is 0 ahead, only by its own name; one already gone is left", async () => {
  const feature = fresh();
  const gh = fakeGh({ ahead: { 'o/web': 0 }, gone: ['o/api'] });
  const { deleted, failed } = await deleteEmptyFeatureBranches({ gh, repos: def.repos, feature });
  assert.deepEqual(deleted, ['o/web']);
  assert.deepEqual(failed, []);
  assert.deepEqual(gh.calls.filter((c) => c[0] === 'deleteBranch').map((c) => c.slice(1)), [['o/web', FEATURE]]);

  const ahead = fakeGh({ ahead: { 'o/web': 1, 'o/api': 4 } });
  assert.deepEqual((await deleteEmptyFeatureBranches({ gh: ahead, repos: def.repos, feature })).deleted, []);
  assert.equal(ahead.calls.filter((c) => c[0] === 'deleteBranch').length, 0);
});

test('gh changes or deletes a branch on GitHub only when it is a feature branch', () => {
  assert.equal(featureRef(FEATURE), FEATURE);
  for (const name of ['main', 'develop', 'factory/issue-17-api', 'factory/feature-', 'x/factory/feature-1', 'factory/feature-1/../../main', '-factory/feature-1']) assert.throws(() => featureRef(name), /not a (feature branch|branch name)/, name);
});

test('the fix of a feature branch whose PRs are not open yet works on the branch, opens no PR', () => {
  const p = { ...parent, branch: FEATURE, prs: [], phases: [{ ...parent.phases[0], merged: true }, parent.phases[1]], plan: { version: 1, text: 'THE WHOLE PLAN', approved: { at: 1 } } };
  const text = fixTask(p, 'Merge it.', false, null);
  assert.doesNotMatch(text, /THE WHOLE PLAN/); // its phases build the plan, not this fix
  assert.match(text, /You are fixing the feature branch factory\/feature-16-gift-cards of issue #16/);
  assert.match(text, /1 of 2 have landed on it so far/);
  assert.match(text, /git push origin factory\/feature-16-gift-cards\. Open no pull request\./);
  assert.doesNotMatch(text, /The pull requests:/);
});
