// npm run verify: rechecks the saved run against testnet. It only reads, and needs no keys.
import {
  HORIZON_URL,
  NATIVE_XLM,
  balanceOf,
  checkTestnet,
  findRecords,
  ledgerNow,
  levelOf,
  readOrder,
  server,
  withRetry,
} from '@headsup/sdk';
import { Address, scValToNative } from '@stellar/stellar-sdk';
import { type SavedStep, loadRun, xlm } from './saved-run.ts';

const AT_ONCE = 4;
let passed = 0;
let failed = 0;
const skipped: string[] = [];

function check(what: string, ok: boolean, detail = '') {
  if (ok) passed++;
  else failed++;
  if (!ok || detail) console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`);
}

async function inBatches<T>(items: T[], work: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += AT_ONCE) await Promise.all(items.slice(i, i + AT_ONCE).map(work));
}

/** Checks that a transaction succeeded, called what we say it called, and got the answer we say. */
async function checkStep(step: SavedStep) {
  const { what, tx, ledger, call } = step;
  const found = await withRetry('transaction', () => server.getTransaction(tx));
  if (found.status === 'FAILED') return check(what, false, `${tx} failed`);
  if (found.status === 'NOT_FOUND') return checkOldStep(step);

  if (found.ledger !== ledger) return check(what, false, `${tx} is in ledger ${found.ledger}`);
  if (!call) return check(what, true);
  const v1 = found.envelopeXdr.type === 'envelopeTypeTx' ? found.envelopeXdr.v1 : undefined;
  const body = v1?.tx.operations[0]?.body;
  const invoked =
    body?.type === 'invokeHostFunction' && body.invokeHostFunctionOp.hostFunction.type === 'hostFunctionTypeInvokeContract'
      ? body.invokeHostFunctionOp.hostFunction.invokeContract
      : undefined;
  const contract = invoked && Address.fromScAddress(invoked.contractAddress).toString();
  if (contract !== call.contract || String(invoked?.functionName) !== call.fn) {
    return check(what, false, `${tx} did not call ${call.fn} on ${call.contract}`);
  }
  const answer = found.returnValue && describe(call.fn, scValToNative(found.returnValue));
  check(what, answer === call.answer, answer === call.answer ? '' : `the answer was ${answer}, not ${call.answer}`);
}

/** RPC servers forget transactions after some days. Horizon keeps them, but without the answer. */
async function checkOldStep({ what, tx, ledger, call }: SavedStep) {
  const found = await withRetry('old transaction', async () => {
    const response = await fetch(`${HORIZON_URL}/transactions/${tx}`, { signal: AbortSignal.timeout(20_000) });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`Horizon answered ${response.status}`);
    return (await response.json()) as { successful: boolean; ledger: number };
  });
  check(what, found?.successful === true && found.ledger === ledger, found ? '' : `${tx} was not found`);
  if (call) skipped.push(`the exact answer of "${what}" (too old for the RPC server)`);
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

async function main() {
  const run = loadRun();
  console.log(`Rechecking the run of ${run.startedAt} on Stellar testnet. Reading only, no keys.\n`);
  await checkTestnet();

  console.log(`Transactions (${run.steps.length})`);
  await inBatches(run.steps, checkStep);
  console.log(`  ${run.steps.length} looked up`);

  console.log('\nOrders');
  await inBatches(run.orders, async ({ id, guard, seller, finalState }) => {
    const order = await readOrder(run.escrow, BigInt(id));
    const same = order.state.tag === finalState && order.buyer === guard && order.seller === seller;
    check(`order ${id}`, same, order.state.tag);
  });

  console.log('\nMoney');
  await inBatches(run.guards, async ({ name, address, before, after }) => {
    const now = await balanceOf(NATIVE_XLM, address);
    check(`${name}'s guard`, String(now) === after, `${xlm(now)} XLM (started with ${xlm(before)})`);
  });

  console.log('\nAlarm');
  const { time, sequence } = await ledgerNow();
  const [faulty, honest] = run.sellers;
  if (!faulty || !honest) throw new Error('the saved run has no sellers');
  const [bad, good] = await Promise.all([
    levelOf(run.alarm, run.escrow, faulty.address),
    levelOf(run.alarm, run.escrow, honest.address),
  ]);
  const expires = run.strikeAt + run.strikeTtlSecs;
  if (time < expires) {
    check('faulty seller', bad.level === 'Red' && bad.stats.live_strikes === 1, `${bad.level}, until ${new Date(expires * 1_000).toISOString()}`);
  } else {
    check('faulty seller', bad.level === 'New' && bad.stats.live_strikes === 0, `${bad.level}. Its strike expired after 7 days, as designed`);
  }
  check('honest seller', good.level === 'New' && good.stats.delivered === 1 && good.stats.live_strikes === 0, `${good.level}, 1 paid delivery, no live strike`);

  console.log('\nDelivered records');
  const { oldestLedger } = await withRetry('health', () => server.getHealth());
  for (const record of run.records) {
    if (record.ledger < oldestLedger || record.ledger > sequence) {
      skipped.push(`the record of order ${record.orderId} (the RPC server no longer has its event)`);
      continue;
    }
    const found = await findRecords(run.escrow, record.ledger, BigInt(record.orderId));
    const match = found.some((other) => JSON.stringify(other) === JSON.stringify(record));
    check(`order ${record.orderId}`, match, JSON.stringify(record.record));
  }

  console.log(`\n${passed} checks passed, ${failed} failed, ${skipped.length} could not be rechecked.`);
  for (const what of skipped) console.log(`  not rechecked: ${what}`);
  if (failed) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
