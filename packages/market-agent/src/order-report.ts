import type { NoOrder, OrderEntry, OrderLog } from './order-log.ts';

export type Outcome = 'delivered' | 'failed' | 'unclear';

export interface ReportLine {
  orderId: string;
  sellerId: string;
  sellerName: string | undefined;
  amountCents: number;
  promised: string;
  outcome: Outcome;
  why: string;
  refundedCents: number;
}

export interface OrderReport {
  orders: ReportLine[];
  /** Payments that made no order. Nobody is blamed for them. */
  noOrders: NoOrder[];
  /** Asked for a price, and nothing else. */
  notUsed: { sellerId: string; sellerName: string | undefined }[];
}

/** The only place that decides whether a seller failed. No model takes part. */
function judge(order: OrderEntry): { outcome: Outcome; why: string } {
  const passed = order.looks.findIndex((look) => look.valid);
  const first = order.looks[0];
  const refunded = order.payment === 'refunded';
  if (order.payment === 'released' || (passed >= 0 && !refunded)) {
    const late = passed > 0 ? ` It did not pass at first: ${first!.problems.join('; ')}.` : '';
    const record = order.record ? ` It says ${order.record.price}, dated ${order.record.observedAt}.` : '';
    return { outcome: 'delivered', why: `the record passed the check.${record}${late}` };
  }
  if (!first) return { outcome: 'unclear', why: 'the delivery was never checked.' };
  if (first.valid) return { outcome: 'unclear', why: 'the money came back although the record passed the check.' };
  const problems = `${first.problems.join('; ') || 'the check did not pass'}.`;
  // Neither of these is the seller's failure, as far as we can prove.
  if (order.wrongAddress) return { outcome: 'unclear', why: `${problems} The money went to an address that is not in the seller's quote.` };
  if (order.sellerUnclear) return { outcome: 'unclear', why: `${problems} The records do not agree on whose order it is.` };
  return { outcome: 'failed', why: problems + (passed > 0 ? ' A good record came later, after the refund.' : '') };
}

export function buildReport(log: OrderLog): OrderReport {
  const used = new Set([...log.orders, ...log.noOrders].map((o) => o.sellerId));
  return {
    orders: log.orders.map((order) => {
      const { orderId, sellerId, sellerName, amountCents, promised } = order;
      const refundedCents = order.payment === 'refunded' ? amountCents : 0;
      return { orderId, sellerId, sellerName, amountCents, promised, ...judge(order), refundedCents };
    }),
    noOrders: [...log.noOrders],
    notUsed: log.asked.filter(({ sellerId }) => !used.has(sellerId)),
  };
}

const MAX_NAME = 40;

/** Text from outside goes in as plain data: one line, no hidden or formatting characters, and short. */
export function plain(text: string, max = MAX_NAME): string {
  const line = text
    .replace(/[\p{Zl}\p{Zp}\p{Zs}\t\r\n]+/gu, ' ')
    .replace(/\p{C}/gu, '')
    .replace(/["“”„‟«»]/g, "'")
    .replace(/[`*<>[\]|\\]/g, '')
    .trim();
  const letters = [...line];
  return letters.length > max ? `${letters.slice(0, max).join('')}…` : line;
}

/** The ID comes first, because names can be copied and the ID cannot. */
function seller({ sellerId, sellerName }: { sellerId: string | undefined; sellerName: string | undefined }): string {
  const name = sellerName && plain(sellerName);
  return `${sellerId ? plain(sellerId) : 'unknown seller'}${name ? ` "${name}"` : ''}`;
}

export function renderReport({ orders, noOrders, notUsed }: OrderReport): string {
  const line = (o: ReportLine) => `- ${plain(o.orderId)}, ${seller(o)}: ${o.why}${o.refundedCents ? ` ${o.refundedCents}c refunded.` : ''}`;
  const having = (outcome: Outcome) => orders.filter((o) => o.outcome === outcome).map(line);
  const sum = (pick: (o: ReportLine) => number) => orders.reduce((total, o) => total + pick(o), 0);
  const sections: [string, string[]][] = [
    ['Paid', orders.map((o) => `- ${plain(o.orderId)}, ${seller(o)}: ${o.amountCents}c for "${plain(o.promised)}"`)],
    ['Delivered', having('delivered')],
    ['Failed', having('failed')],
    ['Not clear, nobody blamed', having('unclear')],
    [
      'Payments that made no order',
      noOrders.map((p) =>
        p.outcome === 'refused'
          ? `- ${seller(p)}: ${p.amountCents}c refused before any money moved (${plain(p.reason, 80)}).`
          : `- ${seller(p)}: ${p.amountCents}c, ${plain(p.reason, 80)}. The money may have moved.`),
    ],
    ['Prices', notUsed.map((s) => `- ${seller(s)}: asked for a price, not used`)],
  ];
  const text = sections.filter(([, lines]) => lines.length > 0).map(([title, lines]) => `${title}:\n${lines.join('\n')}`);
  if (orders.length === 0) text.unshift('Nothing was bought.');
  const paid = sum((o) => o.amountCents);
  const back = sum((o) => o.refundedCents);
  text.push(`Total: ${paid}c paid, ${back}c refunded, ${paid - back}c spent.`);
  if (orders.some((o) => o.outcome === 'delivered')) {
    text.push('The check covers format, range and age. It cannot tell whether a price is true.');
  }
  return text.join('\n\n');
}

export const writeReport = (log: OrderLog): string => renderReport(buildReport(log));
