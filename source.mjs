// The code a pull request leaves behind, for the Changes view's questions: each PR's repo checked out at its head
// commit, laid out like an agent's work folder (projects.mjs → layout), so the model answering a question can read more
// than the diff. Per project:
//
//   <project>/digest-src/repos/<repo>/        a clone per repo, made like a machine's (machines.mjs), never worked in
//   <project>/digest-src/trees/<key>/         one tree per digest: the root repo at the root when it is one of the PRs,
//   <project>/digest-src/trees/<key>/<repo>/  each other repo in its folder, detached at the PR's head
//
// Only the repos with a PR are checked out. The trees are read, never written; the last few are kept.
//
// The Code view reads every repo as it is on its default branch, from the same clones:
//
//   <project>/code-src/<key>/                 the root repo at the root, each other repo in its folder, detached at
//                                             origin/<defaultBranch>; <key> names the commits, so a push makes a new one
//
// fetched again in the background once the last look is older than `mainMinutes` (or at once, on demand). A tree
// being read is never removed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cloneRepo } from './machines.mjs';
import { layout, prepareOrder, repoBy } from './projects.mjs';
import { must } from './util.mjs';

const TREES_KEPT = 4;
const MAIN_KEPT = 2;

/**
 * Files the model must never read, should a repo hold one: a tree is a clean checkout, so a local secret (gitignored)
 * is never in it, but a committed one would be. A project's runtime.localFiles are kept out by name too.
 */
export const DENY_ALWAYS = ['Read(**/.env*)', 'Read(**/.mcp.json)', 'Read(**/*.pem)', 'Read(**/*.key)', 'Read(**/*.p12)', 'Read(**/service-account*.json)', 'Read(**/test-accounts*.json)', 'Read(**/.claude/settings.local.json)'];

/** The permission rules for a model reading a tree at `root` laid out as `paths`: the fixed patterns and the project's local files. */
export function secretDenies(def, root, paths) {
  const local = (def.runtime?.localFiles ?? []).flatMap((f) => {
    const rel = paths[f?.repo];
    if (rel == null || typeof f.path !== 'string') return [];
    const abs = path.resolve(root, rel, f.path);
    return abs.startsWith(root + path.sep) ? [abs] : [];
  });
  // `//` starts an absolute path in a permission rule
  return [...DENY_ALWAYS, ...local.map((f) => `Read(/${f})`)];
}

