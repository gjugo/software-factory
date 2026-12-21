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
import crypto from 'node:crypto';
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

  /**
   * The whole suites only the factory runs (a gate's `full`), which bin/guard.mjs refuses to the developer and QA: a line
   * each, "<its repo's folder in the work folder>\t<pattern>". A repo without one has a line too, with no pattern: the
   * factory runs no suite there, so another repo's pattern must not refuse it.
   */
  function suites() {
    const full = (def().runtime?.gates ?? []).filter((g) => g.full);
    if (!full.length) return '';
    return def().repos.flatMap(({ name }) => {
      const own = full.filter((g) => g.repo === name).map((g) => g.full);
      return (own.length ? own : ['']).map((p) => `${layout(def()).rel[name]}\t${p}`);
    }).join('\n');
  }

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
      FACTORY_SUITES: suites(),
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

  // Labels on a container made here. The project's folder: no other container is ever replaced or stopped, not even a
  // scratch factory's for a project of the same name. And what it was made from: changed, it is made again.
  const OWNER = 'software-factory.project';
  const MADE_FROM = 'software-factory.made-from';
  const docker = (args, opts) => run('docker', args, opts);
  const dockerMust = (args, opts) => must('docker', args, opts);
  const ids = (out) => out.split('\n').filter(Boolean);

  /** The POSTGRES_* settings a Postgres container was made with, and its superuser (a machine's own has the source's). */
  const pgSettings = (box) => Object.fromEntries((box.Config.Env ?? []).filter((e) => /^POSTGRES_(USER|PASSWORD|INITDB_ARGS|HOST_AUTH_METHOD)=/.test(e)).map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
  const superuser = (box) => pgSettings(box).POSTGRES_USER || 'postgres';

  /** A container as docker describes it; null when there is none by that name. */
  async function inspect(container) {
    const r = await docker(['container', 'inspect', container]);
    if (r.code === 0) return JSON.parse(r.stdout)[0];
    if (/no such container/i.test(r.stderr)) return null;
    throw new Error(`docker can't say what ${container} is: ${r.stderr.trim().split('\n').at(-1)}`); // docker is down: not "there is none"
  }

  /**
   * The machine's own Postgres, up and answering: like the source's container (image, command, POSTGRES_* settings,
   * shared memory), on its own port of this laptop only. One made for another port, or from a source that has changed
   * since, is replaced: it holds only copies. Returns its superuser.
   */
  async function ensureServer(name, { container, port }, note) {
    const { source, container: from } = def().runtime.db;
    const [like, found] = await Promise.all([inspect(from), inspect(container)]);
    if (!like) throw new Error(`there is no docker container ${from} to copy ${source} from`);
    const settings = pgSettings(like);
    const cmd = like.Config.Cmd ?? [];
    const shm = like.HostConfig.ShmSize;
    const madeFrom = crypto.createHash('sha256').update(JSON.stringify([from, source, like.Image, settings, cmd, shm, port])).digest('hex');
    if (found && found.Config.Labels?.[OWNER] !== project.dir) throw new Error(`a docker container ${container} exists that this factory didn't make: rename or remove it`);
    const keep = found?.Config.Labels[MADE_FROM] === madeFrom;
    if (found && !keep) {
      note(`replacing ${name}'s Postgres (${container}): its port or its source changed`);
      await dockerMust(['rm', '-f', '-v', container]);
    }
    if (!keep || !found.State.Running) {
      // the agents' list changed, and with it their numbers: another machine's server may still be on this port
      const there = ids(await dockerMust(['ps', '-q', '--filter', `label=${OWNER}=${project.dir}`, '--filter', `publish=${port}`]));
      if (there.length) await dockerMust(['stop', ...there]);
      note(`starting a Postgres for ${name}: ${container} on port ${port}…`);
      if (keep) await dockerMust(['start', container]);
      // The settings by name only, their values in docker's own environment: a password never shows in a process list.
      else await dockerMust(['run', '-d', '--name', container, '--label', `${OWNER}=${project.dir}`, '--label', `${MADE_FROM}=${madeFrom}`, '-p', `127.0.0.1:${port}:5432`,
        ...(shm ? ['--shm-size', String(shm)] : []), ...Object.keys(settings).flatMap((k) => ['-e', k]), like.Config.Image, ...cmd], { env: { ...process.env, ...settings }, timeoutMs: 600_000 });
    }
    const admin = superuser(like);
    // Over TCP: while a new one initialises, a temporary server answers on the socket only, and then goes away.
    for (let i = 0; i < 120; i += 1) {
      if ((await docker(['exec', container, 'pg_isready', '-q', '-h', '127.0.0.1', '-U', admin])).code === 0) return admin;
      // a source that needs more than its image, command and POSTGRES_* (a mounted config, a password file): say why now
      if (!(await inspect(container))?.State.Running) {
        const log = await docker(['logs', '--tail', '3', container]);
        throw new Error(`${name}'s Postgres (${container}, made like ${from}) stopped as it started: ${`${log.stdout}\n${log.stderr}`.trim().split('\n').slice(-3).join(' ')}`);
      }
      await new Promise((ok) => setTimeout(ok, 500));
    }
    throw new Error(`${name}'s Postgres (${container}) did not answer within a minute: docker logs ${container}`);
  }

  async function ensureDatabases(name, index, note, refresh = false) {
    const db = def().runtime?.db;
    if (!db || SOLO_AGENTS.has(name)) return; // they only read code
    const { dev, test } = dbNames(def(), name);
    const { container: from, user, source } = db;
    // Never the source itself: a refresh drops the machine's database first.
    if ([dev, test].includes(source)) throw new Error(`${name}'s database name is the source database ${source}: fix runtime.db in the project's settings`);
    const server = dbServer(def(), name, index);
    if (db.port != null && !server) throw new Error(`no machine number for ${name}: its own Postgres has no port`); // never the shared one instead
    const c = server?.container ?? from;
    const u = server ? await ensureServer(name, server, note) : user; // on its own server the superuser makes them, for `user`
    const exists = async (n) => (await dockerMust(['exec', c, 'psql', '-U', u, '-d', 'postgres', '-tAc', `select 1 from pg_database where datname='${n}'`])).trim() === '1';
    const create = (n) => dockerMust(['exec', c, 'createdb', '-U', u, '-O', user, n]);
    // --force: a service that is still shutting down may hold a connection
    const drop = () => dockerMust(['exec', c, 'dropdb', '--if-exists', '--force', '-U', u, dev]);
    if (refresh) await drop();
    if (!(await exists(dev))) {
      note(`copying database ${source} → ${dev}${server ? ` in ${c}` : ''}…`);
      // A new server has no roles but its superuser, and the copy's owners and grants name them. Those it has already
      // are reported and skipped.
      if (server) await pipe(from, ['pg_dumpall', '-U', u, '--roles-only'], c, ['psql', '-q', '-U', u, 'postgres']);
      await create(dev);
      try {
        await pipe(from, ['pg_dump', '-U', u, source], c, ['psql', '-q', ...(server ? ['-v', 'ON_ERROR_STOP=1'] : []), '-U', u, dev]);
      } catch (err) {
        await drop().catch(() => undefined); // half a copy would pass for a whole one next time
        throw err;
      }
    }
    if (server && (await takesItsPassword(from, u))) await ownPassword(c, u);
    if (test && !(await exists(test))) await create(test);
  }

  /**
   * The source's roles overwrite the superuser's password with a stored one that may be wrong or unusable here: set back
   * to the server's own, each session, so one left broken is repaired too. Other roles keep what the source stored.
   * Read inside the container, never on a command line, and kept out of its log (a source run with log_statement=all).
   */
  const ownPassword = (container, admin) => dockerMust(['exec', container, 'sh', '-c', `[ -z "$POSTGRES_PASSWORD" ] || psql -q -v ON_ERROR_STOP=1 -U "$1" -d postgres <<'SQL'
SET log_statement = 'none';
SET log_min_duration_statement = -1;
SET log_min_error_statement = 'panic';
\\set password \`printenv POSTGRES_PASSWORD\`
ALTER ROLE CURRENT_USER PASSWORD :'password';
SQL`, 'sh', admin]);

  /**
   * Does the source accept its container's POSTGRES_PASSWORD, or any? One changed since the container was made does not,
   * and then the stored one its roles brought is right. Asked at its own address: loopback is always trusted.
   */
  const takesItsPassword = async (container, admin) => (await docker(['exec', container, 'sh', '-c', `PGPASSWORD="$POSTGRES_PASSWORD" psql -w -h "$(hostname -i | cut -d' ' -f1)" -U "$1" -d postgres -c 'select 1'`, 'sh', admin])).code === 0;

  /** A command in one container into a command in another (or the same one), streamed: a dump can be larger than memory. */
  function pipe(from, out, to, into) {
    const script = `set -o pipefail; n=$1; shift; docker exec "\${@:1:$n}" | docker exec -i "\${@:$((n + 1))}" >/dev/null`;
    return must('bash', ['-c', script, 'pipe', String(out.length + 1), from, ...out, to, ...into], { timeoutMs: 900_000 });
  }

  /** The machines' own Postgres containers stop: the project left the factory, or they are on an old port. Nothing is deleted. */
  async function stopServers() {
    const mine = ids(await dockerMust(['ps', '-q', '--filter', `label=${OWNER}=${project.dir}`]));
    if (mine.length) await dockerMust(['stop', ...mine]);
  }

  /** After a session: run the project's stop command, then stop anything still listening on the machine's ports. */
  async function release(name, index) {
    if (!index) return;
    const e = { ...process.env, ...env(name, index) };
    const stop = def().runtime?.stop;
    if (stop && fs.existsSync(workDir(name))) await run('bash', ['-c', stop], { cwd: workDir(name), env: e, timeoutMs: 60_000 });
    await killPorts(Object.values(ports(index)));
    await dropTestLeftovers(name, index);
  }

  /**
   * The databases a session's tests made in the machine's own Postgres (runtime.db.port) are dropped after it: every one
   * but its dev and test databases and the server's own. Never in the shared container, where your own databases are,
   * nor in a container this factory didn't make.
   */
  async function dropTestLeftovers(name, index) {
    if (SOLO_AGENTS.has(name)) return;
    const server = dbServer(def(), name, index); // null without runtime.db.port
    if (!server) return;
    const found = await inspect(server.container);
    if (found?.Config.Labels?.[OWNER] !== project.dir || !found.State.Running) return;
    const admin = superuser(found);
    // as Postgres keeps them: a name is cut to 63 bytes (ours are ASCII), so a longer dev name never matches its own
    const keep = new Set(['postgres', admin, ...Object.values(dbNames(def(), name))].map((n) => n.slice(0, 63)));
    const all = await dockerMust(['exec', server.container, 'psql', '-U', admin, '-d', 'postgres', '-tAc', 'select datname from pg_database where not datistemplate']);
    // one that won't go doesn't keep the others; after `--` a name that starts with a dash is no option
    const failed = [];
    for (const n of ids(all).filter((n) => !keep.has(n))) {
      if ((await docker(['exec', server.container, 'dropdb', '--if-exists', '--force', '-U', admin, '--', n])).code !== 0) failed.push(n);
    }
    if (failed.length) throw new Error(`${name}'s Postgres (${server.container}) kept ${failed.join(', ')}: dropdb failed`);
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
