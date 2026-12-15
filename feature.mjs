// A plan built "together": its phases land on one feature branch per repo after their own QA, and the whole feature
// reaches the default branch as one pull request per repo, tested and merged as one. project.mjs wires these in; what
// talks to GitHub takes `gh` (github.mjs) as an argument, so the tests hand it a fake.
import { refOf } from './family.mjs';
import { FEATURE_PREFIX } from './github.mjs';
import { mergeOrder, repoBy } from './projects.mjs';
import { joinLines, oneLine, slug } from './util.mjs';

/** The feature branch of a plan's issue: factory/feature-<id>-<slug of its title>. */
export const featureBranch = (job) => `${FEATURE_PREFIX}${job.id}-${slug(job.title)}`;

/** The approve-plan body's `together`: true when left out; anything but a boolean is refused. */
export function approveTogether(body) {
  const t = body?.together;
  if (t === undefined) return true;
  if (typeof t !== 'boolean') throw new Error('together must be true or false');
  return t;
}

/** The feature branch a phase builds on and lands on: its parent's, when the plan was approved together; else null. */
export const phaseFeature = (job, parent) => (job.part && parent?.feature?.branch && parent.phases ? parent.feature.branch : null);

/** The branch `job`'s work starts from and its pull requests target in `repo`: the feature branch for a together-phase. */
export const baseOf = (job, parent, repo) => phaseFeature(job, parent) ?? repo.defaultBranch;

/**
 * The role prompts' vars that depend on the feature branch a session's phase is built on (`feature`, or null): where
 * its PRs go (dev.md), what QA diffs against (qa.md), and the range the developer's review skills take (dev.md: they
 * diff against the default branch otherwise, so they would review, and --fix, the phases that landed before it).
 */
export const featureVars = (feature) => ({
  PR_BASE: feature ? `the feature branch ${feature}, never the default branch (gh pr create --base ${feature})` : 'its default branch',
  DIFF_BASE: feature ? `origin/${feature}` : 'origin/<default branch>',
  REVIEW_SCOPE: feature ? ` Your branch starts from the feature branch ${feature}, which already holds the phases that landed before this one: run each check on this phase's changes only, naming origin/${feature}...HEAD as its target (for example /code-review high --fix origin/${feature}...HEAD), and change nothing outside them.` : '',
});

/**
 * Creates the feature branch in every repo that doesn't have it yet (recorded in feature.repos), from its default
 * branch. Throws on the first failure with how far it got; the repos created so far stay recorded, so a retry creates
 * only the rest.
 */
export async function createFeatureBranches({ gh, repos, feature, now = Date.now() }) {
  feature.repos ??= {};
  for (const r of repos) {
    if (feature.repos[r.github]?.created) continue;
    try {
      await gh.createBranch(r.github, feature.branch, r.defaultBranch);
    } catch (err) {
      const done = repos.filter((x) => feature.repos[x.github]?.created).length;
      throw new Error(`${r.github}: ${oneLine(err.message, 160)} (${done} of ${repos.length} repos have it)`);
    }
    feature.repos[r.github] = { ...feature.repos[r.github], created: now };
  }
}

/**
 * Wrong-base check after a build of a together-phase: null when every open PR targets the feature branch. Otherwise the
 * first time it goes back to the developer (sendBack: what to do); after that, to you (needsYou: why). Never to QA.
 */
export function baseCheck(job, feature) {
  const wrong = (job.prs ?? []).filter((p) => p.state !== 'MERGED' && p.base && p.base !== feature);
  if (!wrong.length) return null;
  const list = wrong.map((p) => `${refOf(p)} targets ${p.base}`).join(', ');
  if (job.baseSentBack) return { needsYou: `${list}, not the feature branch ${feature}, even after it was sent back: retarget it on GitHub, then Retry QA` };
  const cmds = wrong.map((p) => `gh pr edit ${p.number} -R ${p.repo} --base ${feature}`).join('; ');
  return { sendBack: `This issue is a phase of a plan built on the feature branch ${feature}, so every pull request must target it, not the default branch: ${list}. Retarget each one (${cmds}), check that its diff against ${feature} is only this phase, and update its body if it says otherwise.` };
}

