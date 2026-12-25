// npm run verify: rechecks the saved run against testnet. It only reads, and needs no keys.
import { NATIVE_XLM, balanceOf, checkTestnet, ledgerNow, levelOf, readOrder, recordedTransaction } from '@headsup/sdk';
import { checkRun } from './check-run.ts';
import { loadRun } from './saved-run.ts';

try {
  const run = loadRun();
  console.log(`Rechecking the run of ${run.startedAt} on Stellar testnet. Reading only, no keys.\n`);
  await checkTestnet();
  const { passed, failed } = await checkRun(run, {
    now: async () => (await ledgerNow()).time,
    transaction: recordedTransaction,
    order: (id) => readOrder(run.escrow, id),
    balance: (address) => balanceOf(NATIVE_XLM, address),
    level: (seller) => levelOf(run.alarm, run.escrow, seller),
  }, console.log);
  console.log(`\n${passed} checks passed, ${failed} failed.`);
  if (failed) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
