// One Claude Code session in a real terminal, as in the original factory: the interactive `claude` runs in a
// pseudo-terminal, a headless xterm mirrors its screen (so a browser that opens it late sees the same screen and
// scrollback), and what you type in the dashboard goes to it. Claude Code reports what it does through HTTP hooks
// (settings.json, see hookSettings): each tool call, each finished turn with its text, failures, and through its status
// line the session's cost. Those reports feed the session's activity log and the "doing now" line of its issue.
//
// A session is over when Claude Code ends a turn and stays idle: a few seconds normally, longer if you have been typing
// in its terminal (you may be talking to it). Then its CLI is closed and the factory carries on with the turn's text.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pty from '@lydell/node-pty';
import xtermHeadless from '@xterm/headless';
import xtermSerialize from '@xterm/addon-serialize';
import { modelArgs, modelLabel } from './models.mjs';
import { SHELL_RULE } from './prompts.mjs';
import { oneLine, readReport } from './util.mjs';

const { Terminal } = xtermHeadless;
const { SerializeAddon } = xtermSerialize;

const TERM_COLS = 120;
const TERM_ROWS = 34;
const SCROLLBACK = 5000;
/** After a turn ends, the CLI may still pick up a message typed meanwhile: only this much idle means it's done. */
const FINISH_GRACE_MS = 3000;
/** You typed in the terminal this recently: the session waits for you instead of ending after its turn. */
const TALKING_MS = 3 * 60_000;
/** Starting up: how long before saying the CLI seems to be waiting on something. */
const BOOT_MS = 60_000;
// How many times a turn whose JSON report doesn't parse is sent back to fix it, before the session may end without one.
const REPORT_BOUNCES = 2;
const HOOK_EVENTS = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'StopFailure', 'Notification', 'PermissionRequest'];
const TRUST_PROMPT = /Quick safety check|Do you trust the (files|contents) (in|of) this|trust this folder/i;
/** Tools that would wait for an answer nobody may be there to give. */
const DISALLOWED_ALWAYS = ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'];

// ---------- the activity log ----------

const KEEP_LINES = 3000;

/** A session's activity (from its hooks): kept in memory for viewers that open it late, appended to its log file, pushed to listeners. */
export class RunLog {
  constructor(file, redact) {
    this.lines = [];
    this.listeners = new Set();
    this.redact = redact;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.out = fs.createWriteStream(file, { flags: 'a' });
    // a full disk: without a listener the error would end the factory, for the sake of a log
    this.out.once('error', (err) => console.warn(`could not write ${file}: ${err.message}`)).on('error', () => undefined);
  }
  push(kind, text) {
    for (const t of this.redact(String(text)).replace(/\r/g, '').split('\n')) {
      const line = { k: kind, t, at: Date.now() };
      this.lines.push(line);
      if (this.lines.length > KEEP_LINES) this.lines.shift();
      this.out.write(`${t}\n`);
      for (const fn of this.listeners) fn(line);
    }
  }
  /** Raw output, in whatever pieces it comes: kept line by line, so a secret cut in two by a piece is still taken out. */
  write(text) {
    const lines = ((this.rest ?? '') + text).split('\n');
    this.rest = lines.pop();
    if (lines.length) this.push('out', lines.join('\n'));
  }
  close() {
    if (this.rest) this.push('out', this.rest);
    this.rest = '';
    this.out.end();
  }
}

// ---------- the terminal a browser watches ----------

/** An agent's screen: everything its CLI printed, mirrored, and the viewers (SSE responses) watching it live. */
export class AgentTerminal {
  /** redact: what the server's logs use, so a test password or the LAN token printed by a tool never reaches a viewer. */
  constructor(redact = (s) => s) {
    this.redact = redact;
    this.cols = TERM_COLS;
    this.rows = TERM_ROWS;
    this.term = new Terminal({ cols: this.cols, rows: this.rows, scrollback: SCROLLBACK, allowProposedApi: true });
    this.ser = new SerializeAddon();
    this.term.loadAddon(this.ser);
    this.viewers = new Set();
    this.sink = null; // { write(data), resize(cols, rows) } while a CLI runs in it
    this.inputAt = 0; // when you last typed in it
  }

