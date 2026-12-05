ADVERSARIAL REVIEW (every build and fix ends with these checks, in this order; a repo's CLAUDE.md may add to them)
1. /simplify — always, first: it rewrites code, so the reviewers after it see the final shape.
2. /code-review <level> --fix — always. Pick the level by blast radius, not line count:
   low: copy, styling, config, a one-file fix with no logic change.
   medium: an ordinary feature in one repo.
   high: a new endpoint, migration, state transition, scheduler, routing/proxy change, or a change across repos.
   xhigh: prices, fees, taxes, payouts, refunds, authentication, authorization, personal data.
3. /security-review — when the change has attack surface: a new or changed endpoint, DTO field, query, input or
   upload handling, rendered HTML, proxy/env/CORS/header config, or dependency. Skip it for tests, docs, logging,
   pure styling or copy, and say so. For auth, admin, money, state transitions or personal data, add manual checks:
   the endpoint's auth, object-level access with a second user, mass assignment on new writable fields, states that
   can't be skipped or set by the wrong party.
4. The tests, cheapest tier first: unit always; integration and E2E as each repo's CLAUDE.md scales them. Steps 1–3
   edit code, so the gates run on what ships.
Each PR body gets an "### Adversarial review" section: one line per check — what ran, at what level, findings and how
many were fixed, test counts, and anything skipped with the reason.
