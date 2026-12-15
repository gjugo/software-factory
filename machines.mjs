// Agents' machines: every agent has a folder of its own per project,
// ~/.software-factory/projects/<slug>/machines/<agent>/, with its own clone of each of the project's repos and one
// worktree of each:
//
//   repos/<repo>/              the agent's clone (no checkout of its own), fetched before every task
//   work/<slug>/               where every session runs:
//     side by side (no root)     work/<slug>/<repo>/ for each repo, plus a CLAUDE.md the factory writes about them
//     nested (root set)          work/<slug>/ is the root repo's worktree; the others are work/<slug>/<repo>/
//   tmp/   leftovers/
//
// Worktrees are re-pointed per task (node_modules, build output and the local config files stay), and each machine
// runs its own stack on its own ports with its own databases (in a Postgres of its own when the run setup says so),
// so nothing it does touches your checkouts or another agent's.
import fs from 'node:fs';
import path from 'node:path';
import { dbNames, dbServer, fill, hasCheckout, layout, localPath, machineVars, ports as projectPorts, prepareOrder, repoBy, runtimeEnv, SOLO_AGENTS } from './projects.mjs';
import { expandHome, must, run } from './util.mjs';

/** The URL a machine clones a repo from: your checkout's origin when you have one (same protocol you use), else HTTPS. */
export async function remoteUrl(repo) {
  if (hasCheckout(repo)) {
    const r = await run('git', ['-C', localPath(repo), 'remote', 'get-url', 'origin']);
    if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return `https://github.com/${repo.github}.git`;
}

/** A clone of `repo` at `dest` with no checkout of its own, borrowing objects from your checkout when you have one. */
export async function cloneRepo(repo, dest) {
  const ref = hasCheckout(repo) ? ['--reference-if-able', localPath(repo), '--dissociate'] : [];
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await must('git', ['clone', '--no-checkout', '--quiet', ...ref, await remoteUrl(repo), dest], { timeoutMs: 900_000 });
}

/**
 * project: { def, dir } (the definition may change while the server runs: it is read on every call).
 * factoryDir: the factory's own folder (bin/ scripts). home: the factory's home (the e2e lock).
 */
export function createMachines({ project, home, factoryDir }) {
  const def = () => project.def;
  const machineDir = (name) => path.join(project.dir, 'machines', name);
  const workDir = (name) => path.join(machineDir(name), 'work', def().slug);
  const repoWork = (name, repo) => path.join(workDir(name), layout(def()).rel[repo.name]);
  const clone = (name, repo) => path.join(machineDir(name), 'repos', repo.name);
  const base = (repo) => `origin/${repo.defaultBranch}`;
  const git = (cwd, args, timeoutMs = 300_000) => must('git', ['-C', cwd, ...args], { timeoutMs });

  const ports = (index) => projectPorts(def(), index);

  function env(name, index) {
    const tmp = path.join(machineDir(name), 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    return {
      FACTORY_MACHINE: name,
      FACTORY_HOME: home,
      FACTORY_PROJECT: def().slug,
      FACTORY_PROJECT_DIR: project.dir,
      FACTORY_BIN: path.join(factoryDir, 'bin'),
      FACTORY_WORKDIR: workDir(name),
      FACTORY_TMP: tmp,
      FACTORY_FORBIDDEN_HOSTS: (def().runtime?.forbiddenHosts ?? []).join('\n'),
      TMPDIR: tmp,
      ...runtimeEnv(def(), name, index),
      // long test runs (integration tests, E2E waiting for its lock) need more than Claude Code's 2-minute Bash default
      BASH_DEFAULT_TIMEOUT_MS: '600000',
      BASH_MAX_TIMEOUT_MS: '3600000',
    };
  }

  /**
   * Puts every worktree where the task needs it. `plan[repoName]` is { branch, from } (check out `branch` from `from`),
   * { branch, from, keep: true, owner } (the local `branch` as it is, unless `from` has commits it lacks: unpushed work
   * stays; on another machine than `owner`'s, `owner`'s local branch is fetched first) or { detach: <ref> }.
   * Repos missing from the plan are detached at their default branch. `index`: the machine's, for its own Postgres.
   * Returns the session's working folder.
   */
  async function prepare(name, plan, index, note = () => undefined) {
    const d = def();
    fs.mkdirSync(path.join(machineDir(name), 'repos'), { recursive: true });
    fs.mkdirSync(workDir(name), { recursive: true });
    for (const repo of prepareOrder(d)) {
      const dir = repoWork(name, repo);
      if (!fs.existsSync(clone(name, repo))) {
        note(`cloning ${repo.github} for ${name}…`);
        await cloneRepo(repo, clone(name, repo));
      }
      await git(clone(name, repo), ['fetch', '--prune', '--quiet', 'origin']);
      if (!fs.existsSync(path.join(dir, '.git'))) {
        await git(clone(name, repo), ['worktree', 'prune']);
        // The root's worktree goes into the work folder, which may already hold files (the other repos' worktrees, the
        // factory's CLAUDE.md), so it is checked out next to it and moved in.
        if (fs.existsSync(dir) && fs.readdirSync(dir).length) await adoptFolder(clone(name, repo), dir, base(repo));
        else await git(clone(name, repo), ['worktree', 'add', '--detach', '--quiet', dir, base(repo)]);
      }
      if (repo.name === d.root) excludeNested(clone(name, repo));
      await saveLeftovers(name, repo, dir);
      await git(dir, ['reset', '--hard', '--quiet']);
      await git(dir, ['clean', '-fdq']); // untracked only: ignored files (node_modules, build output, .env.local) and nested repos stay
      const want = plan[repo.name] ?? { detach: base(repo) };
      if (want.detach) await git(dir, ['checkout', '--quiet', '--detach', want.detach]);
      else {
        const local = `refs/heads/${want.branch}`;
        let from = (await refExists(dir, want.from)) ? want.from : null;
        if (want.keep && want.owner && want.owner !== name) from = (await fetchOwnerBranch(dir, clone(want.owner, repo), want.branch)) ?? from;
        if (want.keep && (await refExists(dir, local)) && (!from || (await isAncestor(dir, from, local)))) await git(dir, ['checkout', '--quiet', want.branch]);
        else {
          await keepCommits(dir, want.branch, from ?? base(repo), note);
          await git(dir, ['checkout', '--quiet', '-B', want.branch, from ?? base(repo)]);
        }
      }
    }
    if (!d.root) writeWorkspaceNote(name);
    copyLocalFiles(name);
    await ensureDatabases(name, index, note);
    return workDir(name);
  }

  /** A worktree into a folder that already has files: checked out next to it, then its .git and files moved in. */
  async function adoptFolder(cloneDir, dir, ref) {
    const tmp = `${dir}.adopt-${Date.now()}`;
    await git(cloneDir, ['worktree', 'add', '--detach', '--quiet', tmp, ref]);
    for (const f of fs.readdirSync(tmp)) {
      const to = path.join(dir, f);
      if (fs.existsSync(to)) fs.rmSync(to, { recursive: true, force: true }); // the repo's own file wins over the factory's note
      fs.renameSync(path.join(tmp, f), to);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    await git(cloneDir, ['worktree', 'repair', dir]);
  }

  /** The root repo ignores the nested repos' folders (in its clone's info/exclude, not in its .gitignore). */
  function excludeNested(cloneDir) {
    const file = path.join(cloneDir, '.git', 'info', 'exclude');
    const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const want = def().repos.filter((r) => r.name !== def().root).map((r) => `/${r.name}/`).filter((l) => !have.split('\n').includes(l));
    if (!want.length) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${have.trimEnd()}\n# software factory: the project's other repos\n${want.join('\n')}\n`);
  }

  /** Side by side, the work folder is no repo: a CLAUDE.md there tells every session what the repos are. */
  function writeWorkspaceNote(name) {
    const d = def();
    const lines = [
      `# ${d.name}`,
      '',
      "This folder is not a repository: it holds the project's repositories side by side, written by the software factory.",
      "Each repository's own CLAUDE.md (and README) is the authority on its builds, tests and conventions.",
      '',
      ...d.repos.map((r) => `- \`${r.name}/\`: ${r.github} (default branch ${r.defaultBranch})`),
      ...(d.runtime?.notes ? ['', '## Notes', '', d.runtime.notes] : []),
      '',
    ];
    fs.writeFileSync(path.join(workDir(name), 'CLAUDE.md'), lines.join('\n'));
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
   * has commits its base lacks: `baseOf(repo)`, the ref it was started from (its default branch unless said otherwise).
   * Read-only, so it is safe while the machine is busy.
   */
  async function aheadOfMain(name, branch, baseOf = base) {
    const out = [];
    for (const repo of def().repos) {
      const dir = repoWork(name, repo);
      if (!fs.existsSync(path.join(dir, '.git')) || !(await refExists(dir, `refs/heads/${branch}`))) continue;
      const from = (await refExists(dir, baseOf(repo))) ? baseOf(repo) : base(repo);
      const n = await countBetween(dir, from, `refs/heads/${branch}`);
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
    for (const repo of def().repos) {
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

  /** Your gitignored local config (.env.local, application properties, keys), copied once per machine. */
  function copyLocalFiles(name) {
    for (const f of def().runtime?.localFiles ?? []) {
      const repo = repoBy(def(), f.repo);
      if (!repo) continue;
      const src = f.from ? expandHome(f.from) : localPath(repo) && path.join(localPath(repo), f.path);
      const dst = path.join(repoWork(name, repo), f.path);
      if (src && fs.existsSync(src) && !fs.existsSync(dst)) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        fs.chmodSync(dst, 0o600);
      }
    }
  }

  // ---------- databases (runtime.db): <dev> a copy of your local dev database, <test> empty ----------
  // In the source's container, or, with runtime.db.port, in a Postgres of the machine's own: tests that make databases
  // under fixed names (or roles, or anything else a whole server shares) then can't meet another agent's.

  // The label on a container made here, with the project's folder: no other is ever replaced or stopped, not even a
  // scratch factory's for a project of the same name.
  const OWNER = 'software-factory.project';
  const docker = (args, opts) => run('docker', args, opts);
  const dockerMust = (args, opts) => must('docker', args, opts);

  /** A container as docker describes it; null when there is none by that name. */
  async function inspect(container) {
    const r = await docker(['container', 'inspect', container]);
    if (r.code === 0) return JSON.parse(r.stdout)[0];
    if (/no such container/i.test(r.stderr)) return null;
    throw new Error(`docker can't say what ${container} is: ${r.stderr.trim().split('\n').at(-1)}`); // docker is down: not "there is none"
  }

  /**
   * The machine's own Postgres, up and answering: like the source's container (image, command, POSTGRES_* settings), on
   * its own port of this laptop only. One made for another port or image is replaced: it holds only copies.
   */
  async function ensureServer(name, { container, port }, note) {
    const { source, container: from, user } = def().runtime.db;
    const [like, found] = await Promise.all([inspect(from), inspect(container)]);
    if (!like) throw new Error(`there is no docker container ${from} to copy ${source} from`);
    let have = found;
    if (have && have.Config.Labels?.[OWNER] !== project.dir) throw new Error(`a docker container ${container} exists that this factory didn't make: rename or remove it`);
    if (have && (have.HostConfig.PortBindings?.['5432/tcp']?.[0]?.HostPort !== String(port) || have.Config.Image !== like.Config.Image)) {
      note(`replacing ${name}'s Postgres (${container}): its port or image changed`);
      await dockerMust(['rm', '-f', '-v', container]);
      have = null;
    }
    if (!have) {
      note(`starting a Postgres for ${name}: ${container} on port ${port}…`);
      // By name only, the values in docker's own environment: a password never shows in a process list.
      const settings = Object.fromEntries((like.Config.Env ?? []).filter((e) => /^POSTGRES_(USER|PASSWORD|INITDB_ARGS|HOST_AUTH_METHOD)=/.test(e)).map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
      await dockerMust(['run', '-d', '--name', container, '--label', `${OWNER}=${project.dir}`, '-p', `127.0.0.1:${port}:5432`,
        ...Object.keys(settings).flatMap((k) => ['-e', k]), like.Config.Image, ...(like.Config.Cmd ?? [])], { env: { ...process.env, ...settings }, timeoutMs: 600_000 });
    } else if (!have.State.Running) {
      note(`starting ${name}'s Postgres (${container})…`);
      await dockerMust(['start', container]);
    }
    // Over TCP: while a new one initialises, a temporary server answers on the socket only, and then goes away.
    for (let i = 0; i < 120; i += 1) {
      if ((await docker(['exec', container, 'pg_isready', '-q', '-h', '127.0.0.1', '-U', user])).code === 0) return container;
      await new Promise((ok) => setTimeout(ok, 500));
    }
    throw new Error(`${name}'s Postgres (${container}) did not answer within a minute: docker logs ${container}`);
  }

  async function ensureDatabases(name, index, note, refresh = false) {
    const db = def().runtime?.db;
    if (!db || SOLO_AGENTS.has(name)) return; // they only read code
    const { dev, test } = dbNames(def(), name);
    const { container: from, user: u, source } = db;
    // Never the source itself: a refresh drops the machine's database first.
    if ([dev, test].includes(source)) throw new Error(`${name}'s database name is the source database ${source}: fix runtime.db in the project's settings`);
    const server = dbServer(def(), name, index);
    if (db.port != null && !server) throw new Error(`no machine number for ${name}: its own Postgres has no port`); // never the shared one instead
    const c = server ? await ensureServer(name, server, note) : from;
    const exists = async (n) => (await dockerMust(['exec', c, 'psql', '-U', u, '-d', 'postgres', '-tAc', `select 1 from pg_database where datname='${n}'`])).trim() === '1';
    // --force: a service that is still shutting down may hold a connection
    const drop = () => dockerMust(['exec', c, 'dropdb', '--if-exists', '--force', '-U', u, dev]);
    if (refresh) await drop();
    if (!(await exists(dev))) {
      note(`copying database ${source} → ${dev}${c === from ? '' : ` in ${c}`}…`);
      await dockerMust(['exec', c, 'createdb', '-U', u, dev]);
      try {
        await copyDatabase(from, source, c, dev, u);
      } catch (err) {
        await drop().catch(() => undefined); // half a copy would pass for a whole one next time
        throw err;
      }
    }
    if (test && !(await exists(test))) await dockerMust(['exec', c, 'createdb', '-U', u, test]);
  }

  /** pg_dump in one container into psql in another (or the same one), streamed: a database can be larger than memory. */
  const copyDatabase = (from, source, to, dev, user) =>
    must('bash', ['-c', 'set -o pipefail; docker exec "$1" pg_dump -U "$2" "$3" | docker exec -i "$4" psql -q -U "$2" "$5" >/dev/null', 'copy', from, user, source, to, dev], { timeoutMs: 900_000 });

  /** The machines' own Postgres containers stop (the project left the factory). Nothing is deleted. */
  async function stopServers() {
    const mine = (await docker(['ps', '-q', '--filter', `label=${OWNER}=${project.dir}`])).stdout.split('\n').filter(Boolean);
    if (mine.length) await docker(['stop', ...mine]);
  }

  /** After a session: run the project's stop command, then stop anything still listening on the machine's ports. */
  async function release(name, index) {
    if (!index) return;
    const e = { ...process.env, ...env(name, index) };
    const stop = def().runtime?.stop;
    if (stop && fs.existsSync(workDir(name))) await run('bash', ['-c', stop], { cwd: workDir(name), env: e, timeoutMs: 60_000 });
    await killPorts(Object.values(ports(index)));
  }

  /**
   * The project's layout (its root) changed: every machine's work folder moves to its leftovers/, nothing deleted. The
   * next prepare finds no worktree where the new layout wants one, prunes the moved ones from the clones (their local
   * branches and commits live in the clones and stay) and checks them out afresh. Only while no session runs.
   */
  function resetLayout() {
    const dir = path.join(project.dir, 'machines');
    if (!fs.existsSync(dir)) return;
    const stamp = new Date().toISOString().replace(/[-:.]/g, '');
    for (const name of fs.readdirSync(dir)) {
      const work = path.join(machineDir(name), 'work');
      if (!fs.existsSync(work)) continue;
      fs.mkdirSync(path.join(machineDir(name), 'leftovers'), { recursive: true });
      fs.renameSync(work, path.join(machineDir(name), 'leftovers', `work-${stamp}`));
    }
  }

  /** A runtime command with this machine's {{port.x}}, {{services}}, {{db.dev}}… filled in. */
  const fillFor = (text, name, index) => fill(text, machineVars(def(), name, index));

  return { workDir, ports, env, fill: fillFor, prepare, release, dropBranches, aheadOfMain, resetLayout, refreshDatabase: (name, index) => ensureDatabases(name, index, () => undefined, true), stopServers, machineDir };
}

/** Stops whatever listens on these ports. */
async function killPorts(list) {
  for (const port of list) {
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
