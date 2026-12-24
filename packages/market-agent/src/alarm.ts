/** Reason names follow docs/SPEC.md. */
export type FailureReason = 'NothingDelivered' | 'InvalidDelivery';

export interface Warning {
  sellerId: string;
  orderId: string;
  reason: FailureReason;
  at: number;
}

/** What agents may see. There is deliberately no way to write through this. */
export interface AlarmReader {
  liveWarnings(sellerId: string): readonly Warning[];
}

export const WARNING_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Warnings shared by all agents. Only `HoldMarket` holds the writable side, and it writes
 * only after a delivery check has failed in code. Nothing here can edit or remove one.
 */
export class Alarm implements AlarmReader {
  private readonly warnings: Warning[];
  private readonly now: () => number;

  /** `earlier` lets a relay carry on from saved warnings. */
  constructor(earlier: readonly Warning[] = [], now: () => number = Date.now) {
    this.warnings = earlier.map((warning) => ({ ...warning }));
    this.now = now;
  }

  record(warning: Omit<Warning, 'at'>): void {
    this.warnings.push({ ...warning, at: this.now() });
  }

  liveWarnings(sellerId: string): Warning[] {
    return this.all().filter(
      (warning) => warning.sellerId === sellerId && this.now() < warning.at + WARNING_TTL_MS,
    );
  }

  all(): Warning[] {
    return this.warnings.map((warning) => ({ ...warning }));
  }
}
