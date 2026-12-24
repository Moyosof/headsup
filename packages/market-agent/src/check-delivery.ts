import type { Delivery } from './backend.ts';

export const MAX_AGE_MS = 5 * 60 * 1000;

export interface CheckResult {
  valid: boolean;
  problems: string[];
}

/**
 * Checks presence, type, range and freshness.
 * It cannot tell that a well-formed price is simply wrong.
 */
export function checkDelivery(delivery: Delivery, now: number = Date.now()): CheckResult {
  if (delivery.status === 'nothing_delivered') {
    return { valid: false, problems: ['nothing was delivered'] };
  }

  const { pair, price, observedAt } = delivery.record;
  const problems: string[] = [];

  if (pair !== 'XLM/USD') problems.push('pair is missing or is not XLM/USD');
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
    problems.push('price is missing or is not a positive number');
  }

  const time = typeof observedAt === 'string' ? Date.parse(observedAt) : Number.NaN;
  if (Number.isNaN(time)) problems.push('observedAt is missing or is not a date');
  else if (time > now) problems.push('observedAt is in the future');
  else if (now - time > MAX_AGE_MS) problems.push('price is stale: older than 5 minutes');

  return { valid: problems.length === 0, problems };
}