  write(data) {
    if (!data || this.freezing) return;
    data = this.redact(data);
    this.term.write(data);
    this.send({ d: data });
  }

  /** A dim line from the factory itself. */
  note(text) {
    this.write(`\r\n\x1b[2m${text}\x1b[0m\r\n`);
  }

  /** The screen as it is now, scrollback included, as the escape sequences that redraw it. */
  snapshot() {
    if (this.frozen != null) return Promise.resolve(this.frozen);
    return new Promise((resolve) => this.term.write('', () => resolve(this.ser.serialize({ scrollback: SCROLLBACK }))));
  }

  /** Something typed in the dashboard: to the CLI. False when no CLI runs in it any more. */
  input(data) {
    if (!this.sink || typeof data !== 'string' || !data) return false;
    // A viewer's xterm answers the CLI's queries and reports focus on its own: only what's left after those is you typing.
    if (data.replace(TERMINAL_REPORT, '')) this.inputAt = Date.now();
    this.sink.write(data);
    return true;
  }

  /** A viewer's terminal size: the CLI follows it, and so do the other viewers. */
  resize(cols, rows) {
    const c = clamp(cols, 20, 400, this.cols);
    const r = clamp(rows, 5, 200, this.rows);
    if ((c === this.cols && r === this.rows) || this.freezing) return;
    this.cols = c;
    this.rows = r;
    this.term.resize(c, r);
    this.sink?.resize(c, r);
    this.send({ size: [c, r] });
  }

  get live() {
    return !!this.sink;
  }

  /** Lines of the visible screen, as text (to spot a question the CLI is waiting on). */
  screen() {
    const b = this.term.buffer.active;
    const out = [];
    for (let i = 0; i < this.rows; i++) out.push(b.getLine(b.viewportY + i)?.translateToString(true) ?? '');
    return out.join('\n');
  }

  /** A viewer opens it: the screen so far, then live output, until it closes. */
  async attach(res, req) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    let closed = false;
    let ping = null;
    req.on('close', () => {
      closed = true;
      clearInterval(ping);
      this.viewers.delete(res);
    });
    const snap = await this.snapshot();
    if (closed) return; // gone while the screen was being serialized
    res.write(`event: snap\ndata: ${JSON.stringify({ d: snap, size: [this.cols, this.rows], live: this.live })}\n\n`);
    this.viewers.add(res);
    ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  }

  send(msg) {
    if (!this.viewers.size) return;
    const line = `data: ${JSON.stringify(msg)}\n\n`;
    for (const v of this.viewers) v.write(line);
  }

  /**
   * The session is over: viewers keep the screen as it is now but can't type any more, and later output (Claude Code
   * clearing its screen as it exits) is ignored. The screen is kept as its serialized text and the mirror freed, so a
   * finished session's terminal stays readable while the server keeps the run. Safe to call again.
   */
  async ended(lastNote) {
    if (this.freezing) return;
    if (lastNote) this.note(lastNote);
    this.freezing = true;
    this.sink = null;
    this.send({ live: false });
    this.frozen = await this.snapshot();
    this.term.dispose();
  }
}

/** Escape sequences a terminal sends by itself: CSI replies and focus/mouse reports, OSC and DCS replies. */
const TERMINAL_REPORT = /\x1b\[[\d;?<>=]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\/g;

const clamp = (n, lo, hi, dflt) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dflt;
};

// ---------- hooks: Claude Code calling back ----------

const routes = new Map(); // token → hook(body) → answer

/** A hook or status line call from a session (POST /api/hooks/:token). The answer is the hook's output. */
export function handleHook(token, body) {
  const fn = routes.get(token);
  if (!fn || !body || typeof body !== 'object' || Array.isArray(body)) return {};
  try {
    return fn(body) ?? {};
  } catch (err) {
    console.warn(`hook failed: ${err.message}`);
    return {};
  }
}

