// node --test 'factory/*.test.mjs'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGate, lanToken } from './lan.mjs';

const PORT = 4617;
const TOKEN = 'a'.repeat(64);
const req = ({ from = '127.0.0.1', host = `127.0.0.1:${PORT}`, method = 'GET', cookie } = {}) => ({
  method, headers: { host, cookie }, socket: { remoteAddress: from },
});
const url = (p = '/') => new URL(p, 'http://localhost');
const lan = { from: '192.168.1.20', host: `192.168.1.179:${PORT}` }; // a phone on the Wi-Fi

test('without --lan: this Mac only', () => {
  const gate = createGate({ port: PORT, token: null });
  assert.equal(gate(req(), url()), null);
  assert.equal(gate(req({ from: '::1', host: `localhost:${PORT}` }), url()), null);
  assert.equal(gate(req({ host: `evil.example:${PORT}` }), url()).status, 403, 'DNS rebinding');
  assert.equal(gate(req({ from: '192.168.1.20' }), url()).status, 403, 'a LAN device faking a loopback Host');
  assert.equal(gate(req({ from: '192.168.1.20', host: `192.168.1.179:${PORT}` }), url(`/?token=${TOKEN}`)).status, 403);
});

test('with --lan: this Mac still needs no token', () => {
  const gate = createGate({ port: PORT, token: TOKEN });
  assert.equal(gate(req(), url()), null);
  assert.equal(gate(req({ host: `evil.example:${PORT}` }), url()).status, 403, 'DNS rebinding');
});

test('with --lan: a device without the cookie is refused', () => {
  const gate = createGate({ port: PORT, token: TOKEN });
  assert.equal(gate(req(lan), url()).status, 403);
  assert.equal(gate(req({ ...lan, host: `127.0.0.1:${PORT}` }), url()).status, 403, 'faking a loopback Host');
  assert.equal(gate(req({ ...lan, cookie: `factory_token=${'b'.repeat(64)}` }), url()).status, 403);
  assert.equal(gate(req({ ...lan, cookie: 'factory_token=' }), url()).status, 403);
  assert.equal(gate(req(lan), url('/?token=wrong')).status, 403);
  assert.equal(gate(req({ ...lan, method: 'POST' }), url(`/api/pause?token=${TOKEN}`)).status, 403, 'the token in a URL only opens GETs');
});

test('with --lan: the token link sets the cookie and drops the token from the URL', () => {
  const gate = createGate({ port: PORT, token: TOKEN });
  const r = gate(req(lan), url(`/?token=${TOKEN}&x=1`));
  assert.equal(r.status, 303);
  assert.equal(r.headers.location, '/?x=1');
  assert.match(r.headers['set-cookie'], new RegExp(`^factory_token=${TOKEN};.*HttpOnly`));
  assert.equal(gate(req({ ...lan, cookie: `other=1; factory_token=${TOKEN}` }), url('/api/state')), null);
  assert.equal(gate(req(lan), url(`/a/..//evil.example/?token=${TOKEN}`)).headers.location, '/evil.example/', 'never a //host redirect');
});

test('lanToken: created once, private, reused', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-lan-'));
  t.after(() => fs.rmSync(home, { recursive: true }));
  const token = lanToken(home);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(fs.statSync(path.join(home, 'lan-token')).mode & 0o777, 0o600);
  assert.equal(lanToken(home), token);
});

test('lanToken: a broken, readable file is replaced by a private one', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-lan-'));
  t.after(() => fs.rmSync(home, { recursive: true }));
  const file = path.join(home, 'lan-token');
  fs.writeFileSync(file, 'not a token\n', { mode: 0o644 });
  fs.chmodSync(file, 0o644);
  assert.match(lanToken(home), /^[0-9a-f]{64}$/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});
