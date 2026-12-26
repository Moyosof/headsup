// The off-chain half of a purchase: asking a seller for its price, and telling it about an order.
// The quote is "402-style": it answers with status 402 and JSON terms. It does not follow x402.
import type { FieldKind, Quote } from './terms.ts';

const KINDS: FieldKind[] = ['Int', 'Text', 'Blob', 'Time'];

const matches = (value: unknown, pattern: RegExp) => typeof value === 'string' && pattern.test(value);
const isWhole = (value: unknown) => matches(value, /^-?\d{1,39}$/);

/** Checks the shape of a quote. A quote comes from a stranger, so nothing in it is taken on trust. */
export function parseQuote(value: unknown): Quote {
  const quote = value as Quote;
  const sound =
    typeof quote === 'object' && quote !== null &&
    matches(quote.seller, /^G[A-Z2-7]{55}$/) &&
    matches(quote.token, /^C[A-Z2-7]{55}$/) &&
    isWhole(quote.amount) &&
    Number.isSafeInteger(quote.acceptWithin) &&
    Number.isSafeInteger(quote.deliverWithin) &&
    (quote.description === undefined || (typeof quote.description === 'string' && quote.description.length <= 1_000)) &&
    Array.isArray(quote.rules) &&
    quote.rules.every(
      (rule) =>
        matches(rule?.name, /^\w{1,32}$/) && KINDS.includes(rule.kind) && isWhole(rule.min) && isWhole(rule.max),
    );
  if (!sound) throw new Error('the seller sent a quote that makes no sense');
  return quote;
}

const limits = (ms: number) => ({ signal: AbortSignal.timeout(ms), redirect: 'error' as const });

/** A quote is small. A stranger's server must not be able to fill our memory. */
async function readSmallJson(response: Response, most = 65_536): Promise<unknown> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += part.length;
    if (size > most) throw new Error('the seller sent far too much data');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

export async function fetchQuote(sellerUrl: string, patienceMs = 90_000): Promise<Quote> {
  const response = await fetch(new URL('/quote', sellerUrl), limits(patienceMs));
  if (response.status !== 402) throw new Error(`the seller answered ${response.status}, not a 402 quote`);
  return parseQuote(((await readSmallJson(response)) as { quote?: unknown } | null)?.quote);
}

/** Tells the seller that an order is waiting. The seller reads the terms from the chain, not from us. */
export async function notifySeller(sellerUrl: string, orderId: bigint, patienceMs = 90_000): Promise<void> {
  const response = await fetch(new URL('/orders', sellerUrl), {
    ...limits(patienceMs),
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orderId: String(orderId) }),
  });
  if (!response.ok) throw new Error(`the seller would not take order ${orderId}: ${await response.text()}`);
}
