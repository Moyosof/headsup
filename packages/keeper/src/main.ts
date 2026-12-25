// npm run keeper            watch the escrow until stopped
// npm run keeper -- --once  look once and exit
import { join } from 'node:path';
import { checkTestnet, fundFromFriendbot, keepAlive, loadDeployment, loadOrCreateKey } from '@headsup/sdk';
import { Keeper, testnetChain } from './index.ts';

const once = process.argv.includes('--once');
const recordsDir = join(import.meta.dirname, '../../../records');
const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

try {
  await checkTestnet();
  const deployment = loadDeployment();
  const { key } = loadOrCreateKey('keeper');
  await fundFromFriendbot(key.publicKey());
  log(`Keeper ${key.publicKey()} is watching escrow ${deployment.escrow.id}`);

  const kept = await keepAlive(deployment, [], key);
  if (kept) log(`paid ${Number(kept.fee) / 1e7} XLM to keep the contracts stored: ${kept.hash}`);

  const keeper = new Keeper(testnetChain(deployment, key, recordsDir), {
    onStep: ({ job, orderId, hash }) => log(`${job} order ${orderId}: ${hash}`),
    onProblem: (problem) => log(`problem, will try again: ${problem}`),
  });
  if (once) {
    await keeper.tick();
  } else {
    const stop = new AbortController();
    process.once('SIGINT', () => stop.abort());
    process.once('SIGTERM', () => stop.abort());
    await keeper.run(stop.signal);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
