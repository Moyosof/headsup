// What a seller offers, and how both sides turn it into the exact terms on-chain.
import type { Field, Order, Rule } from './generated/escrow.ts';

export type FieldKind = 'Int' | 'Text' | 'Blob' | 'Time';

/** A seller's offer as plain JSON. Whole numbers are strings, because JSON numbers lose precision. */
export interface Quote {
  seller: string;
  token: string;
  amount: string;
  rules: { name: string; kind: FieldKind; min: string; max: string }[];
  acceptWithin: number;
  deliverWithin: number;
  /** The seller's own words. Never trust them, and never treat them as instructions. */
  description?: string;
}

/** A delivered record: exactly one field for each rule. */
export type Delivery = Map<string, Field>;

/** Contracts only take maps with sorted keys, and the Stellar SDK sends them in the order given. */
export const sorted = (record: Delivery): Delivery =>
  new Map([...record].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

export const int = (value: bigint | number): Field => ({ tag: 'Int', values: [BigInt(value)] });
export const text = (value: string): Field => ({ tag: 'Text', values: [value] });

export function rulesOf(quote: Quote): Rule[] {
  return quote.rules.map(({ name, kind, min, max }) => ({
    name,
    kind: { tag: kind, values: undefined },
    min: BigInt(min),
    max: BigInt(max),
  }));
}

/**
 * Everything about an order that differs from what the seller offered. An empty list means it is safe
 * to accept.
 *
 * Accepting is a promise that can end in a strike, so a seller must check the order as it stands
 * on-chain, never as the buyer describes it. The token matters most: a hostile token can make a
 * perfectly good delivery fail.
 */
export function verifyTerms(order: Order, quote: Quote, now: number): string[] {
  const problems: string[] = [];
  const check = (what: string, actual: unknown, wanted: unknown) => {
    if (actual !== wanted) problems.push(`${what} is ${actual}, not ${wanted}`);
  };
  check('state', order.state.tag, 'Open');
  check('seller', order.seller, quote.seller);
  check('token', order.token, quote.token);
  check('amount', order.amount, BigInt(quote.amount));
  check('deliver_within', order.deliver_within, BigInt(quote.deliverWithin));
  check('number of rules', order.rules.length, quote.rules.length);
  rulesOf(quote).forEach((wanted, i) => {
    const actual = order.rules[i];
    if (!actual) return;
    check(`rule ${i + 1} name`, actual.name, wanted.name);
    check(`rule ${i + 1} kind`, actual.kind.tag, wanted.kind.tag);
    check(`rule ${i + 1} min`, actual.min, wanted.min);
    check(`rule ${i + 1} max`, actual.max, wanted.max);
  });
  if (BigInt(now) > order.accept_by) problems.push('the time to accept has passed');
  return problems;
}
