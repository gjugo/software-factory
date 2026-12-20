// node --test 'factory/*.test.mjs'
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentTerminal, describeTool, handleHook, hookSettings, refusal, RunLog, sessionEnv, startSession } from './terminal.mjs';

test('every tool call goes through the guard as well as the factory’s approval', () => {
  const s = hookSettings({ hookUrl: 'http://127.0.0.1:1/api/hooks/t', guardCommand: 'node guard.mjs', statuslineCommand: 'node sl.mjs' });
  const pre = s.hooks.PreToolUse[0].hooks;
  assert.equal(pre[0].type, 'command');
  assert.equal(pre[0].command, 'node guard.mjs');
  assert.equal(pre[1].type, 'http');
  for (const e of ['PostToolUse', 'Stop', 'StopFailure', 'UserPromptSubmit', 'Notification', 'PermissionRequest']) assert.equal(s.hooks[e][0].hooks[0].url, 'http://127.0.0.1:1/api/hooks/t');
  assert.equal(s.statusLine.command, 'node sl.mjs');
});

test('an agent runs Claude Code’s classic renderer, so its terminal keeps scrollback, on your subscription', () => {
  const env = sessionEnv({ PATH: '/bin', ANTHROPIC_API_KEY: 'k', CLAUDECODE: '1', CLAUDE_CONFIG_DIR: '/c' }, { GH_TOKEN: 'g' });
  assert.equal(env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN, '1');
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.CLAUDECODE, undefined);
  assert.equal(env.CLAUDE_CONFIG_DIR, '/c');
  assert.equal(env.GH_TOKEN, 'g');
});

test('a hook for no session, or a malformed one, gets an empty answer', () => {
  assert.deepEqual(handleHook('no-such-token', { hook_event_name: 'PreToolUse' }), {});
  assert.deepEqual(handleHook('no-such-token', null), {});
  assert.deepEqual(handleHook('no-such-token', []), {});
});

test('a tool call reads relative to the worktree', () => {
  assert.equal(describeTool('Edit', { file_path: '/w/web/a.tsx' }, '/w'), 'Edit  web/a.tsx');
  assert.equal(describeTool('Bash', { command: 'cd /w/api && ./mvnw test' }, '/w'), 'Bash  cd api && ./mvnw test');
});

test('a terminal without a running CLI refuses input and clamps sizes', () => {
  const t = new AgentTerminal();
  assert.equal(t.input('x'), false);
  const sizes = [];
  t.sink = { write() {}, resize: (c, r) => sizes.push([c, r]) };
  assert.equal(t.input('x'), true);
  t.resize(5000, 1);
  assert.deepEqual(sizes, [[400, 5]]);
  t.ended();
  assert.equal(t.live, false);
});

test('a finished terminal keeps its screen and ignores what the CLI prints on the way out', async () => {
  const t = new AgentTerminal();
  t.write('the agent at work\r\n');
  await t.ended('── session ended ──');
  t.write('\x1b[2J\x1b[Hcleared on exit');
  const snap = await t.snapshot();
  assert.match(snap, /the agent at work/);
  assert.match(snap, /session ended/);
  assert.doesNotMatch(snap, /cleared on exit/);
  await t.ended(); // again: nothing happens
});

test('a viewer sees a secret the CLI prints redacted', async () => {
  const t = new AgentTerminal((s) => s.split('hunter2-secret').join('hunt…[redacted]'));
  t.write('password: hunter2-secret\r\n');
  assert.doesNotMatch(await t.snapshot(), /hunter2-secret/);
  await t.ended();
});

test('what a viewer’s terminal answers by itself is not you typing', () => {
  const t = new AgentTerminal();
  t.sink = { write() {}, resize() {} };
  t.input('\x1b[I\x1b[O\x1b[?1;2c\x1b]11;rgb:0000/0000/0000\x07');
  assert.equal(t.inputAt, 0);
  t.input('y\r');
  assert.notEqual(t.inputAt, 0);
  t.ended();
});