/** Counts a hold on `key` in `map`; the returned release() takes it back once, however often it is called. */
function hold(map, key) {
  map.set(key, (map.get(key) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = map.get(key) - 1;
    if (n > 0) map.set(key, n);
    else map.delete(key);
  };
}

/**
 * deps: { dir: the project's folder, def: () => its project.json, mainMinutes: how long a look at the default branches
 * lasts (10) }. `checkout(d)` → { root, repos: [repo name], paths: { name: folder in root, '' for the root repo }, read,
 * exists, dirOf, deny, release() } for a digest (read and exists: checkoutFiles; dirOf: a GitHub repo's folder in the tree);
 * a tree is not pruned until every checkout of it is released. `main({ fresh })` → the same for every repo at
 * origin/<defaultBranch>, plus `shas` { name: commit } and `error` when the last fetch failed (the older tree is kept);
 * a look older than mainMinutes is refreshed in the background, `fresh` waits for it. Every tree also carries `deny`:
 * secretDenies for a model reading it.
 */
export function createSource({ dir, def, mainMinutes = 10 }) {
  const base = path.join(dir, 'digest-src');
  const cloneDir = (repo) => path.join(base, 'repos', repo.name);
  const treesDir = path.join(base, 'trees');
  const git = (cwd, args) => must('git', ['-C', cwd, ...args], { timeoutMs: 900_000 });
  const making = new Map(); // digest key → the checkout on its way, so two questions don't make the same tree
  const cloning = new Map(); // repo name → the clone on its way
  const inUse = new Map(); // digest key → checkouts not yet released

  function ensureClone(repo) {
    if (!cloning.has(repo.name)) {
      const p = (async () => {
        if (fs.existsSync(path.join(cloneDir(repo), '.git'))) return;
        await cloneRepo(repo, cloneDir(repo));
      })();
      cloning.set(repo.name, p);
      p.catch(() => cloning.delete(repo.name)); // a failed clone is tried again next time
    }
    return cloning.get(repo.name);
  }

  /** Removes all but the `kept` newest trees in `folder` that `skip` doesn't keep; their worktrees are pruned from the clones. */
  async function pruneTrees(folder, kept, skip) {
    let names = [];
    try {
      names = fs.readdirSync(folder);
    } catch {
      return;
    }
    const old = names
      .filter((n) => !skip(n))
      .map((n) => ({ n, t: fs.statSync(path.join(folder, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
      .slice(kept - 1);
    if (!old.length) return;
    for (const { n } of old) fs.rmSync(path.join(folder, n), { recursive: true, force: true });
    for (const repo of def().repos) if (fs.existsSync(path.join(cloneDir(repo), '.git'))) await git(cloneDir(repo), ['worktree', 'prune']).catch(() => undefined);
  }

  /** Clones `repo` if needed and fetches `refspec` into it. */
  async function fetchRef(repo, refspec) {
    await ensureClone(repo);
    await git(cloneDir(repo), ['fetch', '--quiet', 'origin', refspec]);
  }

  /**
   * Makes the tree at `root`: each of `wanted` ({ repo, sha }, in prepareOrder: the root repo first, the others'
   * worktrees go inside its tree) detached at its commit in its folder, then the ready file holding `ready`.
   */
  async function addTrees(root, wanted, ready) {
    const rel = layout(def()).rel;
    fs.rmSync(root, { recursive: true, force: true });
    for (const { repo, sha } of wanted) {
      const at = path.join(root, rel[repo.name]);
      if (rel[repo.name]) fs.mkdirSync(path.dirname(at), { recursive: true });
      await git(cloneDir(repo), ['worktree', 'prune']); // a tree removed by hand, or a failed try, is still registered
      // a symlink in the code is checked out as a plain file holding its target: nothing outside the tree is reachable
      await git(cloneDir(repo), ['-c', 'core.symlinks=false', 'worktree', 'add', '--detach', '--quiet', at, sha]);
    }
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, '.factory-ready'), JSON.stringify({ paths: Object.fromEntries(wanted.map((x) => [x.repo.name, rel[x.repo.name]])), ...ready }));
  }

  async function make(d, root) {
    const wanted = prepareOrder(def()).map((repo) => ({ repo, pr: d.prs.find((p) => p.repo === repo.github) })).filter((x) => x.pr?.headSha);
    if (!wanted.length) throw new Error('no pull request to check out');
    // clones and fetches don't depend on each other; only the worktrees go in order
    await Promise.all(wanted.map(({ repo, pr }) => fetchRef(repo, `+refs/pull/${pr.number}/head:refs/factory/pr-${pr.number}`)));
    await addTrees(root, wanted.map(({ repo, pr }) => ({ repo, sha: pr.headSha })), {});
  }

  async function checkout(d) {
    const release = hold(inUse, d.key);
    try {
      return withFiles(await open(d), release);
    } catch (err) {
      release();
      throw err;
    }
  }

  const withFiles = (tree, release) => ({
    ...tree, ...checkoutFiles(tree.root), deny: secretDenies(def(), tree.root, tree.paths),
    dirOf: (github) => tree.paths[repoBy(def(), github)?.name], release,
  });

  async function open(d) {
    const root = path.join(treesDir, d.key);
    const ready = path.join(root, '.factory-ready');
    if (!fs.existsSync(ready)) {
      if (!making.has(d.key)) {
        const p = make(d, root).finally(() => making.delete(d.key));
        making.set(d.key, p);
      }
      await making.get(d.key);
      await pruneTrees(treesDir, TREES_KEPT, (n) => n === d.key || making.has(n) || inUse.has(n)).catch(() => undefined);
    }
    const now = new Date();
    fs.utimesSync(root, now, now); // the tree in use is the newest: pruning keeps it
    const { paths } = JSON.parse(fs.readFileSync(ready, 'utf8')); // the layout the tree was made with
    return { root, repos: Object.keys(paths), paths };
  }

  // ---------- every repo at its default branch, for the Code view ----------
  const mainBase = path.join(dir, 'code-src');
  const mainUse = new Map(); // tree key → checkouts not yet released
  let head = null; // { key, root, paths, shas, checkedAt, error } of the tree the Code view reads now
  let looking = null; // the fetch on its way

  /** Fetches every repo's default branch and makes the tree of those commits, unless it is there already. */
  async function look() {
    const d = def();
    const shas = {};
    await Promise.all(d.repos.map(async (repo) => {
      const ref = `refs/remotes/origin/${repo.defaultBranch}`;
      await fetchRef(repo, `+refs/heads/${repo.defaultBranch}:${ref}`);
      shas[repo.name] = (await git(cloneDir(repo), ['rev-parse', '--verify', `${ref}^{commit}`])).trim();
    }));
    const rel = layout(d).rel;
    const key = crypto.createHash('sha256').update(JSON.stringify([rel, d.repos.map((r) => shas[r.name])])).digest('hex').slice(0, 16);
    const root = path.join(mainBase, key);
    if (!fs.existsSync(path.join(root, '.factory-ready'))) await addTrees(root, prepareOrder(d).map((repo) => ({ repo, sha: shas[repo.name] })), { shas });
    if (head?.key !== key) {
      const now = new Date();
      fs.utimesSync(root, now, now); // the tree read now is the newest: pruning keeps it
    }
    head = { key, root, paths: rel, shas, checkedAt: Date.now() };
    await pruneTrees(mainBase, MAIN_KEPT, (n) => n === head?.key || mainUse.has(n)).catch(() => undefined);
  }

  /** Looks again; a failure keeps the tree there is, saying why it may be old. */
  const lookAgain = () => (looking ??= look().catch((err) => {
    if (!head) throw err;
    head = { ...head, checkedAt: Date.now(), error: String(err.message ?? err).slice(0, 200) };
  }).finally(() => (looking = null)));

  async function main({ fresh = false } = {}) {
    if (fresh || !head) await lookAgain();
    // an old look is refreshed behind the reader's back: this request reads the tree there is, the next one the new
    else if (Date.now() - head.checkedAt > mainMinutes * 60_000) lookAgain().catch(() => undefined);
    const { key, root, paths, shas, error } = head;
    if (!fs.existsSync(path.join(root, '.factory-ready'))) {
      head = null; // removed by hand: made again next time
      throw new Error('the code checkout is gone; try again');
    }
    return withFiles({ root, repos: Object.keys(paths), paths, shas, key, ...(error && { error }) }, hold(mainUse, key));
  }

  return { checkout, main };
}

/** Reading a checked-out tree: only regular files under `root` (no symlinks), at most 1 MB each; null when not there. */
export function checkoutFiles(root) {
  const inside = (rel) => {
    const abs = path.resolve(root, String(rel));
    return abs.startsWith(root + path.sep) ? abs : null;
  };
  return {
    read: (rel) => {
      const abs = inside(rel);
      try {
        const st = abs && fs.lstatSync(abs);
        return st?.isFile() && st.size <= 1_000_000 ? fs.readFileSync(abs, 'utf8') : null;
      } catch {
        return null;
      }
    },
    exists: (rel) => {
      const abs = inside(rel);
      return !!abs && fs.existsSync(abs);
    },
  };
}
