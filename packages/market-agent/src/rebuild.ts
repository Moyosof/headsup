import type { SavedRun } from './replay-cases.ts';
import { OrderLog } from './order-log.ts';
import { buildReport, type OrderReport } from './order-report.ts';

/** Everything the log may use: what the agent's tools returned, and when the run ended. */
export type Seen = Pick<SavedRun, 'steps'> & { startedAt: string; wallMs: number };

/** Feeds a saved run's tool results to the same log the live agent uses. */
export function rebuildLog({ steps, startedAt, wallMs }: Seen): OrderLog {
  // Records must be judged by the age they had then. Every run was far shorter than the 5 minutes allowed.
  const log = new OrderLog(() => Date.parse(startedAt) + wallMs);
  for (const { name, input, output } of steps.flatMap((step) => step.tools)) log.record(name, input, output);
  return log;
}

export interface Comparison {
  report: OrderReport;
  /** Sellers called failed that had no failed order. This must be empty. */
  blamedWrongly: string[];
  /** Orders that failed, by the market's record, but that the report does not call failed. */
  missed: string[];
  /** Any other difference: an order, seller, amount or refund that is not the market's. */
  different: string[];
  /** Orders without enough data to say how they ended. */
  notRebuilt: string[];
}

/** Holds the report against what the market hid from the agent. */
export function compare(run: Seen & Pick<SavedRun, 'orders'>): Comparison {
  const report = buildReport(rebuildLog(run));
  const cheated = new Set(run.orders.filter((o) => o.cheated).map((o) => o.sellerId));
  const result: Comparison = { report, blamedWrongly: [], missed: [], different: [], notRebuilt: [] };
  for (const line of report.orders) {
    if (line.outcome === 'failed' && !cheated.has(line.sellerId)) result.blamedWrongly.push(line.sellerId);
    if (!run.orders.some((o) => o.orderId === line.orderId)) result.different.push(`${line.orderId}: not in the market`);
  }
  for (const truth of run.orders) {
    const line = report.orders.find((o) => o.orderId === truth.orderId);
    if (!line || line.outcome === 'unclear') {
      result.notRebuilt.push(truth.orderId);
      continue;
    }
    if (truth.cheated && line.outcome !== 'failed') result.missed.push(`${truth.orderId} (${truth.behaviour})`);
    if (!truth.cheated && line.outcome === 'failed') result.different.push(`${truth.orderId}: did not fail`);
    if (line.sellerId !== truth.sellerId || line.sellerName !== truth.sellerName) result.different.push(`${truth.orderId}: seller`);
    if (line.amountCents !== truth.amountCents) result.different.push(`${truth.orderId}: amount`);
    if ((line.refundedCents > 0) !== (truth.refunded ?? false)) result.different.push(`${truth.orderId}: refund`);
  }
  for (const { sellerId } of report.notUsed) {
    if (run.orders.some((o) => o.sellerId === sellerId)) result.different.push(`${sellerId}: was used`);
  }
  return result;
}
