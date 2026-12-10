// A parent PR's children: the PRs of the same change in the project's other repos, for the Changes view's story. The
// parent repo is the project's issues repo, else its root (projects.mjs → parentRepo). A hand-written parent PR names
// its children loosely or not at all, so they are found by the branch name they share
// (`docs/platform-fee` ~ `feat/platform-fee`) and by links in either description; you correct a wrong match by hand.

const MIN_SLUG = 8; // a shorter branch name (`fix/ui`) would match unrelated work
const CACHE_MS = 60_000;

/** `owner/repo#N`: how a pull request is named in a digest, its links and its story. */
export const refOf = (p) => `${p.repo}#${p.number}`;
export const same = (a, b) => a.repo === b.repo && a.number === b.number;

/** The branch name without its first `type/` part: `feat/platform-fee-2-65` → `platform-fee-2-65`. */
export const branchSlug = (branch) => String(branch ?? '').replace(/^[^/]+\//, '').toLowerCase();

const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A test for a text naming `repo#n` (`acme/shop-api#102`, `shop-api#102`) or linking to that PR. */
export function namer(repo, n) {
  const name = repo.split('/').pop();
  const rx = new RegExp(`(?:^|[^\\w/.-])(?:${escapeRx(repo)}|${escapeRx(name)})#${n}(?!\\d)|github\\.com/${escapeRx(repo)}/(?:pull|issues)/${n}(?!\\d)`, 'i');
  return (text) => rx.test(String(text ?? ''));
}

/**
 * A PR named by you: `shop-api#123`, `acme/shop-api#123` or its GitHub URL, in one of `repos` (the child
 * repos). Returns { repo, number } or throws.
 */
export function parseRef(s, repos) {
  const t = String(s ?? '').trim();
  const m = t.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d{1,7})(?:\/[\w/-]*)?(?:[?#].*)?$/) || t.match(/^([\w.-]+(?:\/[\w.-]+)?)#(\d{1,7})$/);
  if (!m) throw new Error(`name a pull request like ${repos[0]?.name ?? 'repo'}#123, or paste its link`);
  const r = repos.find((x) => x.github.toLowerCase() === m[1].toLowerCase() || x.name.toLowerCase() === m[1].toLowerCase());
  if (!r) throw new Error(`${m[1]} is not one of the factory's repositories`);
  const number = Number(m[2]);
  if (number < 1) throw new Error('that is not a pull request number');
  return { repo: r.github, number };
}

/** `links` ({ add, remove }) after you add or remove `ref`: in one list at most. */
export function editLinks(links = {}, ref, add) {
  const keep = (l) => (l ?? []).filter((x) => !same(x, ref));
  const out = { add: keep(links.add), remove: keep(links.remove) };
  (add ? out.add : out.remove).push(ref);
  return out;
}

/**
 * The children of `parent` ({ repo, number, headRef, body }) among `candidates` ({ repo, number, title, headRefName,
 * body, url, state }, the child repos' recent PRs), each with why it was picked; `links` ({ add, remove }) is what you
 * changed by hand. Pure: the test reads it without GitHub.
 */
export function pickChildren(parent, candidates, links = {}) {
  const slug = branchSlug(parent.headRef);
  const namesParent = namer(parent.repo, parent.number);
  const out = [];
  for (const c of candidates) {
    if (c.repo === parent.repo) continue;
    const why = slug.length >= MIN_SLUG && branchSlug(c.headRefName) === slug ? 'branch' : namer(c.repo, c.number)(parent.body) ? 'parent names it' : namesParent(c.body) ? 'names the parent' : null;
    if (why) out.push({ repo: c.repo, number: c.number, title: c.title, state: c.state, url: c.url, why });
  }
  for (const a of links.add ?? []) {
    if (a.repo === parent.repo || out.some((x) => same(x, a))) continue;
    const c = candidates.find((x) => same(x, a)); // its title, state and link, when it is among the recent PRs
    out.push({ repo: a.repo, number: a.number, ...(c && { title: c.title, state: c.state, url: c.url }), why: 'added by you' });
  }
  return out.filter((x) => !(links.remove ?? []).some((r) => same(r, x)));
}

/**
 * deps: { gh, childRepos() } (the project's repos without the parent repo, read on every call: the project may change).
 * `candidates()`: the child repos' recent PRs (60 s, one gh call per repo at a time; the last list when GitHub fails);
 * `parseRef(s)` for those repos.
 */
export function createFamily({ gh, childRepos }) {
  const recent = new Map(); // repo → { at, p }: the list, or the call on its way
  function recentPrs(repo) {
    const c = recent.get(repo);
    if (c && Date.now() - c.at < CACHE_MS) return c.p;
    // GitHub hiccupped: the last list is better than a story that loses its children
    const p = gh.recentPrs(repo).then(
      (prs) => prs.map((x) => ({ ...x, repo })),
      (err) => {
        // the last list for another minute: not a call to a failing GitHub on every view
        if (recent.get(repo)?.p === p) {
          if (c) recent.set(repo, { at: Date.now(), p: c.p });
          else recent.delete(repo);
        }
        if (c) return c.p;
        throw err;
      },
    );
    recent.set(repo, { at: Date.now(), p });
    return p;
  }
  return {
    candidates: async () => (await Promise.all(childRepos().map((r) => recentPrs(r.github)))).flat(),
    parseRef: (s) => parseRef(s, childRepos()),
  };
}
