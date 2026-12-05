// Summarises the factory's /api/state for `make status`: mode, issues per column, busy agents, cost.
import fs from 'node:fs';

import os from 'node:os';
import path from 'node:path';

// The port from config.json, or from your ~/.software-factory/config.json when it sets one.
const base = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const home = (process.env.FACTORY_HOME ?? base.home).replace(/^~/, os.homedir());
let port = base.port;
try {
  port = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).port ?? port;
} catch {
  // no overrides
}
const URL_ = `http://127.0.0.1:${port}`;

let s;
try {
  const res = await fetch(`${URL_}/api/state`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  s = await res.json();
} catch {
  console.log('Factory is not running');
  process.exit(0);
}

console.log(`Factory up: ${URL_}${s.dry ? ' (dry run)' : ''}${s.lan ? `  LAN: ${s.lan.urls.join(', ')}` : ''}`);
for (const p of s.projects) console.log(`  ${p.name}: ${p.open} open, ${p.working} in progress, ${p.needsYou} need you${p.hasRuntime ? '' : ' (no run setup)'}`);
if (!s.projects.length) console.log('  no projects yet: create one in the dashboard');
for (const a of s.agents) if (a.run) console.log(`  ${a.name}: ${a.run.kind} on ${a.run.project} #${a.run.issue ?? '-'}`);
