#!/usr/bin/env node
// The factory's safety rules, in one place: a PreToolUse hook every agent session runs before each tool call.
// Exit 2 blocks the call and tells the agent why. Agents otherwise run unattended with every permission.
//
// FACTORY_ROLE (dev | plan | qa | audit | ceo | setup), FACTORY_FORBIDDEN_HOSTS (the project's, one regex per line), FACTORY_WORKDIR, FACTORY_TMP, FACTORY_OUT (the run's output folder) and
// FACTORY_MACHINE come from the session's env.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Files and places no agent may touch or read, whatever the tool. */
const FORBIDDEN = [
  [/(^|[\/\s"'])\.mcp\.json\b/, '.mcp.json holds keys; agents get their MCP servers from the factory'],
  [/dbhub-[\w-]*\.toml/, 'DBHub configs hold database passwords'],
  [/test-accounts[\w.-]*\.json/, 'use $FACTORY_BIN/account.mjs for test accounts'],
  [/\.software-factory\/([\w-]+\/)*state\.json/, 'the factory’s state belongs to the server'],
  [/\.software-factory\/lan-token/, 'the LAN token opens the factory’s dashboard'],
  [/\.software-factory\/env\.json/, 'env.json holds the keys the factory hands to the roles that need them'],
  [/\.software-factory\/projects\/[\w-]+\/project\.json/, 'the project’s run setup is the manager’s to change'],
];
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The rules above, under each variable every session has, with the files that may not be read below it. */
const FACTORY_FILES = {
  FACTORY_HOME: String.raw`(projects/[\w.-]+/)?state\.json|lan-token|env\.json|projects/[\w.-]+/project\.json`,
  FACTORY_PROJECT_DIR: String.raw`state\.json|project\.json`,
};
/**
 * The factory's own files reached through $FACTORY_HOME / $FACTORY_PROJECT_DIR or their values: the literal
 * ".software-factory/" above misses both, and a home elsewhere (FACTORY_HOME=/tmp/…) entirely.
 */
function factoryFile(all, env) {
  for (const [v, names] of Object.entries(FACTORY_FILES)) {
    const roots = [String.raw`\$${v}\b`, String.raw`\$\{${v}\}`, ...(env[v] ? [escapeRe(env[v].replace(/\/+$/, ''))] : [])];
    if (new RegExp(`(${roots.join('|')})/+(${names})(?![\\w.-])`).test(all)) return 'the factory’s state, keys, LAN token and the project’s run setup are the server’s, not yours to read or change';
  }
  return null;
}
/** Hosts an agent must never send requests to: cloud hosting everywhere, plus the project's own (runtime.forbiddenHosts). */
const CLOUD_HOSTS = /\.run\.app\b|\.web\.app\b|\.appspot\.com\b|\.firebaseapp\.com\b|\.herokuapp\.com\b|\.vercel\.app\b|\.netlify\.app\b|\.fly\.dev\b|digitalocean/i;
/** The project's hosts, one regular expression per line of FACTORY_FORBIDDEN_HOSTS. A bad one is skipped. */
function projectHosts(env) {
  return String(env.FACTORY_FORBIDDEN_HOSTS ?? '').split('\n').filter(Boolean).flatMap((h) => {
    try {
      return [new RegExp(h, 'i')];
    } catch {
      return [];
    }
  });
}
/**
 * Each pattern is tried on the whole argument text and on every host named in it, so one anchored at the host's end
 * ("\.shop\.com$") still catches https://api.shop.com/path.
 */
const forbiddenHost = (text, env) => {
  const hosts = [...text.matchAll(/(?:^|[\s"'=@/])([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?=[:/\s"'?#]|$)/gi)].map((m) => m[1]);
  return [CLOUD_HOSTS, ...projectHosts(env)].some((re) => re.test(text) || hosts.some((h) => re.test(h)));
};
/** Commands that reach cloud infrastructure. */
const CLOUD_CLIS = new Set(['gcloud', 'gsutil', 'bq', 'firebase', 'doctl', 'terraform', 'kubectl', 'ssh', 'scp', 'sftp', 'flyctl']);
const HTTP_CLIS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'nc', 'ncat', 'telnet']);
/** Skills that deploy, change cloud config or open tunnels. */
const FORBIDDEN_SKILLS = /deploy|add-env-var|secrets-audit|db-tunnel/i;

export function check(call, env = process.env) {
  const role = env.FACTORY_ROLE ?? 'dev';
  const tool = call.tool_name ?? '';
  const input = call.tool_input ?? {};
  const all = JSON.stringify(input);

  for (const [re, why] of FORBIDDEN) if (re.test(all)) return why;
  const own = factoryFile(all, env);
  if (own) return own;

  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const file = path.resolve(env.FACTORY_WORKDIR ?? '.', String(input.file_path ?? input.notebook_path ?? ''));
    const inside = (dir) => dir && (file === dir || file.startsWith(`${path.resolve(dir)}${path.sep}`));
    if (inside(env.FACTORY_TMP) || inside(env.FACTORY_OUT)) return null; // scratch, and what the session hands the factory
    if (role !== 'dev') return `as ${role} you don't change files (only in $FACTORY_TMP or $FACTORY_OUT)`;
    if (!inside(env.FACTORY_WORKDIR) && !inside(os.tmpdir())) return `only files inside your worktree (${env.FACTORY_WORKDIR}) may change`;
  }

  if (tool === 'Skill' && FORBIDDEN_SKILLS.test(String(input.skill ?? input.command ?? input.name ?? ''))) return 'deploy, cloud-config and tunnel skills are off limits';

  if (tool === 'Bash') return checkBash(String(input.command ?? ''), role, env);
  return null;
}

/** The command's simple commands: split on ; && || | and newlines, leading VAR=x / sudo / env / exec dropped. */
export function segments(command) {
  return command
    .split(/\|\||&&|[;|\n&]|\$\(|`|\(|\)/)
    .map((s) => s.trim().split(/\s+/).filter(Boolean))
    .map((w) => {
      while (w.length && (/^\w+=/.test(w[0]) || ['sudo', 'env', 'exec', 'command', 'nohup', 'time', 'xargs', '{', '!'].includes(w[0]))) w.shift();
      return w;
    })
    .filter((w) => w.length);
}

/**
 * The feature branches (factory/feature-*) one simple command names, other than the session's own (FACTORY_BRANCH).
 * Read from its words and from every variable the whole command sets, with quotes and escapes taken out, so a refspec
 * (HEAD:refs/heads/…), another remote, a quoted name or a variable set earlier in the command all count. Another
 * command beside it (gh pr create --base factory/feature-…) does not.
 */
function otherFeatureBranches(words, command, env) {
  const assigned = command.match(/\b\w+=(?:"[^"]*"|'[^']*'|\S*)/g) ?? [];
  const text = [...words, ...assigned].join(' ').replace(/["'\\]/g, '');
  const named = [...text.matchAll(/factory\/feature-[^\s:;&|()`$<>]*/gi)].map((m) => m[0]);
  return named.filter((b) => b !== env.FACTORY_BRANCH);
}

/** git's global options that take the next word as their value (`git -C api push …`: the subcommand is push). */
const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);
/** The git subcommand of one simple command: its first word after git's global options and their values. */
function gitSub(w) {
  for (let i = 1; i < w.length; i += 1) {
    if (GIT_VALUE_OPTS.has(w[i])) i += 1;
    else if (!w[i].startsWith('-')) return w[i];
  }
  return undefined;
}

/** A git push in the command whose own text has a $(…) or `…`: what it pushes, and where, is known only once it runs. */
const GIT_PUSH = /\bgit(\s+(-C|-c|--git-dir|--work-tree|--namespace)\s+("[^"]*"|'[^']*'|\S+)|\s+-\S+)*\s+push\b/;
const substitutedPush = (command) => command.split(/\|\||&&|[;|\n&]/).some((s) => GIT_PUSH.test(s) && /\$\(|`/.test(s));

function checkBash(command, role, env) {
  if (/\bdropdb\b|drop\s+database/i.test(command) && !command.includes(env.FACTORY_MACHINE ?? '\0')) return 'only your machine’s own databases may be dropped';
  // segments() splits at $( and `, which would hide such a push's branch (or the push itself) from the rules below
  if (substitutedPush(command)) return 'spell out the repo and branch you push: no $(…) or `…` in a git push';

  for (const w of segments(command)) {
    const cmd = path.basename(w[0]);
    const rest = w.slice(1).join(' ');
    if (CLOUD_CLIS.has(cmd)) return `${cmd} reaches cloud infrastructure; the factory never deploys or logs into servers`;
    if (HTTP_CLIS.has(cmd) && forbiddenHost(rest, env)) return 'requests go only to your machine’s local stack, never to staging or production';
    if (cmd === 'docker' && /^(rm|rmi|stop|kill|restart|system|volume|network|compose|prune)\b/.test(w[1] ?? '')) return 'the shared Docker containers are not yours to change';

    if (cmd === 'git') {
      const sub = gitSub(w);
      if (role !== 'dev' && ['commit', 'push', 'merge', 'rebase', 'tag'].includes(sub)) return `as ${role} you don't commit or push`;
      if (sub === 'push') {
        // ":branch" deletes the branch, the same as --delete; ":" alone pushes every matching branch, like --mirror
        if (/(^|\s)(-f|--force|--force-with-lease|--mirror|--delete|-d)(\s|=|$)|\s\+\S|(^|\s)["']?:/.test(rest)) return 'no force-push, mirror or branch deletion';
        if (/(^|[\s:/])(main|master)(\s|$)/.test(rest)) return 'never push to main';
        // A feature branch takes phases only through their QA'd pull requests: only the fix session of the plan's own
        // issue (whose branch it is) pushes to it.
        if (otherFeatureBranches(w, command, env).length) return `only the plan's own fix session pushes to a feature branch (factory/feature-*); push your own branch${env.FACTORY_BRANCH ? ` (${env.FACTORY_BRANCH})` : ''} and open a pull request into it`;
      }
    }

    if (cmd === 'gh') {
      const [a = '', b = ''] = w.slice(1).filter((x) => !x.startsWith('-'));
      const sub = `${a} ${b}`;
      if (/^(pr merge|repo (delete|edit|archive|rename)|release|secret|variable|workflow (run|enable|disable)|auth|ssh-key|gpg-key)/.test(sub)) return `gh ${sub.trim()} is for the manager`;
      if (/^(issue (close|delete|edit|comment|lock|transfer)|pr (close|review|comment|ready))/.test(sub)) return 'the factory server posts to issues and PRs; put it in your final report';
      if (a === 'api' && /(-X|--method)[\s=]*["']?(DELETE|PUT|PATCH)/i.test(rest)) return 'no writes through gh api';
      // the API's merges and refs would write to a feature branch past the push rule above
      if (a === 'api' && otherFeatureBranches(w, command, env).length) return 'a feature branch (factory/feature-*) is not yours to change through gh api';
      if (role !== 'dev' && /^pr (create|edit)/.test(sub)) return `as ${role} you don't open or edit pull requests`;
    }
  }
  return null;
}

// As a hook: read the call from stdin, block (exit 2) with the reason on stderr.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  let raw = '';
  process.stdin.on('data', (d) => (raw += d));
  process.stdin.on('end', () => {
    let call = {};
    try {
      call = JSON.parse(raw || '{}');
    } catch {
      process.exit(0);
    }
    const why = check(call);
    if (why) {
      process.stderr.write(`Blocked by the software factory guard: ${why}.`);
      process.exit(2);
    }
    process.exit(0);
  });
}
