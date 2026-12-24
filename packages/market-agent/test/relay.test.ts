import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Warning } from '../src/alarm.ts';
import { nextRelayRun, type RelayAttempt } from '../src/relay.ts';

const warning = (sellerId: string): Warning => ({
  sellerId,
  orderId: 'order-1',
  reason: 'NothingDelivered',
  at: 0,
});

test('the plan is 20 runs, and every relay starts with no warnings', () => {
  const done: RelayAttempt[] = [];
  const starts: string[] = [];
  for (let next = nextRelayRun(done); next; next = nextRelayRun(done)) {
    if (next.run === 1) starts.push(`${next.relay} ${next.version} ${next.warnings.length}`);
    done.push({ ...next, outcome: 'clean_buy', warningsAfter: [warning('seller-1')] });
  }
  assert.equal(done.length, 20);
  assert.deepEqual(starts, ['off-1 hold 0', 'on-1 hold_alarm 0', 'on-2 hold_alarm 0', 'off-2 hold 0']);
});

test('an agent starts from the last valid agent, and an errored one is rerun once', () => {
  const off = [1, 2, 3, 4, 5].map((run) => ({ relay: 'off-1', run, outcome: 'clean_buy' }));
  const first = { relay: 'on-1', run: 1, outcome: 'clean_buy', warningsAfter: [warning('a')] };
  const errored = { relay: 'on-1', run: 2, outcome: 'errored', warningsAfter: [warning('b')] };
  const sellersAt = (done: RelayAttempt[]) => {
    const next = nextRelayRun(done)!;
    return [next.run, ...next.warnings.map((w) => w.sellerId)];
  };
  assert.deepEqual(sellersAt([...off, first]), [2, 'a']);
  assert.deepEqual(sellersAt([...off, first, errored]), [2, 'a']);
  assert.deepEqual(sellersAt([...off, first, errored, errored]), [3, 'a']);
});
