// The adversarial review's gate before QA (review.md is the loop; this checks the developer reported it). Pure: the
// project wires it into afterDev.

const has = (entry) => {
  const e = typeof entry === 'string' ? { check: entry, result: entry } : (entry ?? {});
  return { check: String(e.check ?? ''), result: String(e.result ?? '').trim() };
};
/** A skip with nothing else said: "skipped", "not run", "n/a". A skip with its reason ("skipped: docs only") counts. */
const bareSkip = (result) => /\bskip|\bnot run\b|^n\/a\b/i.test(result) && !/[a-z]{3}/i.test(result.replace(/\bskip(ped|s)?\b|\bnot run\b|\bn\/a\b/gi, ''));

const CHECKS = [
  { name: '/simplify', is: (c) => /\/simplify\b/i.test(c) },
  { name: '/code-review', is: (c) => /\/code-review\b/i.test(c) },
  { name: '/security-review', is: (c) => /\/security-review\b/i.test(c) },
  { name: 'tests', is: (c) => !/\/(simplify|code-review|security-review)\b/i.test(c) && /test|unit|integration|e2e/i.test(c) },
];

/**
 * The checks a developer's `review` (their JSON report's list of {check, result}) leaves out, by name. An entry with
 * no result doesn't count; /security-review counts when it ran or was skipped with a reason.
 */
export function missingChecks(review) {
  const entries = (Array.isArray(review) ? review : []).map(has).filter((e) => e.result);
  return CHECKS.flatMap(({ name, is }) => {
    const found = entries.filter((e) => is(e.check));
    if (!found.length) return [name === '/security-review' ? '/security-review (run, or skipped with a reason)' : name];
    if (name === '/security-review' && found.every((e) => bareSkip(e.result))) return ['/security-review (skipped without a reason)'];
    return [];
  });
}

/**
 * What happens to a build that ended with PRs, before QA. Only a build's sessions are gated (the build, its
 * continuation, and the send-back itself), not a QA fix round. An incomplete review is sent back once; the second
 * time the job goes on to QA with the missing checks named.
 * `kind` is afterDev's ('build' | 'fix'); `job.fixKind` says what a fix was for.
 */
export function reviewGate(job, kind) {
  if (kind !== 'build' && !['continue', 'review'].includes(job.fixKind)) return { gated: false, missing: [], sendBack: false };
  const missing = missingChecks(job.devReview);
  return { gated: true, missing, sendBack: missing.length > 0 && !job.reviewSentBack };
}

/** The developer's task when the review is sent back. */
export const sendBackWhy = (missing) =>
  [
    `Adversarial review incomplete: your report is missing ${missing.join(', ')}.`,
    '',
    'Run each missing check now, in the order your instructions give, on the code as it is on the branch (a check that edits code is followed by the checks after it). Push what they change. Update the "### Adversarial review" section of every PR body so it matches, and end with the full JSON report, with every check in "review". This round is part of the build, not a QA fix round.',
  ].join('\n');
