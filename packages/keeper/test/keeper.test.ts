import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Order } from '@headsup/sdk';
import { type Chain, type Job, Keeper, isSettled, jobFor } from '../src/index.ts';

const order = (tag: Order['state']['tag'], changes: Partial<Order> = {}): Order => ({
  buyer: 'buyer',
  seller: 'seller',
  token: 'token',
  amount: 1n,
  rules: [],
  accept_by: 100n,
  deliver_within: 50n,
  due: tag === 'Open' ? 0n : 200n,
  state: { tag, values: undefined },
  bad_attempts: 0,
  owed_to: undefined,
  unreported: false,
  ...changes,
});

/** A made-up chain. `alarmUp` and `payoutsWork` decide whether jobs succeed. */
class FakeChain implements Chain {
  time = 0;
  alarmUp = true;
  payoutsWork = true;
  jobs: string[] = [];
  looks: number[] = [];
  #orders: Order[];

  constructor(...orders: Order[]) {
    this.#orders = orders;
  }

  now = async () => ({ sequence: 50_000 + this.time, time: this.time });
  lastOrderId = async () => BigInt(this.#orders.length);
  orders = async (ids: bigint[]) => new Map(ids.map((id) => [id, { ...this.#orders[Number(id) - 1]! }]));

  async run(job: Job, id: bigint) {
    this.jobs.push(`${job} ${id}`);
    const target = this.#orders[Number(id) - 1]!;
    if (job === 'expire') {
      target.unreported = target.state.tag === 'Accepted' && !this.alarmUp;
      target.state = { tag: target.state.tag === 'Open' ? 'Lapsed' : 'Failed', values: undefined };
      if (!this.payoutsWork) target.owed_to = 'buyer';
    } else if (job === 'report') {
      if (!this.alarmUp) throw new Error('AlarmUnavailable');
      target.unreported = false;
    } else {
      if (!this.payoutsWork) throw new Error('transfer failed');
      target.owed_to = undefined;
    }
    return { hash: 'hash', ledger: 1, fee: 1n };
  }

  async saveRecords(fromLedger: number) {
    this.looks.push(fromLedger);
    return 0;
  }
}

test('an order is overdue one second after its deadline and not before', () => {
  assert.equal(jobFor(order('Open'), 100), undefined);
  assert.equal(jobFor(order('Open'), 101), 'expire');
  assert.equal(jobFor(order('Accepted'), 200), undefined);
  assert.equal(jobFor(order('Accepted'), 201), 'expire');
});

test('a finished order is settled only when nothing is owed or unreported', () => {
  for (const tag of ['Delivered', 'Lapsed', 'Failed', 'Cured'] as const) {
    assert.equal(isSettled(order(tag)), true);
    assert.equal(isSettled(order(tag, { unreported: true })), false);
    assert.equal(isSettled(order(tag, { owed_to: 'buyer' })), false);
  }
  assert.equal(isSettled(order('Open')), false);
  assert.equal(isSettled(order('Accepted')), false);
});

test('the keeper expires what is overdue, once, and leaves the rest alone', async () => {
  const chain = new FakeChain(order('Open'), order('Accepted'), order('Delivered'));
  const keeper = new Keeper(chain);
  await keeper.tick();
  assert.deepEqual(chain.jobs, []);
  chain.time = 150;
  await keeper.tick();
  assert.deepEqual(chain.jobs, ['expire 1']);
  chain.time = 300;
  await keeper.tick();
  await keeper.tick();
  assert.deepEqual(chain.jobs, ['expire 1', 'expire 2']);
});

test('a strike the alarm missed is reported in the same round, and again until it works', async () => {
  const chain = new FakeChain(order('Accepted'));
  const problems: string[] = [];
  const keeper = new Keeper(chain, { onProblem: (problem) => problems.push(problem) });
  chain.alarmUp = false;
  chain.time = 300;
  await keeper.tick();
  assert.deepEqual(chain.jobs, ['expire 1', 'report 1']);
  assert.equal(problems.length, 1);

  chain.alarmUp = true;
  chain.time = 310; // still resting after the failure
  await keeper.tick();
  assert.equal(chain.jobs.length, 2);
  chain.time = 400;
  await keeper.tick();
  assert.deepEqual(chain.jobs.slice(2), ['report 1']);
  chain.time = 500;
  await keeper.tick();
  assert.equal(chain.jobs.length, 3);
});

test('a dodged strike left by someone else is reported', async () => {
  const chain = new FakeChain(order('Failed', { unreported: true }));
  await new Keeper(chain).tick();
  assert.deepEqual(chain.jobs, ['report 1']);
});

test('a stuck payout is claimed, and does not hold back a report', async () => {
  const chain = new FakeChain(order('Accepted'), order('Failed', { owed_to: 'buyer' }));
  chain.payoutsWork = false;
  chain.alarmUp = false;
  chain.time = 300;
  const keeper = new Keeper(chain);
  await keeper.tick();
  assert.deepEqual(chain.jobs, ['expire 1', 'report 1', 'claim 1', 'claim 2']);
  chain.payoutsWork = true;
  chain.alarmUp = true;
  chain.time = 400;
  chain.jobs = [];
  await keeper.tick();
  assert.deepEqual(chain.jobs, ['report 1', 'claim 1', 'claim 2']);
});

test('no ledgers are skipped when looking for delivered records', async () => {
  const chain = new FakeChain();
  const keeper = new Keeper(chain);
  await keeper.tick();
  chain.time = 100;
  await keeper.tick();
  await keeper.tick();
  assert.deepEqual(chain.looks, [50_000 - 8_640, 49_995, 50_095]);
});
