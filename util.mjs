// Small helpers shared by the factory's modules: running commands, slugs, reading an agent's JSON report.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Runs a command and collects its output. Never throws: look at `code`. */
export function run(cmd, args, { cwd, input, env, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let done = false;
    const p = spawn(cmd, args, { cwd, env: env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    // decoded as a stream: a character split across two chunks (a long `git ls-files -z`) stays whole
    p.stdout.setEncoding('utf8');
    p.stderr.setEncoding('utf8');
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('error', (err) => {
      stderr += err.message;
      finish(-1);
    });
    p.on('close', (code) => finish(code ?? -1));
    p.stdin.on('error', () => undefined);
    p.stdin.end(input ?? '');
  });
}

/** Like run(), but returns stdout and throws with stderr when the command fails. */
export async function must(cmd, args, opts) {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')}: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
  return r.stdout;
}

/**
 * Replaces {{name}} and {{dotted.name}} with their values in vars; an unknown or null one stays as it is. passes > 1:
 * a filled-in block may carry placeholders of its own.
 */
export function fill(text, vars, passes = 1) {
  let out = String(text);
  for (let i = 0; i < passes; i += 1) {
    out = out.replace(/\{\{([\w.]+)\}\}/g, (m, k) => {
      const v = k.split('.').reduce((o, p) => (o == null ? undefined : o[p]), vars);
      return v == null ? m : String(v);
    });
  }
  return out;
}

/** A value as trimmed text, at most `n` characters: for what a model or a form sends. */
export const str = (v, n = 1000) => String(v ?? '').trim().slice(0, n);

export const expandHome = (p) => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);

const REPLACED = new Set(['secretEnv']); // a home config can take a role's key away, not only add one
const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The factory's config.json with the home one over it: a map (models, sessionMinutes, preview…) merges key by key. A
 * home config that sets `model` and no `models` keeps that one model for every kind, as before there were models.
 */
export function mergeConfig(base, home) {
  const out = { ...base, ...home };
  for (const [k, v] of Object.entries(home ?? {})) if (isMap(v) && isMap(base[k]) && !REPLACED.has(k)) out[k] = { ...base[k], ...v };
  if (home && 'model' in home && !('models' in home)) out.models = {};
  return out;
}

export const slug = (s) =>
  String(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .slice(0, 40)
    .replace(/-+$/, '') || 'work';

/** Text made safe to put in a RegExp as a literal. */
export const escapeRx = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Joins lines, collapsing the runs of blank lines that empty optional parts leave behind. */
export const joinLines = (lines) => lines.filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');

export const oneLine = (s, n = 200) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** The JSON report an agent ends its final message with (the last ```json block), or null. */
export const parseReport = (text) => readReport(text).report;

/**
 * { report, error }: the report as parseReport reads it, or null with why. error is set only when there is a ```json
 * block and none of them parses (a report written wrong, not one left out): the parser's message, for the agent or you.
 */
export function readReport(text) {
  // The block ends at a fence that starts a line: one inside a JSON string (a plan's ```mermaid) never does, its
  // newlines being escaped. A block closed on its last line (…}```) is still read, after those.
  const s = String(text ?? '');
  const blocks = [...s.matchAll(/```json[ \t]*\n([\s\S]*?)```/g), ...s.matchAll(/```json[ \t]*\n([\s\S]*?)\n[ \t]*```/g)];
  let error = null;
  for (const m of blocks.reverse()) {
    try {
      return { report: JSON.parse(m[1]), error: null };
    } catch (err) {
      error ??= `the report's JSON doesn't parse: ${err.message}`; // the last block's: the one that reads as the report
    }
  }
  try {
    return { report: JSON.parse(text), error: null };
  } catch {
    return { report: null, error };
  }
}

/** Replaces every given secret in a text with its first 4 characters and "…[redacted]". */
export function redactor(secrets) {
  const list = [...new Set(secrets.filter((s) => s && s.length >= 6))].sort((a, b) => b.length - a.length);
  return (text) => {
    let out = String(text ?? '');
    for (const s of list) out = out.split(s).join(`${s.slice(0, 4)}…[redacted]`);
    return out;
  };
}

/** Text in a markdown code fence long enough that backticks inside it can't end the block early. */
export function fenced(text, lang = '') {
  const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${fence}${lang}\n${text}\n${fence}`;
}

/** JSON written whole and renamed into place: two overlapping writes could leave a mix of both, unreadable. */
export function writeJsonAtomic(file, value) {
  fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(value));
  fs.renameSync(`${file}.${process.pid}.tmp`, file);
}