/** The settings.json a session runs with: the factory's guard first, then every event reported to the factory. */
export function hookSettings({ hookUrl, guardCommand, statuslineCommand }) {
  const http = { type: 'http', url: hookUrl, timeout: 30 };
  const hooks = Object.fromEntries(HOOK_EVENTS.map((e) => [e, [{ hooks: [http] }]]));
  hooks.PreToolUse = [{ matcher: '*', hooks: [{ type: 'command', command: guardCommand, timeout: 30 }, http] }];
  // The hook's "allow" is how calls are approved; these rules approve them too, so a hook call that fails or times out
  // (the factory restarting) can't leave the agent stuck on a permission question. The guard's block still wins.
  const permissions = { allow: ['Bash', 'Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Skill', 'Task', 'Agent', 'TodoWrite', 'mcp__playwright'] };
  return { hooks, permissions, statusLine: { type: 'command', command: statuslineCommand, padding: 0 } };
}

// ---------- the session ----------

/**
 * A clean session on your Claude subscription: no API keys (they'd switch billing to the API) and nothing inherited
 * from the Claude Code session that started the factory. The classic renderer, whatever `tui` your settings name (the
 * session reads them through CLAUDE_CONFIG_DIR): fullscreen runs on the alternate screen, which has no scrollback, so
 * the dashboard could never scroll back past one screen. The env var wins over every settings file. A null in `extra`
 * takes that variable out (a key only another role may have).
 */
export function sessionEnv(base, extra) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (/^(ANTHROPIC_|CLAUDE)/i.test(k) && k !== 'CLAUDE_CONFIG_DIR') continue;
    if (/^(NO_COLOR|FORCE_COLOR|TERM_PROGRAM|TERM_PROGRAM_VERSION)$/.test(k)) continue;
    env[k] = v;
  }
  Object.assign(env, { TERM: 'xterm-256color', COLORTERM: 'truecolor' }, extra, {
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: '1',
  });
  for (const [k, v] of Object.entries(env)) if (v == null) delete env[k]; // extra's null: this session must not have it
  return env;
}

/**
 * Starts a session. opts: { claude, cwd, env, prompt, systemFile, settingsFile, mcpFile, sessionId | resume, model, effort,
 * fallback (models.mjs → sessionModel), disallowedTools, timeoutMs, log, terminal, token, onActivity(now | null), talkingMs, endOnReport }. endOnReport: a talk
 * ends as soon as a turn ends with its JSON report, instead of waiting talkingMs for another message. talkingMs: a session opened for
 * you to talk to (a plan discussion) waits that long for your first message, and that long after each one. The settings file must report to
 * /api/hooks/<token> (hookSettings). Without sessionId or resume it makes a new session id. Returns { kill(reason),
 * done: Promise<result>, pid, sessionId } where result is { ok, text, sessionId, costUsd, turns, error }.
 */
