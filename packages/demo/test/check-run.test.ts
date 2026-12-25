// `npm run verify` must still pass after the faulty seller's strike has expired. The transactions in
// fixture.json are real ones from testnet. Only the clock and today's contract state are stand-ins.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { RecordedTransaction } from '@headsup/sdk';
import { type Chain, checkRun } from '../src/check-run.ts';
import type { SavedRun } from '../src/saved-run.ts';

interface Fixture { run: SavedRun; transactions: Record<string, RecordedTransaction> }
const load = () => JSON.parse(readFileSync(new URL('fixture.json', import.meta.url), 'utf8')) as Fixture;

const { run: original } = load();
const EXPIRES = original.strikeAt + original.strikeTtlSecs;
const MONTHS_LATER = EXPIRES + 90 * 86_400;

interface Options { alarmSays?: 'Red' | 'New'; change?: (fixture: Fixture) => void }

/** Checks the run at `time`. The alarm follows its own rule unless `alarmSays` says otherwise. */
async function checkAt(time: number, { alarmSays, change }: Options = {}) {
  const fixture = load();
  change?.(fixture);
  const { run, transactions } = fixture;
  const faulty = original.sellers[0]?.address;
  const stats = { delivered: 0, live_strikes: 0, distinct_buyers: 0, last_strike_at: 0n, overflow: 0 };
  const chain: Chain = {
    now: async () => time,
    transaction: async (tx) => transactions[tx],
    order: async (id) => {
      const order = original.orders.find((o) => o.id === String(id));
      assert.ok(order);
      return { state: { tag: order.finalState as 'Failed' }, buyer: order.guard, seller: order.seller };
    },
    balance: async (address) => BigInt(original.guards.find((g) => g.address === address)?.after ?? -1),
    level: async (seller) => {
      if (seller !== faulty) return { level: 'New', stats: { ...stats, delivered: 1 } };
      const level = alarmSays ?? (time < EXPIRES ? 'Red' : 'New');
      return { level, stats: { ...stats, live_strikes: level === 'Red' ? 1 : 0 } };
    },
  };
  const lines: string[] = [];
  const result = await checkRun(run, chain, (line) => lines.push(line));
  return { ...result, output: lines.join('\n') };
}

const expireStep = ({ run }: Fixture) => {
  const step = run.steps.find((s) => s.act === 'Act 1' && s.call?.fn === 'expire');
  assert.ok(step?.proof);
  return step as typeof step & { proof: string };
};

test('while the strike is live, the seller is Red and nothing is called expired', async () => {
  const { failed, output } = await checkAt(EXPIRES - 1);
  assert.equal(failed, 0, output);
  assert.match(output, /ok {3}faulty seller: Red\. The strike is live until/);
  assert.doesNotMatch(output, /EXPIRED/);
});

for (const [when, time] of [['in the second it expires', EXPIRES], ['months later', MONTHS_LATER]] as const) {
  test(`${when}, every check still passes, and it says plainly that the strike has expired`, async () => {
    const live = await checkAt(EXPIRES - 1);
    const { passed, failed, output } = await checkAt(time);
    assert.equal(failed, 0, output);
    assert.equal(passed, live.passed, 'no check may be dropped after the strike expires');
    assert.match(output, /ok {3}strike on the faulty seller: order \d+, invalid delivery, witnessed by the escrow/);
    assert.match(output, /ok {3}refusals: 4 of the 4 other guards then refused this seller/);
    assert.match(output, /faulty seller: New, because the strike HAS EXPIRED, as designed/);
    assert.match(output, /Strikes last 7 days/);
  });
}

test('a strike that is missing too early, or still there too late, is a failure', async () => {
  assert.equal((await checkAt(EXPIRES - 1, { alarmSays: 'New' })).failed, 1);
  assert.equal((await checkAt(EXPIRES, { alarmSays: 'Red' })).failed, 1);
});

/** After expiry the recorded transactions are the only evidence, so any change to them must fail. */
const forgeries: Record<string, (fixture: Fixture) => void> = {
  'the network does not know the strike transaction': (f) => { delete f.transactions[expireStep(f).tx]; },
  'the strike transaction failed': (f) => { f.transactions[expireStep(f).tx]!.successful = false; },
  'the proof is missing': (f) => { delete (expireStep(f) as { proof?: string }).proof; },
  'one bit of the proof is changed': (f) => {
    const step = expireStep(f);
    const bytes = Buffer.from(step.proof, 'base64');
    bytes[bytes.length - 1]! ^= 1;
    step.proof = bytes.toString('base64');
  },
  'the proof comes from the other expire': (f) => {
    const other = f.run.steps.find((s) => s.act === 'Act 2' && s.call?.fn === 'expire');
    assert.ok(other?.proof);
    expireStep(f).proof = other.proof;
  },
  'the envelope and result come from the other expire': (f) => {
    const step = expireStep(f);
    const other = f.run.steps.find((s) => s.act === 'Act 2' && s.call?.fn === 'expire');
    assert.ok(other?.proof);
    const { envelope_xdr, result_xdr } = f.transactions[other.tx]!;
    Object.assign(f.transactions[step.tx]!, { envelope_xdr, result_xdr });
    step.proof = other.proof;
  },
  'the strike is left out of the saved run': (f) => {
    const { tx } = expireStep(f);
    f.run.steps = f.run.steps.filter((s) => s.tx !== tx);
  },
  'the saved strike time is wrong': (f) => { f.run.strikeAt += 1; },
  'the strike is pinned on the honest seller': (f) => { f.run.sellers[0]!.address = f.run.sellers[1]!.address; },
  'a refusal is left out': (f) => {
    const index = f.run.steps.findIndex((s) => s.call?.answer === 'Refused(SellerRed)');
    f.run.steps.splice(index, 1);
  },
  'a delivered record is changed': (f) => { f.run.records[0]!.record.price = { Int: '9' }; },
  'a fee is changed': (f) => { f.run.steps[0]!.fee = '1'; },
};
for (const [what, change] of Object.entries(forgeries)) {
  test(`after expiry it fails if ${what}`, async () => {
    const { failed, output } = await checkAt(MONTHS_LATER, { change });
    assert.ok(failed > 0, output);
  });
}
