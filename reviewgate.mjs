// The adversarial review's gate before QA (review.md is the loop; this checks the developer reported it). Pure: the
// project wires it into afterDev; prompts.mjs → reviewSendBack says what the developer is told.
import { str } from './util.mjs';

/** A result that says the check didn't run: "skipped…", "was skipped", "did not run", "n/a", "not applicable". */
const skipped = (result) => /^\W*(?:(?:it|this|check|was|is|been|did)\s+)*(?:skip|not run|not applicable|n\/a\b)/i.test(result);
const SKIP_WORDS = /\bskip(?:ped|ping|s)?\b|\bnot (?:run|applicable)\b|\bn\/a\b|\b(?:it|this|check|was|is|been|did)\b/gi;
/** A skip with nothing else said ("skipped", "Skipping.", "did not run"). A skip with its reason ("skipped: docs only") counts. */
const bareSkip = (result) => skipped(result) && !/[a-z]{3}/i.test(result.replace(SKIP_WORDS, ''));
const REVIEWERS = /\/(simplify|code-review|security-review)\b/i;

const CHECKS = [
  { name: '/simplify', is: (c) => /\/simplify\b/i.test(c) },
  { name: '/code-review', is: (c) => /\/code-review\b/i.test(c) },
  { name: '/security-review (run, or skipped with a reason)', is: (c) => /\/security-review\b/i.test(c), unreasoned: '/security-review (skipped without a reason)' },
  { name: 'tests', is: (c) => !REVIEWERS.test(c) && /test|unit|integration|e2e/i.test(c) },
];

/**
 * The checks a developer's `review` (their JSON report's list of {check, result}) leaves out, by name. An entry with
 * no result doesn't count; /security-review counts when it ran or was skipped with a reason, the others (review.md:
 * always) only when they ran. `gated`: the factory runs the suites of every changed repo, so for a change no test covers
 * the developer has none to run: the tests count when skipped with a reason too.
 */
export function missingChecks(review, { gated = false } = {}) {
  const entries = (Array.isArray(review) ? review : []).map((e) => ({ check: str(e?.check), result: str(e?.result) })).filter((e) => e.result);
  return CHECKS.flatMap(({ name, is, unreasoned = gated && name === 'tests' ? 'tests (skipped without a reason)' : null }) => {
    const found = entries.filter((e) => is(e.check));
    if (!found.length) return [name];
    if (unreasoned) return found.every((e) => bareSkip(e.result)) ? [unreasoned] : [];
    return found.every((e) => skipped(e.result)) ? [name] : [];
  });
}

/** A send-back's review on top of the build's: its entries replace those of the same check, the rest are kept. */
export function mergeReview(before, after) {
  // the same check by kind: "/code-review medium --fix" replaces "/code-review high --fix"
  const kindOf = (e) => CHECKS.find((c) => c.is(str(e?.check)))?.name ?? str(e?.check);
  const checks = new Set(after.map(kindOf));
  return [...(Array.isArray(before) ? before : []).filter((e) => !checks.has(kindOf(e))), ...after];
}

/**
 * The gate for a session that ended with PRs, before QA; null when it isn't gated. Only a build's sessions are (the
 * build, its continuation, the send-back itself), not a QA fix round. An incomplete review is sent back once: when the
 * send-back's own report is still incomplete, the job goes on to QA with `missing` named.
 * `kind` is afterDev's ('build' | 'fix'); `job.fixKind` says what a fix was for.
 */
export function reviewGate(job, kind, { gated = false } = {}) {
  if (kind !== 'build' && !['continue', 'review'].includes(job.fixKind)) return null;
  const missing = missingChecks(job.devReview, { gated });
  return { missing, sendBack: missing.length > 0 && job.fixKind !== 'review' };
}