test('a permission question nobody can answer is refused with a way round', () => {
  const bash = refusal('Bash').hookSpecificOutput;
  assert.equal(bash.hookEventName, 'PermissionRequest');
  assert.equal(bash.decision.behavior, 'deny');
  assert.match(bash.decision.message, /POSIX sh/);
  assert.match(refusal('Edit').hookSpecificOutput.decision.message, /another way/);
});

/** A session around a stand-in for claude that only waits, so its hooks can be called; gone when the test ends. */
function fakeSession(t, opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-term-'));
  const claude = path.join(dir, 'claude');
  fs.writeFileSync(claude, '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
  const s = startSession({ claude, cwd: dir, prompt: 'p', systemFile: 's', settingsFile: 's', log: { push() {} }, terminal: new AgentTerminal(), ...opts });
  t.after(() => {
    s.kill('test over');
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('a final message whose JSON report doesn’t parse is sent back to fix it, twice at most', (t) => {
  const lines = [];
  fakeSession(t, { token: 'bounce-test', log: { push: (kind, text) => lines.push([kind, text]) } });
  // The QA report of collie#134, both runs: one brace too many after notTested.
  const broken = 'QA fails.\n```json\n{"verdict":"fail","security":{"findings":[],"notTested":["x"]}}}\n```\nMore prose.';
  const stop = (text) => handleHook('bounce-test', { hook_event_name: 'Stop', last_assistant_message: text });
  const first = stop(broken);
  assert.equal(first.decision, 'block');
  assert.match(first.reason, /can't be read: the report's JSON doesn't parse: .*position/);
  assert.ok(lines.some(([k, l]) => k === 'error' && /sent back to fix it/.test(l)));
  assert.equal(stop(broken).decision, 'block');
  assert.deepEqual(stop(broken), {}, 'a third broken report ends the session as before');
  assert.deepEqual(stop('Done.\n```json\n{"verdict":"pass"}\n```'), {});
  assert.deepEqual(stop('No report at all.'), {}, 'a message with no report is not sent back');
});

test('a talk you are in is not sent back for JSON that doesn’t parse', (t) => {
  fakeSession(t, { token: 'talk-test', talkingMs: 60_000 });
  const snippet = 'The runtime would look like:\n```json\n{"api": {{port.api}}}\n```\nShall I go on?';
  assert.deepEqual(handleHook('talk-test', { hook_event_name: 'Stop', last_assistant_message: snippet }), {});
});

test('a log that can’t be written doesn’t take the factory down with it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const said = t.mock.method(console, 'warn', () => undefined);
  const log = new RunLog(dir, (s) => s); // a folder: the file can't be opened (a full disk fails the same way)
  log.write('one\n');
  await new Promise((r) => setTimeout(r, 100));
  log.write('two\n');
  log.close();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(log.lines.map((l) => l.t), ['one', 'two'], 'still there for whoever watches');
  assert.equal(said.mock.callCount(), 1);
});

test('a session starts claude on its model, effort and fallback', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-model-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const claude = path.join(dir, 'claude');
  const out = path.join(dir, 'args');
  fs.writeFileSync(claude, `#!/bin/sh\nfor a in "$@"; do echo "$a"; done > ${JSON.stringify(out)}\n`, { mode: 0o755 });
  const s = startSession({ claude, cwd: dir, prompt: 'p', systemFile: 's', settingsFile: 's', log: { push() {} }, terminal: new AgentTerminal(), model: 'fable', effort: 'high', fallback: 'opus' });
  await s.done;
  const args = fs.readFileSync(out, 'utf8').split('\n');
  const after = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(after('--model'), 'fable');
  assert.equal(after('--effort'), 'high');
  assert.equal(after('--fallback-model'), 'opus');
  assert.ok(args.indexOf('--model') < args.indexOf('--'), 'before the prompt');
});
