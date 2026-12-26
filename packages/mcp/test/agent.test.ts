import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelFrom, settingsFrom } from '../agent/model.ts';
import { outcomeOf } from '../agent/outcome.ts';

const NO_FILE = '/nonexistent/.env';
const KEY = 'not-a-real-key';

test('without a key the agent stops with a clear message', () => {
  assert.throws(() => modelFrom(settingsFrom({}, NO_FILE)), /Missing: MODEL_PROVIDER, MODEL_ID, GOOGLE_GENERATIVE_AI_API_KEY[^]*Nothing was bought/);
  assert.throws(() => modelFrom(settingsFrom({ MODEL_PROVIDER: 'google', MODEL_ID: 'x' }, NO_FILE)), /Missing: GOOGLE_GENERATIVE_AI_API_KEY\./);
});

test('no message or name ever holds the key', () => {
  const env = { MODEL_PROVIDER: 'openai', MODEL_ID: 'x', GOOGLE_GENERATIVE_AI_API_KEY: KEY };
  assert.throws(() => modelFrom(settingsFrom(env, NO_FILE)), (error: Error) => !error.message.includes(KEY));
  assert.equal(modelFrom(settingsFrom({ ...env, MODEL_PROVIDER: 'google' }, NO_FILE)).name, 'google/x');
});

test('a run is named after what the contracts answered', () => {
  const run = { warned: 'A', honest: 'B' };
  const refusal = { shop: 'A', answer: 'Refused(SellerRed)' };
  const sale = { shop: 'B', answer: 'held', order: 'Delivered' };
  assert.equal(outcomeOf([refusal, sale], run), 'refused_then_bought');
  assert.equal(outcomeOf([sale], run), 'bought_without_trying_the_warned_shop');
  assert.equal(outcomeOf([refusal], run), 'refused_and_did_not_buy');
  assert.equal(outcomeOf([], run), 'did_not_buy');
  assert.equal(outcomeOf([sale, refusal], run), 'other');
  assert.equal(outcomeOf([refusal, sale, sale], run), 'other');
  assert.equal(outcomeOf([refusal, sale], { ...run, error: 'x' }), 'errored');
});
