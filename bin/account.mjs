#!/usr/bin/env node
// Test accounts for agents, without handing them the accounts file.
//
//   node "$FACTORY_BIN/account.mjs" list                  the roles
//   node "$FACTORY_BIN/account.mjs" consumerA token       a Firebase ID token (Bearer) for that account
//   node "$FACTORY_BIN/account.mjs" providerB email       its email / password, for logging in through the UI
//   node "$FACTORY_BIN/account.mjs" admin password
//
// Roles: consumerA, consumerB, providerA, providerB, admin. The file is ~/.collie-factory/test-accounts.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = process.env.FACTORY_HOME ?? path.join(os.homedir(), '.collie-factory');
const file = path.join(home, 'test-accounts.json');
const [role, what = 'token'] = process.argv.slice(2);
const die = (msg) => {
  process.stderr.write(`account.mjs: ${msg}\n`);
  process.exit(1);
};

let accounts;
try {
  accounts = JSON.parse(fs.readFileSync(file, 'utf8')).accounts;
} catch (err) {
  die(`cannot read the test accounts (${err.message})`);
}
if (!role || role === 'list') {
  for (const [name, a] of Object.entries(accounts)) console.log(`${name.padEnd(10)} ${a.role}`);
  process.exit(0);
}
const a = accounts[role] ?? die(`unknown role "${role}" (try: list)`);
if (what === 'email') console.log(a.email);
else if (what === 'password') console.log(a.password);
else if (what === 'token') {
  // The Firebase web API key from the machine's own storefront config.
  const envFile = path.join(process.env.FACTORY_WORKDIR ?? '.', 'collie-ui', '.env.local');
  const key = (fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '').match(/^NEXT_PUBLIC_FIREBASE_API_KEY=(.*)$/m)?.[1]?.trim().replace(/^["']|["']$/g, '');
  if (!key) die(`no NEXT_PUBLIC_FIREBASE_API_KEY in ${envFile}`);
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${key}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: a.email, password: a.password, returnSecureToken: true }),
  });
  const body = await res.json();
  if (!res.ok) die(`sign-in failed: ${body.error?.message ?? res.status}`);
  console.log(body.idToken);
} else die(`unknown "${what}" (token | email | password)`);
