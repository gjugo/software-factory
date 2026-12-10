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
// fetched again when the last look is older than `mainMinutes` (or on demand). The tree being read is never removed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cloneRepo } from './machines.mjs';
import { layout, prepareOrder } from './projects.mjs';
import { must } from './util.mjs';

const TREES_KEPT = 4;
const MAIN_KEPT = 2;

/**
 * deps: { dir: the project's folder, def: () => its project.json, mainMinutes: how long a look at the default branches
 * lasts (10) }. `checkout(d)` → { root, repos: [repo name], paths: { name: folder in root, '' for the root repo }, read,
 * exists, dirOf, release() } for a digest (read and exists: checkoutFiles; dirOf: a GitHub repo's folder in the tree);
 * a tree is not pruned until every checkout of it is released. `main({ fresh })` → the same for every repo at
 * origin/<defaultBranch>, plus `shas` { name: commit } and `error` when the last fetch failed (the older tree is kept).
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

  /** Removes all but the newest trees; their worktrees are pruned from the clones. */
  async function prune(keep) {
    let names = [];
    try {
      names = fs.readdirSync(treesDir);
    } catch {
      return;
    }
    const old = names
      .filter((n) => n !== keep && !making.has(n) && !inUse.has(n))
      .map((n) => ({ n, t: fs.statSync(path.join(treesDir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
      .slice(TREES_KEPT - 1);
    if (!old.length) return;
    for (const { n } of old) fs.rmSync(path.join(treesDir, n), { recursive: true, force: true });
    for (const repo of def().repos) if (fs.existsSync(path.join(cloneDir(repo), '.git'))) await git(cloneDir(repo), ['worktree', 'prune']).catch(() => undefined);
  }

  async function make(d, root) {
    // the root repo first: the others' worktrees go inside its tree
    const rel = layout(def()).rel;
    const wanted = prepareOrder(def()).map((repo) => ({ repo, pr: d.prs.find((p) => p.repo === repo.github) })).filter((x) => x.pr?.headSha);
    if (!wanted.length) throw new Error('no pull request to check out');
    fs.rmSync(root, { recursive: true, force: true });
    // clones and fetches don't depend on each other; only the worktrees go in order
    await Promise.all(wanted.map(async ({ repo, pr }) => {
      await ensureClone(repo);
      await git(cloneDir(repo), ['fetch', '--quiet', 'origin', `+refs/pull/${pr.number}/head:refs/factory/pr-${pr.number}`]);
    }));
    for (const { repo, pr } of wanted) {
      const at = path.join(root, rel[repo.name]);
      if (rel[repo.name]) fs.mkdirSync(path.dirname(at), { recursive: true });
      await git(cloneDir(repo), ['worktree', 'prune']); // a tree removed by hand, or a failed try, is still registered
      // a symlink in the PR is checked out as a plain file holding its target: nothing outside the tree is reachable
      await git(cloneDir(repo), ['-c', 'core.symlinks=false', 'worktree', 'add', '--detach', '--quiet', at, pr.headSha]);
    }
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, '.factory-ready'), JSON.stringify({ paths: Object.fromEntries(wanted.map((x) => [x.repo.name, rel[x.repo.name]])) }));
  }

  async function checkout(d) {
    inUse.set(d.key, (inUse.get(d.key) ?? 0) + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const n = inUse.get(d.key) - 1;
      if (n > 0) inUse.set(d.key, n);
      else inUse.delete(d.key);
    };
    try {
      return withFiles(await open(d), release);
    } catch (err) {
      release();
      throw err;
    }
  }

  const withFiles = (tree, release) => ({ ...tree, ...checkoutFiles(tree.root), dirOf: (github) => tree.paths[def().repos.find((r) => r.github === github)?.name], release });

  async function open(d) {
    const root = path.join(treesDir, d.key);
    const ready = path.join(root, '.factory-ready');
    if (!fs.existsSync(ready)) {
      if (!making.has(d.key)) {
        const p = make(d, root).finally(() => making.delete(d.key));
        making.set(d.key, p);
      }
      await making.get(d.key);
      await prune(d.key).catch(() => undefined);
    }
    const now = new Date();
    fs.utimesSync(root, now, now); // the tree in use is the newest: pruning keeps it
    const { paths } = JSON.parse(fs.readFileSync(ready, 'utf8')); // the layout the tree was made with
    return { root, repos: Object.keys(paths), paths };
  }

  // ---------- every repo at its default branch, for the Code view ----------
  const mainBase = path.join(dir, 'code-src');
  const mainUse = new Map(); // tree key → checkouts not yet released
  let head = null; // { key, checkedAt, error } of the tree the Code view reads now
  let looking = null; // the fetch on its way

  /** Fetches every repo's default branch and makes the tree of those commits, unless it is there already. */
  async function look() {
    const d = def();
    await Promise.all(d.repos.map(async (repo) => {
      await ensureClone(repo);
      await git(cloneDir(repo), ['fetch', '--quiet', 'origin', `+refs/heads/${repo.defaultBranch}:refs/remotes/origin/${repo.defaultBranch}`]);
    }));
    const shas = {};
    for (const repo of d.repos) shas[repo.name] = (await git(cloneDir(repo), ['rev-parse', '--verify', `refs/remotes/origin/${repo.defaultBranch}^{commit}`])).trim();
    const rel = layout(d).rel;
    const key = crypto.createHash('sha256').update(JSON.stringify([rel, shas])).digest('hex').slice(0, 16);
    const root = path.join(mainBase, key);
    if (!fs.existsSync(path.join(root, '.factory-ready'))) {
      fs.rmSync(root, { recursive: true, force: true });
      for (const repo of prepareOrder(d)) {
        const at = path.join(root, rel[repo.name]);
        if (rel[repo.name]) fs.mkdirSync(path.dirname(at), { recursive: true });
        await git(cloneDir(repo), ['worktree', 'prune']);
        await git(cloneDir(repo), ['-c', 'core.symlinks=false', 'worktree', 'add', '--detach', '--quiet', at, shas[repo.name]]);
      }
      fs.writeFileSync(path.join(root, '.factory-ready'), JSON.stringify({ paths: rel, shas }));
    }
    head = { key, checkedAt: Date.now() };
    await pruneMain().catch(() => undefined);
  }

  /** Removes the trees of older commits that nobody is reading. */
  async function pruneMain() {
    const old = fs.readdirSync(mainBase)
      .filter((n) => n !== head?.key && !mainUse.has(n))
      .map((n) => ({ n, t: fs.statSync(path.join(mainBase, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
      .slice(MAIN_KEPT - 1);
    if (!old.length) return;
    for (const { n } of old) fs.rmSync(path.join(mainBase, n), { recursive: true, force: true });
    for (const repo of def().repos) if (fs.existsSync(path.join(cloneDir(repo), '.git'))) await git(cloneDir(repo), ['worktree', 'prune']).catch(() => undefined);
  }

  async function main({ fresh = false } = {}) {
    if (fresh || !head || Date.now() - head.checkedAt > mainMinutes * 60_000) {
      looking ??= look().catch((err) => {
        // offline, or a repo gone: keep reading the tree we have, and say why it may be old
        if (!head) throw err;
        head = { ...head, checkedAt: Date.now(), error: String(err.message ?? err).slice(0, 200) };
      }).finally(() => (looking = null));
      await looking;
    }
    const { key } = head;
    const root = path.join(mainBase, key);
    mainUse.set(key, (mainUse.get(key) ?? 0) + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const n = mainUse.get(key) - 1;
      if (n > 0) mainUse.set(key, n);
      else mainUse.delete(key);
    };
    try {
      const { paths, shas } = JSON.parse(fs.readFileSync(path.join(root, '.factory-ready'), 'utf8'));
      const now = new Date();
      fs.utimesSync(root, now, now);
      return withFiles({ root, repos: Object.keys(paths), paths, shas, key, ...(head.error && { error: head.error }) }, release);
    } catch (err) {
      release();
      head = null; // removed by hand: made again next time
      throw err;
    }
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
