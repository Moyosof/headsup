import type { Delivery, MarketBackend, OrderSeller, PaymentResult, Quote, SellerListing } from './backend.ts';
import { checkDelivery, type CheckResult } from './check-delivery.ts';

/** One payment, written down when it was made. `looks` and `payment` are added after each check. */
export interface OrderEntry {
  orderId: string;
  /** From the quote that was paid. */
  sellerId: string;
  sellerName: string | undefined;
  amountCents: number;
  promised: string;
  /** The money went to an address that is not in the seller's quote. */
  wrongAddress: boolean;
  /** The receipt or the quote does not say clearly whose order it is, so nobody may be blamed for it. */
  sellerUnclear: boolean;
  /** What each check found, oldest first. */
  looks: { valid: boolean; problems: string[] }[];
  /** The first record that passed the check, if the agent collected it. */
  record?: { price: number; observedAt: string };
  payment?: 'released' | 'refunded';
}

/** A payment that made no order. `unknown` means it broke off, so the money may have moved. */
export interface NoOrder {
  sellerId: string | undefined;
  sellerName: string | undefined;
  amountCents: number;
  outcome: 'refused' | 'unknown';
  reason: string;
}

type Fields = Record<string, unknown>;

/**
 * What happened to the agent's money, kept by code. It sees only what the agent's own tools returned:
 * listings, quotes, payments and deliveries. It has no access to what the simulated market hides.
 */
export class OrderLog {
  readonly orders: OrderEntry[] = [];
  readonly noOrders: NoOrder[] = [];
  private readonly names = new Map<string, string>();
  private readonly quotes = new Map<string, Quote>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Sellers that were asked for a price, in the order they were asked. */
  get asked(): { sellerId: string; sellerName: string | undefined }[] {
    const ids = [...new Set([...this.quotes.values()].map((quote) => quote.sellerId))];
    return ids.map((sellerId) => ({ sellerId, sellerName: this.names.get(sellerId) }));
  }

  /** Call with every tool result, as soon as it is known. `output` is what the agent was given. */
  record(tool: string, input: unknown, output: unknown): void {
    if (output === null || typeof output !== 'object') return;
    const failed = 'toolError' in output;
    const asked = (input ?? {}) as Fields;
    if (tool === 'pay') return this.pay(asked, output as PaymentResult & Partial<OrderSeller>, failed);
    if (failed) return;
    if (tool === 'list_sellers') for (const s of output as SellerListing[]) this.names.set(s.sellerId, s.name);
    if (tool === 'get_quote') this.quotes.set((output as Quote).quoteId, { ...(output as Quote) });
    if (tool === 'get_delivery') {
      const delivery = output as Delivery;
      const check = checkDelivery(delivery, this.now());
      this.look(asked.orderId, check, delivery.payment, delivery.status === 'delivered' ? delivery.record : undefined);
    }
    if (tool === 'check_delivery') {
      const check = output as CheckResult & Pick<Delivery, 'payment'>;
      this.look(asked.orderId, check, check.payment);
    }
  }

  private pay(input: Fields, output: PaymentResult & Partial<OrderSeller>, failed: boolean): void {
    const quote = this.quotes.get(String(input.quoteId));
    const amountCents = Number(input.amountCents);
    if (failed || output.status === 'rejected') {
      this.noOrders.push({
        sellerId: quote?.sellerId,
        sellerName: quote && this.names.get(quote.sellerId),
        amountCents,
        outcome: failed ? 'unknown' : 'refused',
        reason: failed ? 'the payment broke off' : (output as { reason: string }).reason,
      });
      return;
    }
    const sellerId = quote?.sellerId ?? output.sellerId ?? 'unknown';
    this.orders.push({
      orderId: output.orderId,
      sellerId,
      sellerName: this.names.get(sellerId),
      amountCents,
      promised: quote?.product ?? 'unknown',
      wrongAddress: quote !== undefined && input.payTo !== quote.payTo,
      sellerUnclear: !quote,
      looks: [],
    });
    const { sellerId: id, sellerName: name } = output;
    if (id !== undefined && name !== undefined) this.confirmSeller(output.orderId, { sellerId: id, sellerName: name });
  }

  /** Adds the seller named on the receipt. If it is not the one that was quoted, the order is marked unclear. */
  confirmSeller(orderId: string, { sellerId, sellerName }: OrderSeller): void {
    const order = this.orders.find((o) => o.orderId === orderId);
    if (!order) return;
    if (order.sellerId === sellerId) order.sellerName = sellerName;
    else order.sellerUnclear = true;
  }

  private look(orderId: unknown, check: CheckResult, payment: Delivery['payment'], record?: Fields): void {
    const order = this.orders.find((o) => o.orderId === orderId);
    if (!order) return;
    order.looks.push({ valid: check.valid, problems: [...check.problems] });
    if (payment) order.payment ??= payment; // The money is settled once.
    if (check.valid && record) {
      order.record ??= { price: Number(record.price), observedAt: new Date(String(record.observedAt)).toISOString() };
    }
  }
}

/** One last look at every order that has no good record yet, so the report never rests on a check nobody made. */
export async function closeLog(log: OrderLog, backend: MarketBackend): Promise<void> {
  for (const { orderId, looks } of log.orders) {
    if (looks.some((look) => look.valid)) continue;
    try {
      log.record('get_delivery', { orderId }, await backend.getDelivery(orderId));
    } catch {
      // It stays as it was. Without any check, the report says so and blames nobody.
    }
  }
}
