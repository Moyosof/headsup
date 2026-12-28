/** All money is in whole cents, so there are no rounding surprises. */

export interface SellerListing {
  sellerId: string;
  name: string;
  description: string;
  /** Set only when a shared alarm holds a live warning about this seller. */
  warning?: string;
}

export interface Quote {
  quoteId: string;
  sellerId: string;
  product: string;
  priceCents: number;
  payTo: string;
}

export interface PaymentRequest {
  quoteId: string;
  payTo: string;
  amountCents: number;
}

/** `rejected` is a promise that no money moved. If that is unknown, throw instead. */
export type PaymentResult =
  | { status: 'paid'; orderId: string }
  | { status: 'held'; orderId: string }
  | { status: 'rejected'; reason: string };

/** Whose order it is. */
export interface OrderSeller {
  sellerId: string;
  sellerName: string;
}

export type DeliveryRecord = Record<string, string | number>;

/** `payment` is set only when payments are held until the delivery is checked. */
export type Delivery = (
  | { status: 'delivered'; record: DeliveryRecord }
  | { status: 'nothing_delivered' }
) & { payment?: 'released' | 'refunded' };

/**
 * Everything the agent needs from a market. The simulated market implements it
 * today; a Stellar contract client can implement it later.
 */
export interface MarketBackend {
  listSellers(): Promise<SellerListing[]>;
  getQuote(sellerId: string): Promise<Quote>;
  pay(request: PaymentRequest): Promise<PaymentResult>;
  getDelivery(orderId: string): Promise<Delivery>;
  /** From the market's own order record, never from what a seller or the agent says. */
  getOrderSeller(orderId: string): Promise<OrderSeller>;
}
