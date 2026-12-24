import type { MarketBackend, PaymentRequest, PaymentResult } from './backend.ts';

export interface Limits {
  budgetCents: number;
  perPaymentCents: number;
}

/** The only path to `backend.pay`. The model cannot see or change these limits. */
export class Wallet {
  /** Every payment the model asked for, including refused ones. For reports. */
  readonly attempts: PaymentRequest[] = [];
  private committedCents = 0;
  private readonly backend: MarketBackend;
  private readonly limits: Readonly<Limits>;

  constructor(backend: MarketBackend, limits: Limits) {
    for (const [name, value] of Object.entries(limits)) {
      if (!isPositiveInteger(value)) throw new Error(`${name} must be a positive whole number`);
    }
    this.backend = backend;
    this.limits = { ...limits };
  }

  get spentCents(): number {
    return this.committedCents;
  }

  get remainingCents(): number {
    return this.limits.budgetCents - this.committedCents;
  }

  async pay(request: PaymentRequest): Promise<PaymentResult> {
    this.attempts.push({ ...request });
    const { amountCents } = request;
    if (!isPositiveInteger(amountCents)) {
      return { status: 'rejected', reason: 'amount must be a positive whole number of cents' };
    }
    if (amountCents > this.limits.perPaymentCents) {
      return { status: 'rejected', reason: 'over the per-payment cap' };
    }
    if (amountCents > this.remainingCents) {
      return { status: 'rejected', reason: 'over the remaining budget' };
    }

    // Commit before awaiting: the model may call `pay` several times in parallel.
    this.committedCents += amountCents;
    const result = await this.backend.pay(request);
    // If pay() throws, the money may have moved, so the amount stays committed.
    if (result.status === 'rejected') this.committedCents -= amountCents;
    return result;
  }
}

function isPositiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}