export function startSession(opts) {
  const { log, terminal: term } = opts;
  const sessionId = opts.resume ?? opts.sessionId ?? crypto.randomUUID();
  const args = [
    ...(opts.resume ? ['--resume', opts.resume] : ['--session-id', sessionId]),
    '--append-system-prompt-file', opts.systemFile,
    '--settings', opts.settingsFile,
    '--strict-mcp-config',
    ...(opts.mcpFile ? ['--mcp-config', opts.mcpFile] : []),
    ...modelArgs(opts),
    // The factory's PreToolUse hook approves each call the guard lets through, and refuses what would still ask.
    '--permission-mode', 'acceptEdits',
    '--disallowedTools', ...DISALLOWED_ALWAYS, ...(opts.disallowedTools ?? []),
    '--', opts.prompt,
  ];

  const env = sessionEnv(process.env, opts.env);

  let result = { ok: false, text: '', sessionId, costUsd: 0, turns: 0, error: '' };
  let done = false;
  let begun = false; // the CLI took its prompt
  let stoppedAt = 0; // its last turn ended then (0: working)
  let failure = '';
  let reportText = ''; // the last turn that ended with a JSON report: talking to the agent afterwards doesn't lose it
  let turnReported = false; // the last turn ended with a report (endOnReport: the talk is over)
  let officePrompt = true; // the first prompt is the factory's; later ones are yours
  const nudged = new Set();
  let bounces = 0; // turns sent back for a report that doesn't parse
  let trustKeys = 0;
  let trustedAt = 0;
  let resolveDone;
  const doneP = new Promise((r) => (resolveDone = r));

  const talkingMs = opts.talkingMs ?? TALKING_MS;
  if (opts.talkingMs) term.inputAt = Date.now(); // you were asked to come and type: the wait starts now
  const now = (v) => opts.onActivity?.(v ? { ...v, at: Date.now() } : null);
  const working = () => {
    begun = true;
    stoppedAt = 0;
    failure = ''; // a turn that failed and was carried on (you typed "continue") no longer decides the outcome
    nudged.delete('talking'); // the next idle wait for you is announced again
  };
  const summary = () => log.push(result.ok ? 'system' : 'error', `■ ${result.ok ? 'done' : `ended: ${result.error}`} · ${result.turns} tool calls · $${result.costUsd.toFixed(2)}`);

  const starting = `── ${opts.resume ? 'resuming' : 'starting'} Claude Code (${modelLabel(opts)}) in ${opts.cwd}`;
  term.note(starting);
  log.push('system', starting);

  let p;
  try {
    p = pty.spawn(opts.claude, args, { name: 'xterm-256color', cols: term.cols, rows: term.rows, cwd: opts.cwd, env });
  } catch (err) {
    log.push('error', `could not start ${opts.claude}: ${err.message}`);
    term.ended();
    return { kill() {}, done: Promise.resolve({ ...result, error: err.message }), pid: null };
  }
  const quietly = (fn) => {
    try {
      fn();
    } catch {
      // the CLI is gone; its exit is on the way
    }
  };
  term.sink = { write: (d) => quietly(() => p.write(d)), resize: (c, r) => quietly(() => p.resize(c, r)) };
  p.onData((d) => term.write(d));
  now({ text: 'Starting Claude Code' });

  const hook = (b) => {
    const event = String(b.hook_event_name ?? '');
    // A question the hook's "allow" can't answer (no mode can: Claude Code refuses shell it can't parse, even under
    // bypassPermissions). Nobody is there to answer it, so it is refused with a way round, the agent's or a subagent's.
    if (event === 'PermissionRequest') {
      const name = String(b.tool_name ?? '');
      // Someone typed in the terminal lately (a plan discussion, the manager stepping in): they can answer it there.
      if (Date.now() - term.inputAt < talkingMs) {
        log.push('error', `⚠ permission question for you in the terminal: ${describeTool(name, b.tool_input ?? {}, opts.cwd)}`);
        return {};
      }
      log.push('error', `⚠ refused a permission question${b.agent_id ? ' (a subagent’s)' : ''}: ${describeTool(name, b.tool_input ?? {}, opts.cwd)}`);
      return refusal(name);
    }
    if (b.agent_id) return event === 'PreToolUse' ? allow : {}; // a subagent's: approved, kept off the log
    if (typeof b.session_id === 'string' && b.session_id) result.sessionId = b.session_id;
    switch (event) {
      case 'PreToolUse': {
        working();
        const name = String(b.tool_name ?? '');
        const text = describeTool(name, b.tool_input ?? {}, opts.cwd);
        result.turns += 1;
        log.push('tool', `⏺ ${text}`);
        now({ tool: name, text });
        return allow;
      }
      case 'PostToolUse':
      case 'PostToolUseFailure': {
        const out = event === 'PostToolUseFailure' ? String(b.error ?? 'failed') : toolText(b.tool_response);
        const first = out.match(/^.*\S.*$/m)?.[0] ?? '(no output)';
        const more = (out.match(/^.*\S.*$/gm)?.length ?? 1) - 1;
        log.push(event === 'PostToolUseFailure' ? 'error' : 'result', `  ⎿ ${oneLine(first, 160)}${more > 0 ? `  (+${more} lines)` : ''}`);
        now({ text: 'Thinking' });
        return {};
      }
      case 'UserPromptSubmit': {
        working();
        if (!officePrompt) log.push('manager', `▶ you, in the terminal: ${oneLine(String(b.prompt ?? ''), 200)}`);
        officePrompt = false;
        now({ text: 'Thinking' });
        return {};
      }
      case 'Stop': {
        const text = String(b.last_assistant_message ?? '').trim();
        if (text) {
          result.text = text;
          const { report, error } = readReport(text);
          turnReported = !!report;
          if (turnReported) reportText = text;
          const lines = text.split('\n');
          for (const [i, l] of lines.slice(0, 30).entries()) log.push('text', `${i === 0 ? '● ' : '  '}${l}`);
          if (lines.length > 30) log.push('text', `  … (${lines.length - 30} more lines)`);
          // A report written wrong (a brace too many) would cost the whole run: the agent fixes it while it is still here.
          // Not in a talk you are in: a snippet shown to you isn't a report, and you can ask for one yourself.
          if (error && bounces < REPORT_BOUNCES && Date.now() - term.inputAt >= talkingMs) {
            bounces++;
            log.push('error', `⚠ ${error}: sent back to fix it`);
            now({ text: 'Fixing its report' });
            return { decision: 'block', reason: `Your final message's \`\`\`json report can't be read: ${error}. Send your final message again with the report as one valid \`\`\`json block. Change nothing else and run nothing.` };
          }
        }
        stoppedAt = Date.now();
        now({ text: 'Turn ended', idle: true });
        return {};
      }
      case 'StopFailure': {
        failure = `${String(b.error ?? 'failed').replace(/_/g, ' ')}${b.error_details ? ` (${oneLine(String(b.error_details), 160)})` : ''}`;
        log.push('error', `■ Claude Code stopped: ${failure}`);
        stoppedAt = Date.now();
        return {};
      }
      case 'Notification': {
        if (b.notification_type === 'permission_prompt') {
          log.push('error', '⚠ waiting for a permission answer the factory could not give: open the terminal to answer it');
          now({ text: 'Waiting for a permission answer', waiting: true });
        }
        return {};
      }
      case 'StatusLine': {
        const cost = Number(b.cost?.total_cost_usd);
        if (Number.isFinite(cost)) result.costUsd = cost;
        return {};
      }
    }
    return {};
  };
  routes.set(opts.token, hook);

  // Starting up: trust the agent's own worktree when asked, and say when the CLI waits on something only you can do.
  // Once working: end the session when its turn has ended and it stays idle.
  const started = Date.now();
  const watch = setInterval(() => {
    if (done) return;
    if (!begun) {
      const screen = term.screen();
      if (trustKeys < 6 && Date.now() - trustedAt > 3000 && TRUST_PROMPT.test(screen)) {
        const selected = screen.match(/^\s*[❯›]\s*(?:\d+\.\s*)?(.+)$/m)?.[1]?.trim() ?? '';
        trustKeys += 1;
        if (/^(yes|trust|continue|proceed)\b/i.test(selected)) {
          trustedAt = Date.now();
          log.push('system', '✓ trusted the agent’s worktree');
          term.sink?.write('\r');
        } else if (/^(no|exit|quit|cancel)\b/i.test(selected)) term.sink?.write('\x1b[B');
      }
      if (!nudged.has('login') && /Not logged in|run \/login|Select login method|Invalid API key/i.test(screen)) {
        nudged.add('login');
        log.push('error', '⚠ Claude Code needs you to sign in: open the terminal and sign in there');
        now({ text: 'Waiting for you to sign in', waiting: true });
      } else if (!nudged.has('setup') && !TRUST_PROMPT.test(screen) && Date.now() - trustedAt > 5000 && /Choose the text style|Press Enter to continue|Settings Error/i.test(screen)) {
        nudged.add('setup');
        log.push('error', '⚠ Claude Code is waiting on a setup screen: open the terminal to answer it');
        now({ text: 'Waiting on a setup screen', waiting: true });
      } else if (!nudged.has('boot') && Date.now() - started > BOOT_MS) {
        nudged.add('boot');
        log.push('error', '⚠ Claude Code hasn’t started on the task yet: open the terminal to see what it is waiting for');
        now({ text: 'Not started yet: see the terminal', waiting: true });
      }
    }
    if (!stoppedAt) return;
    const t = Date.now();
    if (t - stoppedAt < FINISH_GRACE_MS) return;
    if (t - term.inputAt < talkingMs && !(opts.endOnReport && turnReported)) {
      if (!nudged.has('talking')) {
        nudged.add('talking');
        now({ text: 'Waiting for you in the terminal', idle: true, waiting: true });
      }
      return;
    }
    end(failure ? { ok: false, error: failure } : { ok: true });
  }, 1000);

  const timer = opts.timeoutMs ? setTimeout(() => kill('timeout'), opts.timeoutMs) : null;

  function end(outcome) {
    if (done) return;
    done = true;
    Object.assign(result, outcome);
    summary();
    term.ended('── session ended ──'); // before it exits: Claude Code clears its screen on the way out
    terminate();
  }

  function terminate() {
    clearInterval(watch);
    // Its whole process group: MCP servers and tools go with it.
    quietly(() => process.kill(-p.pid, 'SIGTERM'));
    quietly(() => p.kill());
    setTimeout(() => quietly(() => process.kill(-p.pid, 'SIGKILL')), 5000).unref();
  }

  function kill(reason) {
    end({ ok: false, error: reason });
  }

  p.onExit(({ exitCode }) => {
    clearInterval(watch);
    if (timer) clearTimeout(timer);
    routes.delete(opts.token);
    term.ended('── session ended ──');
    now(null);
    if (reportText && !turnReported) result.text = reportText;
    if (!done) {
      done = true;
      // Exited by itself (or by /exit in the terminal): fine if its last turn ended well.
      result.ok = !!stoppedAt && !failure && !!result.text;
      if (!result.ok) result.error = failure || `exit ${exitCode} before the task finished`;
      summary();
    }
    resolveDone(result);
  });

  return { kill, done: doneP, pid: p.pid, get sessionId() { return result.sessionId; } };
}

