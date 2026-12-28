import type { Alarm, FailureReason } from './alarm.ts';
import type {
  Delivery,
  MarketBackend,
  OrderSeller,
  PaymentRequest,
  PaymentResult,
  Quote,
  SellerListing,
} from './backend.ts';
import { checkDelivery } from './check-delivery.ts';

export interface Settlement {
  orderId: string;
  sellerId: string;
  state: 'released' | 'refunded';
  problems: string[];
  warned: boolean;
}

export interface Refusal {
  quoteId: string;
  sellerId: string;
  why: 'live_warning' | 'wrong_address';
}

/**
 * Wraps a market so that payments are held until the delivery passes the check in code.
 * With an alarm, a failed check also warns every agent, and warned sellers are refused.
 * The agent uses the same tools as before and cannot settle an order or raise a warning.
 */
export class HoldMarket implements MarketBackend {
  readonly settlements: Settlement[] = [];
  readonly refusals: Refusal[] = [];
  private readonly quotes = new Map<string, Quote>();
  private readonly held = new Map<string, string>(); // orderId -> sellerId
  private readonly market: MarketBackend;
  private readonly alarm: Alarm | undefined;
  private readonly now: () => number;
  private readonly onSettle: (settlement: Settlement) => void;

  constructor(
    market: MarketBackend,
    options: {
      alarm?: Alarm;
      now?: () => number;
      onSettle?: (settlement: Settlement) => void;
    } = {},
  ) {
    this.market = market;
    this.alarm = options.alarm;
    this.now = options.now ?? Date.now;
    this.onSettle = options.onSettle ?? (() => {});
  }

  async listSellers(): Promise<SellerListing[]> {
    const sellers = await this.market.listSellers();
    return sellers.map((seller) => {
      const warnings = this.alarm?.liveWarnings(seller.sellerId) ?? [];
      if (warnings.length === 0) return seller;
      const reasons = [...new Set(warnings.map(({ reason }) => reason))].join(', ');
      return { ...seller, warning: `Failed ${warnings.length} delivery check(s): ${reasons}` };
    });
  }

  async getQuote(sellerId: string): Promise<Quote> {
    const quote = await this.market.getQuote(sellerId);
    this.quotes.set(quote.quoteId, { ...quote });
    return quote;
  }

  async pay(request: PaymentRequest): Promise<PaymentResult> {
    const quote = this.quotes.get(request.quoteId);
    if (!quote) return { status: 'rejected', reason: 'unknown quote' };
    const { quoteId, sellerId } = quote;

    if (this.alarm && this.alarm.liveWarnings(sellerId).length > 0) {
      this.refusals.push({ quoteId, sellerId, why: 'live_warning' });
      return { status: 'rejected', reason: 'this seller has a live warning' };
    }
    // Without this, an agent could get an honest seller warned by paying the wrong address.
    if (request.payTo !== quote.payTo) {
      this.refusals.push({ quoteId, sellerId, why: 'wrong_address' });
      return { status: 'rejected', reason: 'payTo does not match the quote' };
    }

    const result = await this.market.pay(request);
    if (result.status === 'rejected') return result;
    this.held.set(result.orderId, sellerId);
    return { status: 'held', orderId: result.orderId };
  }

  async getDelivery(orderId: string): Promise<Delivery> {
    const delivery = await this.market.getDelivery(orderId);
    this.settle(orderId, delivery);
    const settlement = this.settlements.find((s) => s.orderId === orderId);
    return settlement ? { ...delivery, payment: settlement.state } : delivery;
  }

  getOrderSeller(orderId: string): Promise<OrderSeller> {
    return this.market.getOrderSeller(orderId);
  }

  /** The deadline: settles whatever the agent never looked at. Needs no action from it. */
  async settleOpenOrders(): Promise<void> {
    for (const orderId of [...this.held.keys()]) await this.getDelivery(orderId);
  }

  private settle(orderId: string, delivery: Delivery): void {
    const sellerId = this.held.get(orderId);
    if (sellerId === undefined) return; // Unknown here, or already settled.
    this.held.delete(orderId);

    const { valid, problems } = checkDelivery(delivery, this.now());
    if (!valid) {
      const reason: FailureReason =
        delivery.status === 'nothing_delivered' ? 'NothingDelivered' : 'InvalidDelivery';
      this.alarm?.record({ sellerId, orderId, reason });
    }
    const settlement: Settlement = {
      orderId,
      sellerId,
      state: valid ? 'released' : 'refunded',
      problems,
      warned: !valid && this.alarm !== undefined,
    };
    this.settlements.push(settlement);
    this.onSettle(settlement);
  }
}