/**
 * What the phases' own checks left undone, one line each: a review still missing checks at QA (`reviewMissing`), or a
 * phase merged on GitHub by hand (`byHand`) rather than landed by the factory after QA.
 */
const phaseGaps = (phases) => phases.flatMap((p) => [
  ...(p.reviewMissing?.length ? [`#${p.issue} reached QA with its adversarial review missing ${p.reviewMissing.join(', ')}`] : []),
  ...(p.byHand ? [`#${p.issue} was merged on GitHub by hand, not landed by the factory after its QA`] : []),
]);

/** A plan's issue built together: its phases build on, and land on, its feature branch. */
export const builtTogether = (job) => !!(job.feature?.branch && job.phases);
/** Every phase of a plan built together has landed on its feature branch. */
export const allLanded = (job) => !!job.phases?.length && job.phases.every((p) => p.merged);

/**
 * The body of the feature's PR in one repo: the phases and their PRs, the plan's issue, the merge order. `draft`: some
 * phases are still open (the PR stays a draft until every phase has landed).
 */
export function featurePrBody({ parent, phases, repo, order, draft = false }) {
  const lines = phases.map((p) => {
    const prs = (p.prs ?? []).filter((x) => x.repo === repo).map((x) => x.url).join(', ');
    return `- #${p.issue}: phase ${p.n}, ${p.title}${prs ? ` (${prs})` : ''}${draft && !p.merged ? ' (not landed yet)' : ''}`;
  });
  const gaps = phaseGaps(phases);
  const landed = phases.filter((p) => p.merged).length;
  return joinLines([
    draft
      ? `The feature of ${parent.repo}#${parent.issue} so far: ${landed} of ${phases.length} phases have landed on \`${parent.feature.branch}\`, each after its own adversarial review and QA${gaps.length ? ' (see below for what was left undone)' : ''}. The rest are still being built, so this pull request stays a draft until every phase has landed:`
      : `The whole of ${parent.repo}#${parent.issue}, built in ${phases.length} phases. ${gaps.length ? 'Each phase went through its own adversarial review and QA (see below for what was left undone)' : 'Each phase passed its own adversarial review and QA'}, then landed on \`${parent.feature.branch}\`:`,
    '',
    ...lines,
    ...(gaps.length ? ['', 'Left undone in the phases:', ...gaps.map((g) => `- ${g}`)] : []),
    '',
    `Part of ${parent.repo}#${parent.issue}`,
    order.length > 1 ? `\nMerge order: ${order.join(', ')}` : '',
    '',
    draft ? 'When every phase has landed, the factory marks it ready and tests the whole feature once more before the manager approves it.' : 'The factory tests the whole feature once more before the manager approves it.',
  ]);
}

/** The repos the plan's feature branch was created in: one added to the project since has none (a 404 on GitHub). */
const hasFeature = (parent, r) => !parent.feature.repos || !!parent.feature.repos[r.github]?.created;

/**
 * Opens one pull request per repo whose feature branch is ahead of its default branch (feature into default), or finds
 * the one already open for it (re-entrant: a restart or a retry never opens a second). With `draft` (phases are still
 * open) a new one opens as a draft, and an open draft's body is brought up to date; without it, an open draft is
 * marked ready. Records each repo's commits ahead in feature.repos (the dashboard shows them). Returns the PRs in the
 * project's merge order, as job.prs holds them.
 */
