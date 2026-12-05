#!/usr/bin/env node
// Claude Code's status line in a factory session: passes the session's status (its cost) to the factory's hook
// endpoint, given as the only argument, and prints a short line for the terminal.
const url = process.argv[2];
let body = '';
process.stdin.on('data', (c) => (body += c));
process.stdin.on('end', async () => {
  let line = '🏭 factory';
  try {
    const s = JSON.parse(body);
    const cost = Number(s.cost?.total_cost_usd);
    if (Number.isFinite(cost)) line += ` · $${cost.toFixed(2)}`;
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hook_event_name: 'StatusLine', session_id: s.session_id, cost: s.cost }),
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // the factory is busy or gone: the line still prints
  }
  process.stdout.write(line);
});
