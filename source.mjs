// The code a pull request leaves behind, for the Changes view's questions: each PR's repo checked out at its head
// commit, laid out like an agent's work folder (projects.mjs → layout), so the model answering a question can read more
// than the diff. Per project:
//
//   <project>/digest-src/repos/<repo>/        a clone per repo, made like a machine's (machines.mjs), never worked in
//   <project>/digest-src/trees/<key>/         one tree per digest: the root repo at the root when it is one of the PRs,
//   <project>/digest-src/trees/<key>/<repo>/  each other repo in its folder, detached at the PR's head
//
// Only the repos with a PR are checked out. The trees are read, never written; the last few are kept.
import fs from 'node:fs';
import path from 'node:path';
import { remoteUrl } from './machines.mjs';
import { hasCheckout, layout, localPath, prepareOrder } from './projects.mjs';
import { must } from './util.mjs';

const TREES_KEPT = 4;

/**
 * deps: { dir: the project's folder, def: () => its project.json }. `checkout(d)` → { root, repos: [repo name],
 * paths: { name: folder in root, '' for the root repo }, release() } for a digest; a tree is not pruned until every checkout of it is released.
 */
export function createSource({ dir, def }) {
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
        const ref = hasCheckout(repo) ? ['--reference-if-able', localPath(repo), '--dissociate'] : [];
        fs.mkdirSync(path.dirname(cloneDir(repo)), { recursive: true });
        await must('git', ['clone', '--no-checkout', '--quiet', ...ref, await remoteUrl(repo), cloneDir(repo)], { timeoutMs: 900_000 });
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
    for (const { repo, pr } of wanted) {
      await ensureClone(repo);
      await git(cloneDir(repo), ['fetch', '--quiet', 'origin', `+refs/pull/${pr.number}/head:refs/factory/pr-${pr.number}`]);
      const at = path.join(root, rel[repo.name]);
      if (rel[repo.name]) fs.mkdirSync(path.dirname(at), { recursive: true });
      await git(cloneDir(repo), ['worktree', 'prune']); // a tree removed by hand, or a failed try, is still registered
      // a symlink in the PR is checked out as a plain file holding its target: nothing outside the tree is reachable
      await git(cloneDir(repo), ['-c', 'core.symlinks=false', 'worktree', 'add', '--detach', '--quiet', at, pr.headSha]);
    }
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, '.factory-ready'), JSON.stringify({ repos: wanted.map((x) => x.repo.name), paths: Object.fromEntries(wanted.map((x) => [x.repo.name, rel[x.repo.name]])) }));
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
      return { ...(await open(d)), release };
    } catch (err) {
      release();
      throw err;
    }
  }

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
    return { root, ...JSON.parse(fs.readFileSync(ready, 'utf8')) };
  }

  return { checkout };
}
