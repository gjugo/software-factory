#!/usr/bin/env node
// The diff digest from a terminal: node factory/bin/digest.mjs <PR link>… [--force]
// Several links make one digest (an issue's PRs across repos). Prints where the JSON went and a short summary; the
// dashboard's Pull requests view shows the same digest (it shares the cache in ~/.collie-factory/digests).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDigests } from '../digest.mjs';
import { createGithub } from '../github.mjs';
import { rolePrompt } from '../prompts.mjs';
import { sessionEnv } from '../terminal.mjs';
import { expandHome } from '../util.mjs';

const FACTORY = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const config = JSON.parse(fs.readFileSync(path.join(FACTORY, 'config.json'), 'utf8'));
const args = process.argv.slice(2);
const force = args.includes('--force');
const refs = args
  .filter((a) => !a.startsWith('--'))
  .map((a) => {
    const m = a.match(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/) ?? a.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
    if (!m) throw new Error(`not a PR link: ${a} (use https://github.com/owner/repo/pull/N or owner/repo#N)`);
    return { repo: m[1], number: Number(m[2]) };
  });
if (!refs.length) {
  console.error('usage: node factory/bin/digest.mjs <PR link>… [--force]');
  process.exit(2);
}

const home = expandHome(process.env.FACTORY_HOME ?? config.home);
const digests = createDigests({
  gh: createGithub(config), dir: path.join(home, 'digests'), system: rolePrompt(FACTORY, 'digest', {}), claude: config.claude, model: config.model, digest: config.digest,
  env: sessionEnv(process.env, {}),
});

const t0 = Date.now();
const r = await digests.generate(refs.length === 1 ? `${refs[0].repo}#${refs[0].number}` : `cli:${refs.map((x) => `${x.repo}#${x.number}`).join(',')}`, refs, {}, { force });
console.log(`${path.join(home, 'digests', `${r.key}.json`)}  (${((Date.now() - t0) / 1000).toFixed(0)} s, $${(r.costUsd ?? 0).toFixed(2)})\n`);
console.log(`What: ${r.overview.what}\nWhy:  ${r.overview.why}\nHow:  ${r.overview.how}\n`);
for (const g of r.groups) console.log(`- [${g.risk}] ${g.title} (${g.kind}, ${g.hunks.length} hunks)`);
for (const n of r.noise) console.log(`- noise: ${n.category}, ${n.hunks.length} hunks`);
const total = r.files.reduce((s, f) => s + f.hunks.length, 0);
const placed = r.groups.reduce((s, g) => s + g.hunks.length, 0) + r.noise.reduce((s, n) => s + n.hunks.length, 0);
console.log(`\n${placed}/${total} hunks placed`);
if (placed !== total) process.exit(1);
