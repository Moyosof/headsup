import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type SavedRun, loadRun } from '@headsup/demo/saved-run';
import { replayOf } from '../src/replay.ts';

const run = loadRun();
const changed = (change: (copy: SavedRun) => void) => {
  const copy = structuredClone(run);
  change(copy);
  return () => replayOf(copy);
};
const stepOf = (copy: SavedRun, fn: string) => copy.steps.find((s) => s.act === 'Act 1' && s.call?.fn === fn)!;
const hash = (url: string) => url.split('/').at(-1);

test('each agent links to its own transaction in the saved run', () => {
  const { agents } = replayOf(run);
  assert.deepEqual(agents.map(({ name }) => name), run.guards.map(({ name }) => name));
  assert.equal(new Set(agents.map(({ url }) => url)).size, 5);
  agents.slice(1).forEach(({ url }, i) => {
    const step = run.steps.find(({ tx }) => tx === hash(url));
    assert.equal(step?.call?.contract, run.guards[i + 1]?.address);
    assert.equal(step?.call?.answer, 'Refused(SellerRed)');
    assert.equal(step?.act, 'Act 1');
  });
});

test('agent 1 links to the transaction that refunded it and recorded the warning', () => {
  const replay = replayOf(run);
  const step = run.steps.find(({ tx }) => tx === hash(replay.agents[0]!.url));
  assert.equal(step?.call?.fn, 'expire');
  assert.equal(step?.act, 'Act 1');
  assert.equal(replay.strikeUrl, replay.agents[0]!.url);
});

test('the refund and agent 2 have a second link, to the same transaction on StellarExpert', () => {
  const { agents, strikeUrl, strikeExpertUrl } = replayOf(run);
  const onExpert = (url: string) => `https://stellar.expert/explorer/testnet/tx/${hash(url)}`;
  assert.equal(strikeExpertUrl, onExpert(strikeUrl));
  assert.deepEqual(agents.map(({ expertUrl }) => expertUrl), [undefined, onExpert(agents[1]!.url), undefined, undefined, undefined]);
});

test('it is labelled as a replay of a real run, with its date', () => {
  assert.match(replayOf(run).label, /^Replay of a real testnet run, \d+ \w+ \d{4}\. Free test money/);
});

test('the text says what the seller really sent', () => {
  assert.equal(replayOf(run).agents[0]?.text, 'Junk came. Money back.');
  const silent = changed((r) => { r.steps = r.steps.filter((s) => s !== stepOf(r, 'deliver')); });
  assert.equal(silent().agents[0]?.text, 'Nothing came. Money back.');
});

test('a run that does not tell this story is not shown', () => {
  assert.throws(changed((r) => { r.steps = r.steps.filter((s) => s !== stepOf(r, 'expire')); }), /no refund transaction/);
  assert.throws(changed((r) => { r.orders[0]!.finalState = 'Delivered'; r.orders[1]!.finalState = 'Delivered'; r.orders[2]!.finalState = 'Delivered'; }), /was not refunded/);
  assert.throws(changed((r) => { r.guards[0]!.after = '0'; }), /was not refunded/);
  assert.throws(changed((r) => { r.guards.pop(); }), /five guards/);
  assert.throws(changed((r) => {
    r.steps.find((s) => s.act === 'Act 1' && s.call?.answer.startsWith('Refused'))!.call!.answer = 'Held(99)';
  }), /was not refused/);
});
