// A plan built "together": its phases land on one feature branch per repo after their own QA, and the whole feature
// reaches the default branch as one pull request per repo, tested and merged as one. project.mjs wires these in; what
// talks to GitHub takes `gh` (github.mjs) as an argument, so the tests hand it a fake.
import { refOf } from './family.mjs';
import { mergeOrder, repoBy } from './projects.mjs';
import { joinLines, oneLine, slug } from './util.mjs';

const FEATURE_PREFIX = 'factory/feature-'; // bin/guard.mjs's push rule knows it too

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
  if (job.baseSentBack) return { needsYou: `${list}, not the feature branch ${feature}, even after it was sent back: retarget it on GitHub, then Try again` };
  const cmds = wrong.map((p) => `gh pr edit ${p.number} -R ${p.repo} --base ${feature}`).join('; ');
  return { sendBack: `This issue is a phase of a plan built on the feature branch ${feature}, so every pull request must target it, not the default branch: ${list}. Retarget each one (${cmds}), check that its diff against ${feature} is only this phase, and update its body if it says otherwise.` };
}

/** The body of the feature's PR in one repo: the phases and their PRs, the plan's issue, the merge order. */
export function featurePrBody({ parent, phases, repo, order }) {
  const lines = phases.map((p) => {
    const prs = (p.prs ?? []).filter((x) => x.repo === repo).map((x) => x.url).join(', ');
    return `- #${p.issue}: phase ${p.n}, ${p.title}${prs ? ` (${prs})` : ''}`;
  });
  return joinLines([
    `The whole of ${parent.repo}#${parent.issue}, built in ${phases.length} phases. Each phase passed its own adversarial review and QA, then landed on \`${parent.feature.branch}\`:`,
    '',
    ...lines,
    '',
    `Part of ${parent.repo}#${parent.issue}`,
    order.length > 1 ? `\nMerge order: ${order.join(', ')}` : '',
    '',
    'The factory tests the whole feature once more before the manager approves it.',
  ]);
}

/**
 * Opens one pull request per repo whose feature branch is ahead of its default branch (feature into default), or finds
 * the one already open for it (re-entrant: a restart or a retry never opens a second). Returns the PRs in the
 * project's merge order, as job.prs holds them.
 */
export async function openFeaturePrs({ gh, def, parent, phases }) {
  const branch = parent.feature.branch;
  const ahead = [];
  for (const r of def.repos) if ((await gh.compare(r.github, r.defaultBranch, branch)) > 0) ahead.push(r);
  const repos = mergeOrder(def).map((n) => repoBy(def, n)).filter((r) => ahead.includes(r));
  const order = repos.map((r) => r.github);
  const prs = [];
  for (const r of repos) {
    const open = (await gh.prsForBranch(r.github, branch)).find((p) => p.state === 'OPEN' && (!p.baseRefName || p.baseRefName === r.defaultBranch));
    const pr = open ?? (await gh.prCreate(r.github, {
      base: r.defaultBranch, head: branch, title: oneLine(parent.title, 200),
      body: featurePrBody({ parent, phases, repo: r.github, order }),
    }));
    prs.push({ repo: r.github, number: pr.number, url: pr.url, isDraft: !!pr.isDraft, state: 'OPEN', base: r.defaultBranch });
  }
  return prs;
}

/** What the feature's QA is told the developers reported: the phases' summaries, and one line for their reviews. */
export function featureReport(phases) {
  const done = phases.filter((p) => p.summary);
  const links = phases.map((p) => `#${p.issue}${p.prs?.length ? ` (${p.prs.map((x) => x.url).join(', ')})` : ''}`).join('; ');
  return {
    devSummary: done.map((p) => `Phase ${p.n} (#${p.issue}): ${p.summary}`).join('\n'),
    devReview: [{ check: 'phases', result: `every phase passed its own adversarial review (/simplify, /code-review, /security-review, tests) and QA before it landed: ${links}` }],
  };
}
