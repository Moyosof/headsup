// Checks a saved run against the network. It gives the same proof on any later day: every contract
// answer comes from Horizon's permanent history, and only today's state is read from the contracts.
import {
  NATIVE_XLM,
  type ContractEvent,
  type Level,
  type ProvenCall,
  type RecordedTransaction,
  type State,
  type Stats,
  openProof,
  plainRecord,
} from '@headsup/sdk';
import { type SavedRun, type SavedStep, xlm } from './saved-run.ts';

/** The network as `verify` sees it, so that tests can stand in for it. */
export interface Chain {
  /** The latest ledger's time, in unix seconds. */
  now(): Promise<number>;
  transaction(tx: string): Promise<RecordedTransaction | undefined>;
  order(id: bigint): Promise<{ state: { tag: State['tag'] }; buyer: string; seller: string }>;
  balance(address: string): Promise<bigint>;
  level(seller: string): Promise<{ level: Level['tag']; stats: Stats }>;
}

const AT_ONCE = 4;

export async function checkRun(run: SavedRun, chain: Chain, log: (line: string) => void) {
  let passed = 0;
  let failed = 0;
  const check = (what: string, ok: boolean, detail = '') => {
    if (ok) passed++;
    else failed++;
    if (!ok || detail) log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`);
  };

  const [faulty, honest] = run.sellers;
  if (!faulty || !honest) throw new Error('the saved run has no sellers');

  log(`Transactions (${run.steps.length})`);
  const calls = new Map<string, ProvenCall & { time: number; ledger: number }>();
  await inBatches(run.steps, async (step) => {
    const recorded = await chain.transaction(step.tx);
    const { problem, call } = checkStep(step, recorded);
    check(step.what, !problem, problem);
    if (call && recorded) calls.set(step.tx, { ...call, time: unix(recorded.created_at), ledger: recorded.ledger });
  });
  log(`  ${run.steps.length} looked up, ${calls.size} contract answers proven`);

  log('\nOrders');
  await inBatches(run.orders, async ({ id, guard, seller, finalState }) => {
    const order = await chain.order(BigInt(id));
    const same = order.state.tag === finalState && order.buyer === guard && order.seller === seller;
    check(`order ${id}`, same, order.state.tag);
  });

  log('\nMoney');
  await inBatches(run.guards, async ({ name, address, before, after }) => {
    const now = await chain.balance(address);
    check(`${name}'s guard`, String(now) === after, `${xlm(now)} XLM (started with ${xlm(before)})`);
  });

  log('\nThe strike, proven from the recorded transactions');
  const order = run.orders.find(({ seller }) => seller === faulty.address);
  const struck = [...calls.values()].find(({ contract, fn, events }) =>
    contract === run.escrow && fn === 'expire' && order !== undefined &&
    events.some((event) => isStrike(event, run, faulty.address, order)));
  check(
    'strike on the faulty seller',
    struck?.time === run.strikeAt,
    struck
      ? `order ${order?.id}, invalid delivery, witnessed by the escrow at ${iso(struck.time)}`
      : 'no recorded transaction proves it',
  );
  const refund = struck?.events.some(({ contract, name, topics, data }) =>
    contract === NATIVE_XLM && name === 'transfer' && topics[0] === run.escrow && topics[1] === order?.guard && data === priceOf(calls, run, order?.id));
  check('refund', refund === true, refund ? 'sent to the buyer in the same transaction' : 'not in the same transaction');
  const others = run.guards.filter(({ address }) => address !== order?.guard);
  const refusals = others.filter(({ address }) =>
    [...calls.values()].some(({ contract, ledger, events }) =>
      contract === address && struck !== undefined && ledger >= struck.ledger && events.some((event) => isRefusal(event, address, faulty.address))));
  check('refusals', others.length > 0 && refusals.length === others.length, `${refusals.length} of the ${others.length} other guards then refused this seller`);

  log('\nThe alarm today');
  const [bad, good] = [await chain.level(faulty.address), await chain.level(honest.address)];
  const expires = run.strikeAt + run.strikeTtlSecs;
  const life = duration(run.strikeTtlSecs);
  if ((await chain.now()) < expires) {
    check('faulty seller', bad.level === 'Red' && bad.stats.live_strikes === 1, `${bad.level}. The strike is live until ${iso(expires)}`);
  } else {
    const clear = bad.level === 'New' && bad.stats.live_strikes === 0;
    check('faulty seller', clear, clear
      ? `${bad.level}, because the strike HAS EXPIRED, as designed`
      : `${bad.level}, but the strike should have expired at ${iso(expires)}`);
    if (clear) {
      log(`       Strikes last ${life}. This one ended at ${iso(expires)}, so guards no longer refuse this seller.`);
      if (struck) log('       That it happened is still proven, by the recorded transactions above.');
    }
  }
  check('honest seller', good.level === 'New' && good.stats.delivered === 1 && good.stats.live_strikes === 0, `${good.level}, ${good.stats.delivered} paid delivery, ${good.stats.live_strikes} live strikes`);

  log('\nDelivered records');
  for (const { orderId, how, record, tx } of run.records) {
    const proven = calls.get(tx)?.events.find(({ contract, name, topics }) =>
      contract === run.escrow && name === how && String(topics[0]) === orderId);
    const published = proven && plainRecord((proven.data as { record: Parameters<typeof plainRecord>[0] }).record);
    check(`order ${orderId}`, published !== undefined && JSON.stringify(published) === JSON.stringify(record), JSON.stringify(record));
  }

  return { passed, failed };
}

