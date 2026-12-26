import type { Keypair } from '@stellar/stellar-sdk';
import type { Result } from '@stellar/stellar-sdk/contract';
import { alarmAt, guardAt } from './deployment.ts';
import type { Level, Stats } from './generated/alarm.ts';
import { type Caps, Client as Guard, type Decision } from './generated/guard.ts';
import type { State } from './generated/escrow.ts';
import { type Fate, type OnSigned, PASSPHRASE, RPC_URL, type Sent, type Signed, callOptions, fateOf, ledgerNow, read, send, server, sleep } from './network.ts';
import { STRICT_POLICY } from './policy.ts';
import { type SavedRecord, findRecord, saveRecord } from './records.ts';
import { readOrder } from './storage.ts';
import { type Quote, rulesOf } from './terms.ts';

/** What `reporter` has seen of `seller`, and the level a strict guard would give it. */
export async function levelOf(
  alarm: string,
  reporter: string,
  seller: string,
): Promise<{ level: Level['tag']; stats: Stats }> {
  const client = alarmAt(alarm);
  const [level, stats] = await Promise.all([
    read('level', () => client.level({ reporters: [reporter], seller, policy: STRICT_POLICY })),
    read('stats', () => client.stats({ reporter, seller })),
  ]);
  return { level: level.tag, stats };
}

/** What the guard would answer right now. Moves nothing and needs no key. */
export function preview(guard: string, seller: string, token: string, amount: bigint): Promise<Decision> {
  return read('preview', () => guardAt(guard).preview({ seller, token, amount }));
}

/**
 * Asks the agent's guard to buy on the quoted terms. A refusal is a normal answer: it is on-chain, with
 * its reason, and no money has moved.
 */
export function buy(guard: string, agent: Keypair, quote: Quote, onSigned?: OnSigned): Promise<Sent<Decision>> {
  return send('buy', agent, () =>
    guardAt(guard, agent.publicKey()).buy(
      {
        seller: quote.seller,
        token: quote.token,
        amount: BigInt(quote.amount),
        rules: rulesOf(quote),
        accept_within: BigInt(quote.acceptWithin),
        deliver_within: BigInt(quote.deliverWithin),
      },
      callOptions,
    ),
    onSigned,
  );
}

/** What became of a purchase that was signed earlier, for when its answer was lost. */
export async function fateOfBuy(
  guard: string,
  signed: Signed,
): Promise<{ state: 'succeeded'; ledger: number; decision: Decision } | Exclude<Fate, { state: 'succeeded' }>> {
  const fate = await fateOf(signed);
  if (fate.state !== 'succeeded') return fate;
  const answer = guardAt(guard).spec.funcResToNative('buy', fate.returnValue) as Result<Decision>;
  return { state: 'succeeded', ledger: fate.ledger, decision: answer.unwrap() };
}

export interface Outcome {
  state: State['tag'];
  /** Set if the seller delivered. It is already saved to disk. */
  record?: SavedRecord;
}

/**
 * Waits until an order is finished. A delivered record is saved to `recordsDir` at once, because the
 * network soon forgets it. `fromLedger` is the ledger of the purchase.
 *
 * Nothing finishes a late order by itself: a keeper, or anyone else, has to call `expire`.
 */
export async function waitForDelivery(
  escrow: string,
  orderId: bigint,
  options: { fromLedger: number; recordsDir: string; graceSecs?: number },
): Promise<Outcome> {
  for (;;) {
    const order = await readOrder(escrow, orderId);
    const state = order.state.tag;
    if (state === 'Delivered' || state === 'Cured') {
      const record = await findRecord(escrow, orderId, options.fromLedger);
      await saveRecord(options.recordsDir, record);
      return { state, record };
    }
    if (state === 'Failed' || state === 'Lapsed') return { state };
    const deadline = Number(state === 'Open' ? order.accept_by : order.due);
    const { time } = await ledgerNow();
    if (time > deadline + (options.graceSecs ?? 120)) {
      throw new Error(`order ${orderId} is overdue and nobody has called expire. Is a keeper running?`);
    }
    await sleep(2_000);
  }
}

/** Creates a guard: a wallet the agent can spend from, within limits only the owner can change. */
export async function createGuard(
  wasmHash: string,
  owner: Keypair,
  settings: { agent: string; alarm: string; escrow: string; token: string; caps: Caps },
): Promise<Sent<string>> {
  const sent = await send('create guard', owner, () =>
    Guard.deploy(
      { owner: owner.publicKey(), reporters: [settings.escrow], policy: STRICT_POLICY, ...settings },
      { ...callOptions, wasmHash, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE, server, publicKey: owner.publicKey() },
    ),
  );
  return { ...sent, result: (sent.result as Guard).options.contractId };
}