export async function openFeaturePrs({ gh, def, parent, phases, draft = false }) {
  const branch = parent.feature.branch;
  const ahead = [];
  // before anything is recorded: a plan with no feature.repos (filed before they were) has the branch in every repo
  const compared = def.repos.filter((r) => hasFeature(parent, r));
  const counts = await Promise.all(compared.map((r) => gh.compare(r.github, r.defaultBranch, branch)));
  compared.forEach((r, i) => {
    // recorded only where feature.repos is kept: an entry without `created` would read as a repo without the branch
    if (parent.feature.repos) parent.feature.repos[r.github] = { ...parent.feature.repos[r.github], ahead: counts[i] };
    if (counts[i] > 0) ahead.push(r);
  });
  const repos = mergeOrder(def).map((n) => repoBy(def, n)).filter((r) => ahead.includes(r));
  const order = repos.map((r) => r.github);
  const prs = [];
  for (const r of repos) {
    const body = featurePrBody({ parent, phases, repo: r.github, order, draft });
    const open = (await gh.prsForBranch(r.github, branch)).find((p) => p.state === 'OPEN' && !p.isCrossRepository && (!p.baseRefName || p.baseRefName === r.defaultBranch));
    if (open?.isDraft) {
      if (open.body !== body) await gh.prEdit(r.github, open.number, body); // which phases have landed, as of now
      if (!draft) await gh.prReady(r.github, open.number);
    }
    const pr = open ?? (await gh.prCreate(r.github, { base: r.defaultBranch, head: branch, title: oneLine(parent.title, 200), body, draft }));
    prs.push({ repo: r.github, number: pr.number, url: pr.url, isDraft: draft && (!open || !!open.isDraft), state: 'OPEN', base: r.defaultBranch });
  }
  return prs;
}

/**
 * What a preview of `job` checks out, per repo name: 'origin/<branch>'. A plan built together with a phase landed: its
 * feature branch in every repo (the default branch where it has none), so the preview runs every phase landed so far.
 * Any other job: its PR branch where it has a PR, the default branch elsewhere. Throws when there is nothing to run.
 */
export function previewRefs(job, repos) {
  if (builtTogether(job)) {
    if (!job.phases.some((p) => p.merged)) throw new Error(`#${job.issue}: no phase has landed on ${job.feature.branch} yet, so there is nothing to preview`);
    return Object.fromEntries(repos.map((r) => [r.name, `origin/${hasFeature(job, r) ? job.feature.branch : r.defaultBranch}`]));
  }
  if (!job.branch || !job.prs?.length) throw new Error(`#${job.issue} has no pull request to preview yet`);
  const withPr = new Set(job.prs.map((p) => p.repo));
  return Object.fromEntries(repos.map((r) => [r.name, `origin/${withPr.has(r.github) ? job.branch : r.defaultBranch}`]));
}

/** The preview's first log line names what it runs of a plan built together: the phases landed so far. '' otherwise. */
export function previewAbout(job) {
  if (!builtTogether(job)) return '';
  const landed = job.phases.filter((p) => p.merged);
  return `phases landed so far: ${landed.map((p) => `#${p.issue}`).join(', ') || 'none'} (${landed.length} of ${job.phases.length})`;
}

/**
 * Why `job` can't be sent back to a developer with a note; null when it can. It needs pull requests and no session
 * running, and waits in Needs you, QA or Fixing; a plan built together also while In phases (a fix on its feature branch,
 * once a phase has landed there and its draft PRs are open).
 */
export function sendBackRefusal(job) {
  if (job.run) return 'a session is running';
  if (!job.prs?.length) return 'nothing to send back';
  if (['needs-you', 'qa', 'fixing'].includes(job.column)) return null;
  if (job.column === 'phases' && builtTogether(job)) return null;
  return `nothing to send back while it is ${job.column}`;
}

/**
 * A plan built together whose feature work is still the phases': some phase hasn't landed, or its PRs are still
 * drafts (the last landing's PRs not marked ready yet). Its fix goes back to In phases, not to QA.
 */
export const featureInPhases = (job) => builtTogether(job) && (!allLanded(job) || job.prs.some((p) => p.isDraft));

/**
 * What the feature's QA is told the developers reported: the phases' summaries, and one line for their reviews (what
 * a phase left undone named, never claimed as passed).
 */
