// Summarises the factory's /api/state for `make status`: mode, issues per column, busy agents, cost.
import fs from 'node:fs';

const { port } = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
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
const cols = Object.entries(Object.groupBy(s.jobs, (j) => j.column)).map(([c, js]) => `${c} ${js.length}`);
console.log('Issues:', cols.join(', ') || 'none');
for (const a of s.agents) if (a.run) console.log(`  ${a.name}: ${a.run.kind} #${a.run.issue ?? '-'}`);
console.log(`Cost: $${s.costUsd.toFixed(2)}`);