/** Checks that a transaction succeeded, cost what we say, called what we say and got the answer we say. */
function checkStep(step: SavedStep, recorded?: RecordedTransaction): { problem: string; call?: ProvenCall } {
  const { tx, ledger, fee, paidBy, call, proof } = step;
  if (!recorded) return { problem: `${tx} was not found` };
  if (recorded.hash !== tx || !recorded.successful) return { problem: `${tx} failed` };
  if (recorded.ledger !== ledger) return { problem: `${tx} is in ledger ${recorded.ledger}` };
  if (String(recorded.fee_charged) !== fee) return { problem: `the fee was ${recorded.fee_charged}, not ${fee}` };
  if (recorded.fee_account !== paidBy) return { problem: `the fee was paid by ${recorded.fee_account}` };
  if (!call) return { problem: '' };
  if (!proof) return { problem: 'it was saved without proof of its answer' };
  let proven: ProvenCall;
  try {
    proven = openProof(recorded, proof);
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
  if (proven.contract !== call.contract || proven.fn !== call.fn) return { problem: `${tx} did not call ${call.fn} on ${call.contract}` };
  const answer = describe(proven.fn, proven.answer);
  if (answer !== call.answer) return { problem: `the answer was ${answer}, not ${call.answer}` };
  return { problem: '', call: proven };
}

/** The same short text that the demo saved for each kind of answer. */
function describe(fn: string, value: unknown): string {
  if (fn === 'buy') {
    const [tag, inner] = value as [string, unknown];
    return tag === 'Held' ? `Held(${inner})` : tag === 'Refused' ? `Refused(${(inner as string[])[0]})` : tag;
  }
  if (fn === 'deliver' || fn === 'cure') return String(value);
  return fn === 'accept' ? 'accepted' : 'done';
}

function isStrike({ contract, name, topics, data }: ContractEvent, run: SavedRun, seller: string, order: { id: string; guard: string }) {
  if (contract !== run.alarm || name !== 'strike_recorded') return false;
  const { buyer, order_id, reason } = data as { buyer: string; order_id: bigint; reason: [string] };
  return topics[0] === run.escrow && topics[1] === seller && buyer === order.guard
    && String(order_id) === order.id && reason[0] === 'InvalidDelivery';
}

function isRefusal({ contract, name, topics, data }: ContractEvent, guard: string, seller: string) {
  return contract === guard && name === 'refused' && topics[0] === seller && (data as { why: [string] }).why[0] === 'SellerRed';
}

/** What was paid for an order, from the `opened` event of its purchase. */
function priceOf(calls: Map<string, ProvenCall>, run: SavedRun, id?: string): bigint | undefined {
  for (const { events } of calls.values()) {
    const opened = events.find(({ contract, name, topics }) => contract === run.escrow && name === 'opened' && String(topics[0]) === id);
    if (opened) return (opened.data as { amount: bigint }).amount;
  }
  return undefined;
}

async function inBatches<T>(items: T[], work: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += AT_ONCE) await Promise.all(items.slice(i, i + AT_ONCE).map(work));
}

const unix = (time: string) => Date.parse(time) / 1_000;
const iso = (seconds: number) => new Date(seconds * 1_000).toISOString();
const duration = (seconds: number) => (seconds % 86_400 === 0 ? `${seconds / 86_400} days` : `${seconds} seconds`);
