import assert from 'node:assert/strict';
import test from 'node:test';
import { modelArgs, modelErrors, modelLabel, sessionModel } from './models.mjs';

const config = { model: '', models: { plan: 'fable', build: 'opus', qa: 'sonnet' }, effort: { plan: 'high' }, fallbackModel: 'opus' };

test('each kind of session gets its own model, and the rest the old single one', () => {
  assert.deepEqual(sessionModel(config, 'plan'), { model: 'fable', effort: 'high', fallback: 'opus' });
  assert.deepEqual(sessionModel(config, 'build'), { model: 'opus', effort: '', fallback: '' }, 'no fallback to itself');
  assert.equal(sessionModel({ ...config, model: 'sonnet' }, 'ceo').model, 'sonnet');
  assert.deepEqual(sessionModel(config, 'ceo'), { model: '', effort: '', fallback: '' }, 'Claude Code’s default: no fallback');
  assert.deepEqual(sessionModel({}, 'build'), { model: '', effort: '', fallback: '' }, 'a config from before models');
});

test('a resumed session keeps the model its conversation ran on', () => {
  assert.equal(sessionModel(config, 'fix', 'sonnet').model, 'sonnet');
  assert.equal(sessionModel({ ...config, models: { ...config.models, fix: 'fable' } }, 'fix', 'opus').model, 'opus');
  assert.equal(sessionModel({ ...config, models: { ...config.models, fix: 'fable' } }, 'fix', undefined).model, 'fable');
});

test('a model name that could be read as an option, or an unknown effort, is an error', () => {
  assert.deepEqual(modelErrors(config), []);
  assert.deepEqual(modelErrors({ models: { build: 'claude-opus-5-5[1m]' }, fallbackModel: 'sonnet', digest: { model: '' } }), []);
  const errors = modelErrors({ model: '--dangerously-skip-permissions', models: { qa: 'son net', plan: 7 }, effort: { plan: 'huge' }, fallbackModel: '-x', explore: { model: '-y' } });
  assert.equal(errors.length, 6);
  assert.match(errors.join('\n'), /^model: .*\nfallbackModel: .*\nexplore\.model: .*\nmodels\.qa: .*\nmodels\.plan: .*\neffort\.plan: "huge"/);
});

test('the claude arguments and the dashboard label', () => {
  assert.deepEqual(modelArgs({ model: 'fable', effort: 'high', fallback: 'opus' }), ['--model', 'fable', '--effort', 'high', '--fallback-model', 'opus']);
  assert.deepEqual(modelArgs({ model: '', effort: '' }), []);
  assert.equal(modelLabel({ model: 'fable', effort: 'high' }), 'fable · high');
  assert.equal(modelLabel({ model: '', effort: '' }), 'default');
});
