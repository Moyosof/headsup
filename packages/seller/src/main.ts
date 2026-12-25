// npm run seller                 an honest seller, on http://127.0.0.1:4020
// npm run seller -- --faulty     one that accepts orders and then sends junk
import { checkTestnet, fundFromFriendbot, loadDeployment, loadOrCreateKey } from '@headsup/sdk';
import { Seller } from './index.ts';

try {
  await checkTestnet();
  const behaviour = process.argv.includes('--faulty') ? 'faulty' : 'honest';
  const { key } = loadOrCreateKey(`seller-${behaviour}`);
  await fundFromFriendbot(key.publicKey());
  const seller = new Seller({
    behaviour,
    key,
    escrow: loadDeployment().escrow.id,
    price: 1_000_000n,
    deliverWithin: 120,
    port: behaviour === 'honest' ? 4020 : 4021,
    onStep: ({ what, orderId, ok, hash }) => console.log(`${what} order ${orderId}: ${ok ? 'ok' : 'rejected'} ${hash}`),
    onProblem: (problem) => console.error(problem),
  });
  console.log(`Test seller (${behaviour}, made-up prices) ${key.publicKey()} at ${await seller.start()}`);
  process.once('SIGINT', () => void seller.stop());
  process.once('SIGTERM', () => void seller.stop());
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
