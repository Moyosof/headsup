import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { loadRun } from '@headsup/demo/saved-run';
import { answerFor } from '../src/check.ts';
import { type Reading, addressProblem, explain, readingOf } from '../src/level.ts';
import { replayOf } from '../src/replay.ts';

const WEEK = 604_800;
const STRUCK = Date.UTC(2026, 11, 25, 22, 16, 44) / 1_000;
const clean = { delivered: 0, live_strikes: 0, distinct_buyers: 0, last_strike_at: 0n };
const struck = { delivered: 0, live_strikes: 1, distinct_buyers: 1, last_strike_at: BigInt(STRUCK) };
const words = (reading: Reading) => {
  const { tone, title, text, facts } = explain(reading, WEEK);
  return { tone, all: [title, text, ...facts].join('\n') };
};

test('Red: do not pay, with when the warning was made and when it fades', () => {
  const { tone, all } = words({ level: 'Red', stats: struck });
  assert.equal(tone, 'stop');
  assert.match(all, /^Don’t pay/);
  assert.match(all, /1 live warning, from 1 buyer\n/);
  assert.match(all, /Latest: 25 December 2026 at 22:16 UTC/);
  assert.match(all, /Fades: 1 January 2027 at 22:16 UTC/);
  assert.match(all, /No paid deliveries/);
});

test('Amber: be careful, with the warning and the history', () => {
  const { tone, all } = words({ level: 'Amber', stats: { ...struck, delivered: 9, live_strikes: 2, distinct_buyers: 2 } });
  assert.equal(tone, 'care');
  assert.match(all, /Be careful/);
  assert.match(all, /2 live warnings, from 2 buyers/);
  assert.match(all, /9 paid deliveries/);
});

test('Green: a good record, but still not a promise', () => {
  const { tone, all } = words({ level: 'Green', stats: { ...clean, delivered: 5 } });
  assert.equal(tone, 'clear');
  assert.match(all, /5 paid deliveries/);
  assert.match(all, /can be faked/);
});

test('New: no warning, which is not called honest or safe', () => {
  const { tone, all } = words({ level: 'New', stats: { ...clean, delivered: 1 } });
  assert.equal(tone, 'clear');
  assert.match(all, /^No warning/);
  assert.match(all, /not a promise/);
  assert.match(all, /1 paid delivery on record/);
  assert.doesNotMatch(all, /faded|safe\b/i);
});

test('New after a warning has faded says so, and is not shown as a clean seller', () => {
  const reading = readingOf('New', clean, [STRUCK - 50, STRUCK]);
  assert.equal(reading.fadedStrikeAt, STRUCK);
  const { tone, all } = words(reading);
  assert.equal(tone, 'care');
  assert.match(all, /^Warning faded/);
  assert.match(all, /did fail an order, but warnings fade after 7 days/);
  assert.match(all, /Last warning: 25 December 2026 at 22:16 UTC\nFaded: 1 January 2027 at 22:16 UTC/);
});

test('a live warning is never called faded, and a clean seller has none to fade', () => {
  assert.equal(readingOf('Red', struck, [STRUCK]).fadedStrikeAt, undefined);
  assert.equal(readingOf('New', clean, []).fadedStrikeAt, undefined);
});

const good = Keypair.random();
test('addresses: accounts pass, everything else is explained', () => {
  assert.equal(addressProblem(good.publicKey()), undefined);
  assert.match(addressProblem('') ?? '', /Paste an address/);
  for (const bad of ['hello', good.publicKey().slice(0, -1), `${good.publicKey().slice(0, -1)}!`, good.publicKey().toLowerCase()]) {
    assert.match(addressProblem(bad) ?? '', /not a Stellar address/, bad);
  }
  assert.match(addressProblem(good.secret()) ?? '', /secret key/);
});

const replay = replayOf(loadRun());
test('a bad address never reaches the network', async () => {
  let asked = 0;
  const answer = await answerFor(good.secret(), replay, async () => { asked++; throw new Error('unexpected'); });
  assert.equal(asked, 0);
  assert.equal(answer.title, 'Check the address');
});

test('a network failure is not mistaken for "no warning"', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const answer = await answerFor(good.publicKey(), replay, async () => { throw new Error('offline'); });
  assert.equal(answer.title, 'No answer');
  assert.equal(answer.tone, 'idle');
  assert.match(answer.text, /don’t know this seller’s level/);
});

test('it asks our alarm about our escrow', async () => {
  const seen: string[] = [];
  await answerFor(good.publicKey(), replay, async (...asked) => { seen.push(...asked); return { level: 'New', stats: clean }; });
  assert.deepEqual(seen, [replay.alarm, replay.escrow, good.publicKey()]);
});
