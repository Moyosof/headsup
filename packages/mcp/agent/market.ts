// A small market on testnet: two test sellers of ours with made-up data, and a way to earn a real warning.
import { Keypair } from '@stellar/stellar-sdk';
import { type Caps, fundFromFriendbot, levelOf, loadDeployment, saveKeys } from '@headsup/sdk';
import { Seller, type SellerOptions, type Step } from '@headsup/seller';
import { testnetChain } from '../src/chain.ts';
import { Journal } from '../src/journal.ts';
import { Tools } from '../src/tools.ts';
import { createWallet, journalFile } from '../src/wallet.ts';
import { txUrl } from '../src/words.ts';

export const XLM = 10_000_000n;
export const CAPS: Caps = { per_order: XLM, per_day: 3n * XLM, new_seller: XLM, amber: 0n, instant: 0n };

export interface Shop {
  name: string;
  seller: Seller;
  key: Keypair;
  address: string;
  url: string;
  steps: Step[];
}

type ShopOptions = Pick<SellerOptions, 'behaviour' | 'price' | 'deliverWithin' | 'description'>;

export async function openShop(name: string, options: ShopOptions, log: (line: string) => void): Promise<Shop> {
  const key = Keypair.random();
  const address = key.publicKey();
  saveKeys(`shop-${address.slice(-8)}.json`, { [name]: key });
  await fundFromFriendbot(address);
  const steps: Step[] = [];
  const seller = new Seller({
    ...options,
    key,
    escrow: loadDeployment().escrow.id,
    onStep: (step) => {
      steps.push(step);
      log(`  (${name}: ${step.what} order ${step.orderId}${step.ok ? '' : ', rejected by the contract'}) ${txUrl(step.hash)}`);
    },
    onProblem: (problem) => log(`  (${name}: ${problem})`),
  });
  return { name, seller, key, address, url: await seller.start(), steps };
}

export async function newWallet(name: string, caps: Caps = CAPS, funds = 5n * XLM) {
  const wallet = await createWallet(name, caps, funds);
  const journal = new Journal(journalFile(name));
  const { strikeTtlSecs } = loadDeployment().alarm;
  const tools = new Tools({ guard: wallet.guard, strikeTtlSecs, chain: testnetChain(wallet), journal });
  return { name, ...wallet, journal, tools };
}

/**
 * Earns `shop` a real warning the only way there is: another buyer orders, the shop accepts and sends junk,
 * the deadline passes, and the escrow records a strike. Nothing is written to the alarm by us.
 */
export async function earnWarning(shop: Shop, buyer: Awaited<ReturnType<typeof newWallet>>, log: (line: string) => void) {
  const { quote } = shop.seller;
  log(await buyer.tools.buy({ seller_url: shop.url, seller: shop.address, amount_xlm: String(Number(quote.amount) / 1e7) }));
  const order = buyer.journal.entries().at(-1);
  if (order?.state !== 'held') throw new Error('the first buyer could not buy');
  const giveUpAt = Date.now() + 240_000;
  for (;;) {
    const status = await buyer.tools.orderStatus(order.orderId!, 45);
    if (status.includes('FAILED')) {
      log(status);
      break;
    }
    if (Date.now() > giveUpAt) throw new Error(`the first order did not fail: ${status}`);
  }
  const { alarm, escrow } = loadDeployment();
  const { level, stats } = await levelOf(alarm.id, escrow.id, shop.address);
  if (level !== 'Red') throw new Error(`the alarm says ${level}, not Red`);
  return { orderId: order.orderId!, buyTx: order.signed.hash, strikeAt: Number(stats.last_strike_at) };
}
