// Agents' machines, as in the original factory: every agent has a folder of its own, ~/.collie-factory/machines/<name>/,
// with its own clones of the four repos and one worktree of each, laid out like your collie root:
//
//   repos/<repo>/                 the agent's clone (no checkout of its own), fetched before every task
//   work/collie/                  worktree of eon-ideas/collie          ← every session runs here
//   work/collie/collie-api/       worktree of collie-api                  (nested, like your real checkout;
//   work/collie/collie-ui/        worktree of collie-ui                    collie's .gitignore ignores them)
//   work/collie/collie-admin/     worktree of collie-admin
//   tmp/   leftovers/
//
// Worktrees are re-pointed per task (node_modules, target/ and the local config files stay), and each machine runs its
// own stack on its own ports with its own databases, so nothing it does touches your checkout or another agent.
import fs from 'node:fs';
import path from 'node:path';
import { must, run } from './util.mjs';

export function createMachines({ config, home, collieRoot, factoryDir }) {
  const repos = config.repos; // collie first: the children's worktrees live inside its worktree
  const machineDir = (name) => path.join(home, 'machines', name);
  const workDir = (name) => path.join(machineDir(name), 'work', 'collie');
  const repoWork = (name, repo) => path.join(workDir(name), repo.path);
  const clone = (name, repo) => path.join(machineDir(name), 'repos', repo.name);
  const git = (cwd, args, timeoutMs = 300_000) => must('git', ['-C', cwd, ...args], { timeoutMs });

  /** Machine n (1-based) gets API 8080+100n, UI 3000+100n, admin 3001+100n. The CEO's machine gets none. */
  const ports = (index) => ({ api: 8080 + 100 * index, ui: 3000 + 100 * index, admin: 3001 + 100 * index });

  function env(name, index) {
    const tmp = path.join(machineDir(name), 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    const p = ports(index);
    return {
      FACTORY_MACHINE: name,
      FACTORY_HOME: home,
      FACTORY_BIN: path.join(factoryDir, 'bin'),
      FACTORY_WORKDIR: workDir(name),
      FACTORY_TMP: tmp,
      TMPDIR: tmp,
      COLLIE_API_PORT: String(p.api),
      COLLIE_UI_PORT: String(p.ui),
      COLLIE_ADMIN_PORT: String(p.admin),
      COLLIE_DEV_DB: `collie_${name}`,
      FACTORY_TEST_DB: `eservices-test-${name}`,
      // @QuarkusTest would otherwise take 8081 on every machine at once
      QUARKUS_HTTP_TEST_PORT: '0',
      QUARKUS_HTTP_TEST_SSL_PORT: '0',
      // long test runs (integration tests, E2E waiting for its lock) need more than Claude Code's 2-minute Bash default
      BASH_DEFAULT_TIMEOUT_MS: '600000',
      BASH_MAX_TIMEOUT_MS: '3600000',
    };
  }

  /**
   * Puts every worktree where the task needs it. `plan[repoName]` is { branch, from } (check out `branch` from `from`),
   * { branch, from, keep: true, owner } (the local `branch` as it is, unless `from` has commits it lacks: unpushed work
   * stays; on another machine than `owner`'s, `owner`'s local branch is fetched first) or { detach: 'origin/main' }.
   * Repos missing from the plan are detached at origin/main.
   */
  async function prepare(name, plan, note = () => undefined) {
    fs.mkdirSync(path.join(machineDir(name), 'repos'), { recursive: true });
    for (const repo of repos) {
      const dir = repoWork(name, repo);
      if (!fs.existsSync(clone(name, repo))) {
        note(`cloning ${repo.github} for ${name}…`);
        const local = path.join(collieRoot, repo.path);
        const url = (await must('git', ['-C', local, 'remote', 'get-url', 'origin'])).trim();
        await must('git', ['clone', '--no-checkout', '--reference-if-able', local, '--dissociate', url, clone(name, repo)], { timeoutMs: 900_000 });
      }
      await git(clone(name, repo), ['fetch', '--prune', '--quiet', 'origin']);
      if (!fs.existsSync(path.join(dir, '.git'))) {
        await git(clone(name, repo), ['worktree', 'prune']);
        await git(clone(name, repo), ['worktree', 'add', '--detach', '--quiet', dir, 'origin/main']);
      }
      await saveLeftovers(name, repo, dir);
      await git(dir, ['reset', '--hard', '--quiet']);
      await git(dir, ['clean', '-fdq']); // untracked only: ignored files (node_modules, target, .env.local) stay
      const want = plan[repo.name] ?? { detach: 'origin/main' };
      if (want.detach) await git(dir, ['checkout', '--quiet', '--detach', want.detach]);
      else {
        const local = `refs/heads/${want.branch}`;
        let from = (await refExists(dir, want.from)) ? want.from : null;
        if (want.keep && want.owner && want.owner !== name) from = (await fetchOwnerBranch(dir, clone(want.owner, repo), want.branch)) ?? from;
        if (want.keep && (await refExists(dir, local)) && (!from || (await isAncestor(dir, from, local)))) await git(dir, ['checkout', '--quiet', want.branch]);
        else {
          await keepCommits(dir, want.branch, from ?? 'origin/main', note);
          await git(dir, ['checkout', '--quiet', '-B', want.branch, from ?? 'origin/main']);
        }
      }
    }
    copyLocalFiles(name);
    await ensureDatabases(name, note);
    return workDir(name);
  }

  const refExists = async (dir, ref) => (await run('git', ['-C', dir, 'rev-parse', '--verify', '--quiet', ref])).code === 0;
  const isAncestor = async (dir, a, b) => (await run('git', ['-C', dir, 'merge-base', '--is-ancestor', a, b])).code === 0;
  // must, not run: a count that silently came back 0 would let checkout -B drop the commits keepCommits guards
  const countBetween = async (dir, from, to) => Number((await git(dir, ['rev-list', '--count', `${from}..${to}`])).trim());

  /** `owner`'s local `branch` from their clone, as refs/factory-from/<branch>; null when they have none. */
  async function fetchOwnerBranch(dir, ownerClone, branch) {
    if (!fs.existsSync(ownerClone)) return null;
    const ref = `refs/factory-from/${branch}`;
    const got = await run('git', ['-C', dir, 'fetch', '--quiet', ownerClone, `+refs/heads/${branch}:${ref}`]);
    return got.code === 0 ? ref : null;
  }

  /**
   * Before `checkout -B` moves `branch` to `from`: commits on it that `from` lacks (a session that never pushed) are
   * kept under refs/factory-kept/, the way saveLeftovers keeps uncommitted work. A reset never loses a commit.
   */
  async function keepCommits(dir, branch, from, note) {
    const head = `refs/heads/${branch}`;
    if (!(await refExists(dir, head))) return;
    const n = await countBetween(dir, from, head);
    if (!n) return;
    const ref = `refs/factory-kept/${branch}/${new Date().toISOString().replace(/[-:.]/g, '')}`;
    await git(dir, ['update-ref', ref, head]);
    note(`${path.basename(dir)}: ${n} unpushed commit${n > 1 ? 's' : ''} on ${branch} kept as ${ref}`);
  }

  /**
   * The work a session left in this machine's clones on `branch`: [{ repo, commits }] for each repo whose local branch
   * has commits origin/main lacks. Read-only, so it is safe while the machine is busy.
   */
  async function aheadOfMain(name, branch) {
    const out = [];
    for (const repo of repos) {
      const dir = repoWork(name, repo);
      if (!fs.existsSync(path.join(dir, '.git')) || !(await refExists(dir, `refs/heads/${branch}`))) continue;
      const n = await countBetween(dir, 'origin/main', `refs/heads/${branch}`);
      if (n) out.push({ repo: repo.github, commits: n });
    }
    return out;
  }

  /**
   * Deletes a finished issue's branches (its dev and QA branches) from every clone of a machine. A worktree still on
   * one is detached first, keeping its files: the next session resets it anyway. Only while the machine is idle.
   * Returns how many branches went.
   */
  async function dropBranches(name, branches) {
    let dropped = 0;
    for (const repo of repos) {
      if (!fs.existsSync(clone(name, repo))) continue;
      const dir = repoWork(name, repo);
      const head = (await run('git', ['-C', dir, 'symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim();
      if (branches.includes(head)) await git(dir, ['checkout', '--quiet', '--detach']);
      for (const b of branches) if ((await run('git', ['-C', clone(name, repo), 'branch', '-D', '--quiet', b])).code === 0) dropped += 1;
    }
    return dropped;
  }

  /** Uncommitted work a killed session left behind goes to leftovers/ before the worktree is reset. */
  async function saveLeftovers(name, repo, dir) {
    const diff = await run('git', ['-C', dir, 'diff', 'HEAD']);
    if (!diff.stdout.trim()) return;
    const out = path.join(machineDir(name), 'leftovers');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, `${repo.name}-${Date.now()}.patch`), diff.stdout);
  }

  /** Your gitignored local config (.env.local, application.properties, service account), copied once per machine. */
  function copyLocalFiles(name) {
    for (const rel of config.localFiles) {
      const src = path.join(collieRoot, rel);
      const dst = path.join(workDir(name), rel);
      if (fs.existsSync(src) && !fs.existsSync(dst)) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        fs.chmodSync(dst, 0o600);
      }
    }
  }

  // ---------- databases: collie_<name> (a copy of your local dev database) and eservices-test-<name> (empty) ----------

  const psql = (sql) => run('docker', ['exec', config.db.container, 'psql', '-U', config.db.user, '-tAc', sql]);
  const dbExists = async (db) => (await psql(`select 1 from pg_database where datname='${db}'`)).stdout.trim() === '1';

  async function ensureDatabases(name, note, refresh = false) {
    if (name === 'ceo') return; // the CEO only reads code
    const { COLLIE_DEV_DB: dev, FACTORY_TEST_DB: test } = env(name, 0);
    const { container: c, user: u, source } = config.db;
    // --force: a service that is still shutting down may hold a connection
    if (refresh && (await dbExists(dev))) await must('docker', ['exec', c, 'dropdb', '--force', '-U', u, dev]);
    if (!(await dbExists(dev))) {
      note(`copying database ${source} → ${dev}…`);
      await must('docker', ['exec', c, 'createdb', '-U', u, dev]);
      await must('docker', ['exec', c, 'sh', '-c', `pg_dump -U ${u} ${source} | psql -q -U ${u} ${dev}`], { timeoutMs: 900_000 });
    }
    if (!(await dbExists(test))) await must('docker', ['exec', c, 'createdb', '-U', u, test]);
  }

  /** After a session: stop the machine's stack, and anything else still listening on its ports. */
  async function release(name, index) {
    if (name === 'ceo') return;
    const e = { ...process.env, ...env(name, index) };
    if (fs.existsSync(path.join(workDir(name), 'scripts', 'dev.sh'))) await run('bash', ['scripts/dev.sh', 'stop'], { cwd: workDir(name), env: e, timeoutMs: 60_000 });
    for (const port of Object.values(ports(index))) {
      const pids = (await run('lsof', [`-ti:${port}`, '-sTCP:LISTEN'])).stdout.split('\n').filter(Boolean);
      for (const pid of pids) {
        try {
          process.kill(Number(pid), 'SIGTERM');
        } catch {
          // already gone
        }
      }
    }
  }

  return { workDir, ports, env, prepare, release, dropBranches, aheadOfMain, refreshDatabase: (name) => ensureDatabases(name, () => undefined, true), machineDir };
}