export function featureReport(phases) {
  const done = phases.filter((p) => p.summary);
  const links = phases.map((p) => `#${p.issue}${p.prs?.length ? ` (${p.prs.map((x) => x.url).join(', ')})` : ''}`).join('; ');
  const gaps = phaseGaps(phases);
  const result = gaps.length
    ? `each phase went through its own adversarial review (/simplify, /code-review, /security-review, tests) and QA, except: ${gaps.join('; ')}. The phases: ${links}`
    : `every phase passed its own adversarial review (/simplify, /code-review, /security-review, tests) and QA before it landed: ${links}`;
  return {
    devSummary: done.map((p) => `Phase ${p.n} (#${p.issue}): ${p.summary}`).join('\n'),
    devReview: [{ check: 'phases', result }],
  };
}

/**
 * Keeps each repo's feature branch current with its default branch, on GitHub: a merge commit (gh.mergeInto), so the
 * history stays whole and later merges stay clean. A branch with nothing of its own yet is moved to the default
 * branch's tip instead (gh.fastForward): a merge commit would be its only commit, and it would count as ahead. Records
 * feature.repos[r].syncedAt; a conflict sets .conflict ({ at }, kept until a merge goes through), a failure .syncError.
 * Returns the repos that conflict. Only the repos the branch was created in.
 */
export async function syncFeatureBranches({ gh, repos, feature, now = Date.now() }) {
  const conflicts = [];
  for (const r of repos) {
    const rec = feature.repos?.[r.github];
    if (!rec?.created) continue;
    delete rec.syncError;
    try {
      if ((await gh.compare(r.github, r.defaultBranch, feature.branch)) === 0) await gh.fastForward(r.github, feature.branch, r.defaultBranch);
      else {
        const merged = await gh.mergeInto(r.github, feature.branch, r.defaultBranch);
        if (merged === 'conflict') {
          rec.conflict ??= { at: now };
          conflicts.push(r);
          continue;
        }
        // the merge commit is one more ahead: a count kept from before (featureGrew, the dashboard) stays true
        if (merged === 'merged' && Number.isFinite(rec.ahead)) rec.ahead += 1;
      }
      rec.syncedAt = now;
      delete rec.conflict;
    } catch (err) {
      rec.syncError = oneLine(err.message, 200);
    }
  }
  return conflicts;
}

/** What the fix session of a parent whose feature branch conflicts with the default branch in `repos` is told. */
export const conflictFix = (feature, repos) => joinLines([
  ...repos.map((r) => `${r.github}: ${feature.branch} conflicts with ${r.defaultBranch}. Merge origin/${r.defaultBranch} into ${feature.branch}, resolve, run the tests of what the merge touched and push.`),
  '',
  `Merge, never rebase: git fetch origin, check out ${feature.branch} at origin/${feature.branch}, git merge origin/<default branch>, resolve, commit the merge, git push origin ${feature.branch}. A phase may land on ${feature.branch} meanwhile: if the push is refused, merge origin/${feature.branch} too and push again.`,
]);

/**
 * After the feature merged into the default branch: deletes its feature branch in each repo where it is 0 commits ahead
 * of the default branch (a repo no phase changed). Only `feature.branch`, only in the repos it was created in; a branch
 * already gone (merged with --delete-branch) or one that can't be compared is left alone. Returns the repos it deleted
 * it in, and the failures.
 */
export async function deleteEmptyFeatureBranches({ gh, repos, feature }) {
  const deleted = [];
  const failed = [];
  for (const r of repos) {
    if (!feature.repos?.[r.github]?.created) continue;
    const ahead = await gh.compare(r.github, r.defaultBranch, feature.branch).catch(() => null);
    if (ahead !== 0) continue;
    try {
      await gh.deleteBranch(r.github, feature.branch);
      deleted.push(r.github);
    } catch (err) {
      failed.push(`${r.github}: ${oneLine(err.message, 160)}`);
    }
  }
  return { deleted, failed };
}
