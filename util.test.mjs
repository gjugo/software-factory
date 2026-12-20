import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeConfig } from './util.mjs';

test('a home config adds to a map key by key, and replaces the rest', () => {
  const base = { port: 4717, models: { plan: 'fable', build: 'opus' }, sessionMinutes: { plan: 45, audit: 180 }, secretEnv: { KEY: ['plan'] }, agents: ['ana', 'bruno'] };
  const merged = mergeConfig(base, { port: 4800, models: { build: 'sonnet' }, sessionMinutes: { build: 200 }, secretEnv: {}, agents: ['cara'] });
  assert.equal(merged.port, 4800);
  assert.deepEqual(merged.models, { plan: 'fable', build: 'sonnet' });
  assert.deepEqual(merged.sessionMinutes, { plan: 45, audit: 180, build: 200 }, 'the other kinds keep their timeouts');
  assert.deepEqual(merged.secretEnv, {}, 'a role’s key can be taken away');
  assert.deepEqual(merged.agents, ['cara'], 'a list is replaced');
  assert.deepEqual(mergeConfig(base, {}), base);
});

test('a home config that sets only model keeps it for every kind of session', () => {
  const base = { model: '', models: { plan: 'fable', build: 'opus' } };
  assert.deepEqual(mergeConfig(base, { model: 'sonnet' }).models, {}, 'the factory’s per-kind models would win over it');
  assert.deepEqual(mergeConfig(base, { model: 'sonnet', models: { build: 'haiku' } }).models, { plan: 'fable', build: 'haiku' });
});
