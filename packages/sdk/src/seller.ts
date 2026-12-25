import type { Keypair } from '@stellar/stellar-sdk';
import { escrowAt } from './deployment.ts';
import { type Sent, callOptions, ledgerNow, send } from './network.ts';
import { readOrder } from './storage.ts';
import { type Delivery, type Quote, sorted, verifyTerms } from './terms.ts';

/**
 * How far in the past sellers date their records. Contracts reject a time in the future, and their
 * clock is the ledger's, which runs a few seconds behind.
 */
const STAMP_BEFORE_SECS = 5;

/** The time to put in a record: a few seconds before the latest ledger closed. */
export async function recordTime(): Promise<number> {
  return (await ledgerNow()).time - STAMP_BEFORE_SECS;
}

/** The order does not match the seller's own quote, so the seller must not sign it. */
export class WrongTerms extends Error {
  override name = 'WrongTerms';
}

/** Accepts an order, but only if its terms on-chain are exactly the ones this seller quoted. */
export async function accept(escrow: string, seller: Keypair, id: bigint, quote: Quote): Promise<Sent<void>> {
  const [order, { time }] = await Promise.all([readOrder(escrow, id), ledgerNow()]);
  const problems = verifyTerms(order, quote, time);
  if (problems.length) throw new WrongTerms(`order ${id}: ${problems.join('; ')}`);
  return send('accept', seller, () => escrowAt(escrow, seller.publicKey()).accept({ id }, callOptions));
}

/** Sends a record. The result is false if the contract rejected it. The seller may then try again. */
export function deliver(escrow: string, seller: Keypair, id: bigint, record: Delivery): Promise<Sent<boolean>> {
  return send('deliver', seller, () =>
    escrowAt(escrow, seller.publicKey()).deliver({ id, record: sorted(record) }, callOptions),
  );
}

/** Delivers a failed order for free within a day, which removes its strike. */
export function cure(escrow: string, seller: Keypair, id: bigint, record: Delivery): Promise<Sent<boolean>> {
  return send('cure', seller, () =>
    escrowAt(escrow, seller.publicKey()).cure({ id, record: sorted(record) }, callOptions),
  );
}
