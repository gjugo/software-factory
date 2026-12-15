#!/usr/bin/env node
// The factory's safety rules, in one place: a PreToolUse hook every agent session runs before each tool call.
// Exit 2 blocks the call and tells the agent why. Agents otherwise run unattended with every permission.
//
// FACTORY_ROLE (dev | plan | qa | audit | ceo | setup), FACTORY_FORBIDDEN_HOSTS (the project's, one regex per line), FACTORY_SUITES (a repo's folder, a tab and a regex per line), FACTORY_WORKDIR, FACTORY_TMP, FACTORY_OUT (the run's output folder) and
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
/** A variable's regular expressions, one per line. A bad one is skipped. */
function patterns(lines, flags) {
  return String(lines ?? '').split('\n').filter(Boolean).flatMap((h) => {
    try {
      return [new RegExp(h, flags)];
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
  return [CLOUD_HOSTS, ...patterns(env.FACTORY_FORBIDDEN_HOSTS, 'i')].some((re) => re.test(text) || hosts.some((h) => re.test(h)));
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

  // Bash is not the only tool that runs a command line: Monitor does too, and opens WebSockets
  if (typeof input.ws?.url === 'string' && forbiddenHost(input.ws.url, env)) return 'requests go only to your machine’s local stack, never to staging or production';
  if (tool === 'Bash' || (tool !== 'Skill' && typeof input.command === 'string')) {
    const command = String(input.command ?? '');
    return checkBash(command, role, env) ?? checkSuites(command, role, env, call.cwd ?? env.FACTORY_WORKDIR ?? '.');
  }
  return null;
}

/** The command's simple commands: split on ; && || | and newlines, leading VAR=x / sudo / env / exec dropped. */
export function segments(command) {
  return command
    .split(/\|\||&&|[;|\n&]|\$\(|`|\(|\)/)
    .map((s) => s.trim().split(/\s+/).filter(Boolean))
    .map(dropPrefixes)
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

/** Words of the shell's own that come before a command (`do git push …`, `then …`, `! …`, `{ …`, zsh's `noglob …`). */
const RESERVED = ['!', '{', 'do', 'then', 'else', 'elif', 'if', 'while', 'until', 'noglob', 'nocorrect', '-'];
/** Commands that run another command among their words, after options of their own (`env -u X git`, `timeout 60 git`). */
const WRAPPERS = new Set(['sudo', 'doas', 'env', 'exec', 'command', 'builtin', 'nohup', 'time', 'xargs', 'nice', 'timeout', 'stdbuf', 'ionice', 'caffeinate', 'arch', 'find', 'watch', 'script', 'flock', 'unbuffer', 'chronic', 'parallel']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
/** The commands the rules below look at: a wrapper's options end at the first of them. */
const RULED = new Set(['git', 'gh', 'eval', 'docker', ...SHELLS, ...CLOUD_CLIS, ...HTTP_CLIS]);
/** A simple command's words from the command it runs on: leading VAR=x, reserved words and wrappers dropped. */
function dropPrefixes(w) {
  for (;;) {
    if (/^\w+=/.test(w[0] ?? '') || RESERVED.includes(w[0])) w.shift();
    else if (w[0] === 'function') w.splice(0, 2); // function f { git push …
    else if (w[0] === 'command' && /^-[vV]$/.test(w[1] ?? '')) return []; // command -v ssh only looks it up
    else if (WRAPPERS.has(path.basename(w[0] ?? ''))) {
      w.shift();
      const k = w.findIndex((x) => RULED.has(path.basename(x)));
      if (k < 0) return w;
      w.splice(0, k);
    } else return w;
  }
}

/** Where the $(…), ${…}, <(…), >(…) or `…` that opens at text[i] ends: the index of its closing character. */
function substEnd(text, i) {
  if (text[i] === '`') {
    for (let j = i + 1; j < text.length; j += 1) {
      if (text[j] === '\\') j += 1;
      else if (text[j] === '`') return j;
    }
    return text.length - 1;
  }
  const [open, close] = text[i + 1] === '{' ? ['{', '}'] : ['(', ')'];
  let depth = 0;
  let quote = null;
  const docs = []; // a quote in a comment or a here-document's body (don't, it's) opens nothing
  for (let j = i + 1; j < text.length; j += 1) {
    const c = text[j];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"') j += 1;
    } else if (c === '\\') j += 1;
    else if (c === "'" || c === '"') quote = c;
    else if (open === '(' && c === '#' && /[\s;&|()]/.test(text[j - 1])) j = lineEnd(text, j) - 1;
    else if (open === '(' && text.startsWith('<<', j) && text[j + 2] !== '<' && /^<<(-?)[ \t]*\\?(['"]?)([\w.-]+)\2/.test(text.slice(j))) {
      const m = /^<<(-?)[ \t]*\\?(['"]?)([\w.-]+)\2/.exec(text.slice(j));
      docs.push({ delim: m[3], tabs: m[1] === '-' });
      j += m[0].length - 1;
    } else if (c === '\n' && docs.length) j = heredocBodies(text, j, docs.splice(0))[1] - 1;
    else if (c === open) depth += 1;
    else if (c === close && (depth -= 1) === 0) return j;
  }
  return text.length - 1;
}

/** The index of the newline that ends the line text[i] is on, or text's length. */
const lineEnd = (text, i) => (text.includes('\n', i) ? text.indexOf('\n', i) : text.length);

/** The bodies of the here-documents `docs` that start after the newline at text[i], and the index just past them. */
function heredocBodies(text, i, docs) {
  const bodies = [];
  let j = i + 1;
  for (const h of docs) {
    let body = '';
    while (j < text.length) {
      const e = lineEnd(text, j);
      const line = text.slice(j, e);
      j = e + 1;
      if ((h.tabs ? line.replace(/^\t+/, '') : line) === h.delim) break;
      body += `${line}\n`;
    }
    bodies.push(body);
  }
  return [bodies, j];
}

const ESCAPES = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
/** A $'…' string (its opening quote at text[i]) as the shell decodes it, so $'\x67it' reads as git: [text, closing index]. */
function ansiC(text, i) {
  let out = '';
  for (let j = i + 1; j < text.length; j += 1) {
    if (text[j] === "'") return [out, j];
    if (text[j] !== '\\' || j + 1 >= text.length) {
      out += text[j];
      continue;
    }
    const e = /^(x[\da-fA-F]{1,2}|u[\da-fA-F]{1,4}|U[\da-fA-F]{1,8}|[0-7]{1,3}|c.|.)/s.exec(text.slice(j + 1))[0];
    j += e.length;
    const code = /^[xuU]/.test(e) ? parseInt(e.slice(1), 16) : /^[0-7]/.test(e) ? parseInt(e, 8) : e[0] === 'c' && e.length > 1 ? e.charCodeAt(1) & 31 : null;
    out += code === null ? (ESCAPES[e] ?? e) : code <= 0x10ffff ? String.fromCodePoint(code) : '';
  }
  return [out, text.length - 1];
}

/**
 * The simple commands of a command line as the shell reads them, each as its words: split at unquoted ; & | && || ( )
 * and newlines, quotes and backslashes taken out (`"push"`, `pu\sh`, $'push' and `-C "my dir"` read as push and as one
 * word), a backslash-newline joining its lines, and redirections (2>&1, &> log, > "a log", << EOF) left out. A
 * here-document's body is read as command lines of its own. A $(…), ${…} or `…` stays in its word, unexpanded.
 * live: only what the shell runs, for a rule that must not refuse a mere mention (a pull request's text): a comment is
 * left out, and a here-document's body unless a shell reads it; the commands in a $(…), <(…) or `…` are added.
 */
export function shellCommands(text, live = false) {
  const cmds = [];
  let words = [];
  let cur = '';
  let word = false; // a word has started (an empty "" is a word too)
  let target = null; // the word being read is a redirection's target ('>'), or a here-document's delimiter ('<<', '<<-')
  let quote = false; // inside "…"
  const heredocs = []; // here-documents whose bodies start on the next line
  const endWord = () => {
    if (word && target?.startsWith('<<')) heredocs.push({ delim: cur, tabs: target === '<<-' });
    else if (word && !target) words.push(cur);
    cur = '';
    word = false;
    target = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) cmds.push(words);
    words = [];
  };
  const substitution = (c, next) => (c === '$' && (next === '(' || next === '{')) || c === '`';
  const readInside = (i, j) => {
    if (live && text[i] === '`') cmds.push(...shellCommands(text.slice(i + 1, j), live));
    else if (live && text[i + 1] === '(') cmds.push(...shellCommands(text.slice(i + 2, j), live));
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    const next = text[i + 1] ?? '';
    if (c === '\\' && next === '\n') i += 1; // a line continuation: the shell joins the lines
    else if (quote) {
      if (c === '"') quote = false;
      else if (c === '\\' && next && '$`"\\'.includes(next)) cur += text[(i += 1)];
      else if (substitution(c, next)) {
        const j = substEnd(text, i);
        cur += text.slice(i, j + 1);
        readInside(i, j);
        i = j;
      } else cur += c;
    } else if (c === "'") {
      const j = text.indexOf("'", i + 1);
      const end = j < 0 ? text.length : j;
      cur += text.slice(i + 1, end);
      i = end;
      word = true;
    } else if (c === '"' || (c === '$' && next === '"')) {
      if (c === '$') i += 1;
      quote = true;
      word = true;
    } else if (c === '$' && next === "'") {
      const [s, j] = ansiC(text, i + 1);
      cur += s;
      i = j;
      word = true;
    } else if (c === '\\') {
      cur += next ? text[(i += 1)] : c;
      word = true;
    } else if (substitution(c, next) || ((c === '<' || c === '>') && next === '(')) {
      const j = substEnd(text, i);
      cur += text.slice(i, j + 1);
      readInside(i, j);
      i = j;
      word = true;
    } else if (c === '<' || c === '>' || (c === '&' && next === '>')) {
      // a redirection and its target are not words of the command; an fd number before it goes too
      if (word && !target && /^\d+$/.test(cur)) word = false;
      endWord();
      const here = text.startsWith('<<', i) && text[i + 2] !== '<';
      let j = i + 1;
      while (j < text.length && '<>&|'.includes(text[j])) j += 1;
      const tabs = here && text[j] === '-';
      if (tabs) j += 1;
      while (text[j] === ' ' || text[j] === '\t') j += 1;
      i = j - 1;
      target = here ? (tabs ? '<<-' : '<<') : '>';
    } else if (c === '\n' || ';&|()'.includes(c)) {
      endCommand();
      if (c !== '\n' || !heredocs.length) continue;
      const [bodies, j] = heredocBodies(text, i, heredocs.splice(0));
      const run = !live || cmds.at(-1)?.some((x) => SHELLS.has(path.basename(x)));
      if (run) for (const body of bodies) cmds.push(...shellCommands(body, live));
      i = j - 1;
    } else if (c === '#' && !word && !target) {
      // a comment: read as a line of its own, so a quote in it (it's) hides nothing after it, and its words join no
      // command (a shell that took # literally would still run what the guard checked)
      endCommand();
      const e = lineEnd(text, i);
      if (!live) cmds.push(...shellCommands(text.slice(i + 1, e)));
      i = e - 1;
    } else if (c === ' ' || c === '\t') endWord();
    else {
      cur += c;
      word = true;
    }
  }
  endCommand();
  return cmds;
}

/**
 * The simple commands of `command` as shell words: as the shell splits them, and (from segments) those inside a $(…)
 * or `…` too, so a command is seen both whole and when it hides in a substitution.
 */
const commands = (command) => [...shellCommands(command), ...segments(command).flatMap((w) => shellCommands(w.join(' ')))].map(dropPrefixes).filter((w) => w.length);

/** git's global options that take the next word as their value (`git -C api push …`: the subcommand is push). */
const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path', '--attr-source']);
/** git config that renames a command (alias.p=push) or remaps what a push names (remote.origin.push=own:main). */
const GIT_REMAPS = /^(alias\.|include(if)?\.|remote\..+\.(push|mirror)(=|$))/i;
/** Where the git subcommand is among a git command's words: its first after git's global options and their values. */
function gitSubAt(w) {
  for (let i = 1; i < w.length; i += 1) {
    if (GIT_VALUE_OPTS.has(w[i])) i += 1;
    else if (!w[i].startsWith('-')) return i;
  }
  return -1;
}

/** Long options of git push that force, mirror or delete; git takes any unambiguous prefix of one (--forc). */
const PUSH_DANGER = ['force', 'force-with-lease', 'force-if-includes', 'mirror', 'delete', 'prune'];
const SUBSTITUTED = /\$|`/;

/** git push options that take the next word as their value (`-o ci.skip`, `--repo origin`). */
const PUSH_VALUE_OPTS = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
/** A git push's remote and refspecs: its words that are not options or their values. */
function pushPositionals(args) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    if (PUSH_VALUE_OPTS.has(args[i])) i += 1;
    else if (!args[i].startsWith('-')) out.push(args[i]);
  }
  return out;
}

/** The rules for one git command (shell words): who commits and pushes, and what a push may name. */
function checkGit(w, command, role, env) {
  const at = gitSubAt(w);
  if (at < 0) return null;
  const sub = w[at];
  if (SUBSTITUTED.test(sub)) return 'spell out the git subcommand: no $(…), `…` or variable in its place';
  // config that renames a command or remaps a push would carry it past the rules below, whatever the subcommand reads
  const remap = 'no git config that renames a command or remaps a push (alias.*, include.*, remote.*.push or .mirror)';
  for (let i = 1; i < at; i += 1) {
    const value = ['-c', '--config-env'].includes(w[i]) ? w[i + 1] ?? '' : w[i].startsWith('--config-env=') ? w[i].slice(13) : null;
    if (value !== null && (GIT_REMAPS.test(value) || SUBSTITUTED.test(value.split('=')[0]))) return remap;
  }
  if (/\bGIT_CONFIG(_PARAMETERS|_COUNT|_KEY_\w+|_VALUE_\w+|_GLOBAL|_SYSTEM)?=/.test(command)) return `${remap}, nor git config from the environment (GIT_CONFIG_*)`;
  if (sub === 'config' && w.slice(at + 1).some((a) => GIT_REMAPS.test(a))) return remap;
  if (sub === 'remote' && w.slice(at + 1).some((a) => a.startsWith('--mirror'))) return remap;
  if (role !== 'dev' && ['commit', 'push', 'merge', 'rebase', 'tag'].includes(sub)) return `as ${role} you don't commit or push`;
  if (sub !== 'push') return null;
  const args = w.slice(at + 1);
  // what it pushes, and where, is known only once it runs
  if (args.some((a) => SUBSTITUTED.test(a))) return 'spell out the remote and branch you push: no $(…), `…` or variable in a git push';
  for (const a of args) {
    const long = a.startsWith('--') ? a.slice(2).split('=')[0] : null;
    // +ref forces; ":branch" deletes the branch, the same as --delete; ":" alone pushes every matching branch, like --mirror
    if ((long && PUSH_DANGER.some((d) => d.startsWith(long))) || (!long && /^-[a-zA-Z]*[fd]/.test(a)) || /^[+:]/.test(a)) return 'no force-push, mirror or branch deletion';
    if (/(^|[:/])(main|master)$/.test(a)) return 'never push to main';
  }
  // A session with a branch of its own (FACTORY_BRANCH) pushes that branch and nothing else, named on the line: a bare
  // push, HEAD or a glob would push whatever the checkout tracks (a local copy of a feature branch included).
  const own = env.FACTORY_BRANCH;
  if (own) {
    const [, ...specs] = pushPositionals(args);
    const dst = (spec) => spec.slice(spec.lastIndexOf(':') + 1).replace(/^refs\/heads\//, '');
    if (args.some((a) => /^--(all|branches|tags|follow-tags)$/.test(a)) || !specs.length || specs.some((x) => dst(x) !== own)) return `push only your own branch, by name: git push origin ${own}`;
  }
  // A feature branch takes phases only through their QA'd pull requests: only the fix session of the plan's own
  // issue (whose branch it is) pushes to it.
  if (otherFeatureBranches(w, command, env).length) return `only the plan's own fix session pushes to a feature branch (factory/feature-*); push your own branch${env.FACTORY_BRANCH ? ` (${env.FACTORY_BRANCH})` : ''} and open a pull request into it`;
  return null;
}

const DOCKER_CHANGES = /^(rm|rmi|remove|stop|kill|restart|pause|unpause|rename|update|system|volume|network|compose|prune)$/;
/**
 * A docker command's words up to its subcommand, past the global options and the long form's noun (docker container rm):
 * the last one is what it does.
 */
function dockerWords(w) {
  let i = 1;
  while (w[i]?.startsWith('-')) i += /^(-H|-c|-l|--host|--context|--config|--log-level|--tlscacert|--tlscert|--tlskey)$/.test(w[i]) ? 2 : 1;
  if (/^(container|image|builder|buildx)$/.test(w[i] ?? '')) i += 1;
  return w.slice(1, i + 1);
}

/** A word before the command that another one runs: an option, a duration, VAR=x, a wrapper, a shell, the E2E lock. */
const leadsIn = (x) => /^-|^[\d.]+[smhd]?$|^\w+=/.test(x) || [WRAPPERS, SHELLS].some((s) => s.has(path.basename(x))) || path.basename(x) === 'e2e.sh';

/**
 * Whether a simple command (shell words) runs a whole suite the factory runs itself (FACTORY_SUITES). The pattern has to
 * match from the command's own name, after what runs it (`timeout 600 ./mvnw test`, `bash mvnw test`, `e2e.sh pnpm
 * test:e2e`): a command that only names one (a commit message, grep, echo) runs nothing.
 */
function runsSuite(w, suites) {
  let k = 0;
  while (k < w.length - 1 && leadsIn(w[k])) k += 1;
  const text = w.slice(k).join(' ');
  const name = text.split(/\s/)[0].length;
  return suites.some((re) => {
    const at = text.search(re);
    return at >= 0 && at < name;
  });
}

/** The command line a simple command hands to another shell (sh -c, bash -lc, eval), if it does. */
function handedOn(w) {
  const cmd = path.basename(w[0]);
  if (cmd === 'eval') return w.slice(1).join(' ');
  const flag = SHELLS.has(cmd) ? w.findIndex((x, n) => n > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(x)) : -1;
  return flag > 0 ? w.slice(flag + 1).find((x) => !x.startsWith('-')) : undefined;
}

/** Where `cd` (w: its words) goes from `dir`; null when only the shell can tell. */
function cdTo(w, dir, env) {
  const to = (w.slice(1).find((x) => !/^-./.test(x)) ?? '~').replace(/^~(?=\/|$)/, os.homedir()).replace(/\$\{?(\w+)\}?/g, (m, v) => env[v] ?? m);
  return to === '-' || SUBSTITUTED.test(to) || (dir === null && !path.isAbsolute(to)) ? null : path.resolve(dir ?? '/', to);
}

/** The patterns of the suites the factory runs in `dir`'s repo (the innermost one); all of them when that isn't known. */
function suitesIn(dir, env) {
  const rows = String(env.FACTORY_SUITES ?? '').split('\n').filter(Boolean).map((l) => {
    const tab = l.indexOf('\t');
    return { repo: tab < 0 ? null : path.resolve(env.FACTORY_WORKDIR ?? '.', l.slice(0, tab)), re: l.slice(tab + 1) };
  });
  const holds = (repo) => repo && dir && (dir === repo || dir.startsWith(`${repo}${path.sep}`));
  const repo = rows.map((r) => r.repo).filter(holds).sort((a, b) => b.length - a.length)[0];
  return patterns(rows.filter((r) => !repo || !r.repo || r.repo === repo).map((r) => r.re).join('\n'));
}

/** The whole suites the factory runs itself (FACTORY_SUITES) are not for the developer and QA, in the repos it runs them in. */
function checkSuites(command, role, env, cwd) {
  if (!env.FACTORY_SUITES || !['dev', 'qa'].includes(role)) return null;
  let dir = cwd;
  for (const words of shellCommands(command, true)) {
    const w = dropPrefixes(words);
    if (path.basename(w[0] ?? '') === 'e2e.sh') w.shift();
    if (!w.length) continue;
    if (w[0] === 'cd' || w[0] === 'pushd') dir = cdTo(w, dir, env);
    const inner = handedOn(w);
    if (inner ? checkSuites(inner, role, env, dir) : runsSuite(w, suitesIn(dir, env))) return 'the factory runs the whole suites itself, on the pushed commit: run only the tests related to the change, by name';
  }
  return null;
}

function checkBash(command, role, env) {
  if (/\bdropdb\b|drop\s+database/i.test(command) && !command.includes(env.FACTORY_MACHINE ?? '\0')) return 'only your machine’s own databases may be dropped';

  const cmds = commands(command);
  for (const w of cmds) {
    const cmd = path.basename(w[0]);
    // git's own programs (git-push in `git --exec-path`) are git and their subcommand under one name
    const own = /^git-([a-z][\w-]*)$/.exec(cmd);
    if (cmd === 'git' || own) {
      const why = checkGit(own ? ['git', own[1], ...w.slice(1)] : w, command, role, env);
      if (why) return why;
    }
    // a command named by a substitution or variable ($G push, $(which git) push) is whatever it expands to
    if (SUBSTITUTED.test(w[0]) && w.includes('push')) return 'spell out git: no $(…), `…` or variable in its place';
    // a command line handed to another shell (sh -c, bash -lc, eval) is checked as one
    const inner = handedOn(w);
    if (inner) {
      const why = checkBash(inner, role, env);
      if (why) return why;
    }
  }

  for (const w of cmds) {
    const cmd = path.basename(w[0]);
    // also docker named by a variable ($D rm); a script in a folder named by one ("$ROOT/dev.sh" stop) is no docker
    if (cmd === 'docker' || SUBSTITUTED.test(cmd)) {
      const words = dockerWords(w);
      if (DOCKER_CHANGES.test(words.at(-1) ?? '')) return 'the Docker containers are the factory’s and the manager’s, not yours to change';
      if (cmd === 'docker' && words.some((x) => SUBSTITUTED.test(x))) return 'spell out docker’s subcommand and options: no $(…), `…` or variable in their place';
    }
    const rest = w.slice(1).join(' ');
    if (CLOUD_CLIS.has(cmd)) return `${cmd} reaches cloud infrastructure; the factory never deploys or logs into servers`;
    if (HTTP_CLIS.has(cmd) && forbiddenHost(rest, env)) return 'requests go only to your machine’s local stack, never to staging or production';
    if (cmd === 'gh') {
      const [a = '', b = ''] = w.slice(1).filter((x) => !x.startsWith('-'));
      const sub = `${a} ${b}`;
      // an alias or extension would run a gh call or shell line (gh alias set --shell) these rules never see
      if (/^(pr merge|repo (delete|edit|archive|rename)|release|secret|variable|workflow (run|enable|disable)|auth|ssh-key|gpg-key|alias (set|import)|extension install)/.test(sub)) return `gh ${sub.trim()} is for the manager`;
      if (/^(issue (close|delete|edit|comment|lock|transfer)|pr (close|review|comment|ready))/.test(sub)) return 'the factory server posts to issues and PRs; put it in your final report';
      if (a === 'api' && /(-X|--method)[\s=]*["']?(DELETE|PUT|PATCH)/i.test(rest)) return 'no writes through gh api';
      // the API's merges, refs and renames would write to a branch past the push rules (a body from --input or @file
      // names none), and so would a GraphQL mutation (mergeBranch, createCommitOnBranch, updateRef) or a query read from a file
      const branchWrite = w.some((x) => /(^|\/)(merges|merge-upstream|git\/refs|pulls\/\d+\/merge|branches\/.+\/rename)(\/|\?|$)/.test(x.replace(/["']/g, '')));
      const mutation = w.some((x) => /^\/?graphql$/.test(x)) && /\bmutation\b|=@|--input|\$\(|`/.test(rest);
      if (a === 'api' && (branchWrite || mutation)) return 'branches change through your pushes and pull requests, never through gh api';
      // gh POSTs once a field is given, unless told GET: a write like the methods above (a workflow run, a release, a
      // comment, a review), refused as the gh commands for them are. A GraphQL query is checked above.
      const method = /(?:^|\s)(?:-X|--method)[\s=]*([a-z]+)/i.exec(rest)?.[1]?.toUpperCase();
      const fields = w.some((x) => /^(-[fF]|--raw-field|--field|--input)(=|$)|^-[fF]./.test(x));
      if (a === 'api' && !w.some((x) => /^\/?graphql$/.test(x)) && (method ? !['GET', 'HEAD'].includes(method) : fields)) return 'no writes through gh api';
      // and a feature branch named in any other call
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
    let why;
    try {
      why = check(call);
    } catch (err) {
      // a crash would exit 1, which Claude Code reads as "go ahead": the guard fails closed instead
      why = `it could not read this call (${err.message}); write it more simply`;
    }
    if (why) {
      process.stderr.write(`Blocked by the software factory guard: ${why}.`);
      process.exit(2);
    }
    process.exit(0);
  });
}
