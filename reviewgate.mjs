// The adversarial review's gate before QA (review.md is the loop; this checks the developer reported it). Pure: the
// project wires it into afterDev; prompts.mjs → reviewSendBack says what the developer is told.
import { str } from './util.mjs';

/** A skip with nothing else said: "skipped", "not run", "n/a". A skip with its reason ("skipped: docs only") counts. */
const bareSkip = (result) => /\bskip|\bnot run\b|^n\/a\b/i.test(result) && !/[a-z]{3}/i.test(result.replace(/\bskip(ped|s)?\b|\bnot run\b|\bn\/a\b/gi, ''));
const REVIEWERS = /\/(simplify|code-review|security-review)\b/i;

const CHECKS = [
  { name: '/simplify', is: (c) => /\/simplify\b/i.test(c) },
  { name: '/code-review', is: (c) => /\/code-review\b/i.test(c) },
  { name: '/security-review (run, or skipped with a reason)', is: (c) => /\/security-review\b/i.test(c), unreasoned: '/security-review (skipped without a reason)' },
  { name: 'tests', is: (c) => !REVIEWERS.test(c) && /test|unit|integration|e2e/i.test(c) },
];

/**
 * The checks a developer's `review` (their JSON report's list of {check, result}) leaves out, by name. An entry with
 * no result doesn't count; /security-review counts when it ran or was skipped with a reason.
 */
export function missingChecks(review) {
  const entries = (Array.isArray(review) ? review : []).map((e) => ({ check: str(e?.check), result: str(e?.result) })).filter((e) => e.result);
  return CHECKS.flatMap(({ name, is, unreasoned }) => {
    const found = entries.filter((e) => is(e.check));
    if (!found.length) return [name];
    return unreasoned && found.every((e) => bareSkip(e.result)) ? [unreasoned] : [];
  });
}

/**
 * The gate for a session that ended with PRs, before QA; null when it isn't gated. Only a build's sessions are (the
 * build, its continuation, the send-back itself), not a QA fix round. An incomplete review is sent back once: when the
 * send-back's own report is still incomplete, the job goes on to QA with `missing` named.
 * `kind` is afterDev's ('build' | 'fix'); `job.fixKind` says what a fix was for.
 */
export function reviewGate(job, kind) {
  if (kind !== 'build' && !['continue', 'review'].includes(job.fixKind)) return null;
  const missing = missingChecks(job.devReview);
  return { missing, sendBack: missing.length > 0 && job.fixKind !== 'review' };
}