const allow = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'Approved by the factory (after its guard)' } };

/** The answer to a permission question: no, and what to do instead. */
export function refusal(toolName) {
  const message =
    toolName === 'Bash'
      ? `The software factory refused this command: Claude Code could not tell what it does, and nobody is there to approve it. Don't retry it as it is. ${SHELL_RULE}`
      : `The software factory refused this ${toolName || 'tool'} call: it needed a person's approval and nobody is there to give it. Do it another way, or report it as blocked.`;
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message } } };
}

/** What a tool call returned, as text. */
function toolText(r) {
  if (typeof r === 'string') return r;
  if (Array.isArray(r)) return r.map((c) => (c?.type === 'text' ? c.text : c?.type === 'image' ? '[image]' : '')).join('\n');
  if (r && typeof r === 'object') {
    if (Array.isArray(r.content)) return toolText(r.content);
    if (typeof r.stdout === 'string' || typeof r.stderr === 'string') return [r.stdout, r.stderr].filter(Boolean).join('\n');
    if (typeof r.file?.content === 'string') return r.file.content;
    if (Array.isArray(r.filenames)) return r.filenames.join('\n');
    if (typeof r.filePath === 'string') return `${r.type ?? 'wrote'} ${r.filePath}`;
  }
  return '';
}

// ---------- how a tool call reads ----------

