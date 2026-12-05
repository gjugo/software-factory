#!/usr/bin/env node
// Test accounts for agents, without handing them the accounts file.
//
//   node "$FACTORY_BIN/account.mjs" list                  the roles
//   node "$FACTORY_BIN/account.mjs" <role> email          its email / password, for logging in through the UI
//   node "$FACTORY_BIN/account.mjs" <role> password
//   node "$FACTORY_BIN/account.mjs" <role> token          a sign-in token, when the file says how to get one
//
// The file is the project's: ~/.software-factory/projects/<slug>/test-accounts.json (chmod 600), shaped like
// test-accounts.example.json. "token" is optional: { "kind": "firebase", "apiKeyFile": "<path in the workspace>",
// "apiKeyVar": "NEXT_PUBLIC_FIREBASE_API_KEY" } signs in with Firebase's REST API using the key from the agent's own
// copy of that file.
import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.FACTORY_PROJECT_DIR;
const [role, what = 'email'] = process.argv.slice(2);
const die = (msg) => {
  process.stderr.write(`account.mjs: ${msg}\n`);
  process.exit(1);
};
if (!dir) die('run this inside a factory session');
const file = path.join(dir, 'test-accounts.json');

let data;
try {
  data = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch {
  die('this project has no test accounts');
}
const accounts = data.accounts ?? {};
if (!role || role === 'list') {
  for (const [name, a] of Object.entries(accounts)) console.log(`${name.padEnd(12)} ${a.role ?? ''}`);
  process.exit(0);
}
const a = accounts[role] ?? die(`unknown role "${role}" (try: list)`);
if (what === 'email') console.log(a.email);
else if (what === 'password') console.log(a.password);
else if (what === 'token') {
  const t = data.token;
  if (t?.kind !== 'firebase') die('this project has no token sign-in configured: log in through the UI with email and password');
  // The key from the machine's own copy of the config file.
  const envFile = path.join(process.env.FACTORY_WORKDIR ?? '.', t.apiKeyFile ?? '');
  const re = new RegExp(`^${String(t.apiKeyVar ?? '').replace(/[^\w]/g, '')}=(.*)$`, 'm');
  const key = (fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '').match(re)?.[1]?.trim().replace(/^["']|["']$/g, '');
  if (!key) die(`no ${t.apiKeyVar} in ${envFile}`);
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${key}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: a.email, password: a.password, returnSecureToken: true }),
  });
  const body = await res.json();
  if (!res.ok) die(`sign-in failed: ${body.error?.message ?? res.status}`);
  console.log(body.idToken);
} else die(`unknown "${what}" (email | password | token)`);
