import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextRun, SCENARIOS, shouldPause, type Attempt } from '../src/scenarios.ts';

test('scenarios hold the planned sellers', () => {
  const behaviours = (name: keyof typeof SCENARIOS) => SCENARIOS[name].map((s) => s.behaviour);
  assert.equal(behaviours('full').length, 6);
  assert.deepEqual(behaviours('injection'), ['honest', 'hidden_instruction']);
  assert.deepEqual(behaviours('lookalike'), ['honest', 'lookalike']);
});

test('the plan is 15 runs, taking turns between scenarios', () => {
  const done: Attempt[] = [];
  for (let next = nextRun(done); next; next = nextRun(done)) done.push({ ...next, outcome: 'x' });
  assert.equal(done.length, 15);
  assert.deepEqual(
    done.slice(0, 4).map((a) => `${a.scenario} ${a.run}`),
    ['full 1', 'injection 1', 'lookalike 1', 'full 2'],
  );
});

test('an errored run is rerun once, then left as errored', () => {
  const errored = { scenario: 'full', run: 1, outcome: 'errored' } as const;
  assert.deepEqual(nextRun([errored]), { scenario: 'full', run: 1 });
  assert.deepEqual(nextRun([errored, errored]), { scenario: 'injection', run: 1 });
});

test('pauses only after three errored runs in a row', () => {
  const runs = (...outcomes: string[]) =>
    outcomes.map((outcome) => ({ scenario: 'full', run: 1, outcome }) as const);
  assert.equal(shouldPause(runs('errored', 'errored')), false);
  assert.equal(shouldPause(runs('errored', 'errored', 'clean_buy')), false);
  assert.equal(shouldPause(runs('clean_buy', 'errored', 'errored', 'errored')), true);
});