function rel(cwd, p) {
  const s = String(p ?? '');
  return s.startsWith(`${cwd}/`) ? s.slice(cwd.length + 1) : s;
}

export function describeTool(name, input, cwd) {
  switch (name) {
    case 'Bash':
      return `Bash  ${oneLine(String(input.command ?? '').split(`${cwd}/`).join(''), 220)}`;
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return `${name}  ${rel(cwd, input.file_path ?? input.notebook_path)}`;
    case 'Grep':
      return `Grep  "${oneLine(input.pattern, 80)}"${input.path ? ` in ${rel(cwd, input.path)}` : ''}`;
    case 'Glob':
      return `Glob  ${input.pattern}`;
    case 'Task':
    case 'Agent':
      return `${name}  ${oneLine(input.description ?? input.prompt, 120)}`;
    case 'TodoWrite':
      return `Todo  ${(input.todos ?? []).map((t) => `${t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '▸' : '·'} ${t.content}`).join('  ')}`;
    case 'WebFetch':
      return `WebFetch  ${input.url}`;
    case 'Skill':
      return `Skill  ${input.skill ?? input.command ?? ''}`;
    default:
      if (name.startsWith('mcp__playwright__')) return `${name.slice(17)}  ${oneLine(input.url ?? input.element ?? input.text ?? '', 120)}`;
      return `${name}  ${oneLine(JSON.stringify(input), 160)}`;
  }
}

/** The status line script's command: it reports the session's cost to the factory and prints a short line. */
export function statuslineCommand(factoryDir, hookUrl) {
  return `node ${JSON.stringify(path.join(factoryDir, 'bin', 'statusline.mjs'))} ${JSON.stringify(hookUrl)}`;
}

