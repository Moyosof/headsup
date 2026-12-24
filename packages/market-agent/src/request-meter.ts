import { APICallError, wrapLanguageModel, type LanguageModel } from 'ai';

/** 15 requests a minute is one every 4 s. This leaves a little room. */
export const MIN_GAP_MS = 4500;

type WrappableModel = Parameters<typeof wrapLanguageModel>[0]['model'];
type Clock = () => number;
type Sleep = (ms: number) => Promise<unknown>;

const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Spaces out model requests to respect the free tier. Share one across runs.
 * Call `wait` between steps, never inside a model call, so that the wait is
 * not mistaken for model latency.
 */
export class Pacer {
  private lastWaitEnded = Number.NEGATIVE_INFINITY;
  private readonly now: Clock;
  private readonly sleep: Sleep;

  constructor(now: Clock = Date.now, sleep: Sleep = realSleep) {
    this.now = now;
    this.sleep = sleep;
  }

  msToWait(): number {
    return Math.max(0, this.lastWaitEnded + MIN_GAP_MS - this.now());
  }

  /** Returns how long it really waited. */
  async wait(): Promise<number> {
    const start = this.now();
    const ms = this.msToWait();
    if (ms > 0) await this.sleep(ms);
    this.lastWaitEnded = this.now();
    return this.lastWaitEnded - start;
  }
}

/** Counts one run's model requests, tokens and model time, including failed requests. */
export class RequestMeter {
  requests = 0;
  inputTokens = 0;
  outputTokens = 0;
  modelMs = 0;
  private readonly now: Clock;

  constructor(now: Clock = Date.now) {
    this.now = now;
  }

  wrap(model: WrappableModel): LanguageModel {
    return wrapLanguageModel({
      model,
      middleware: {
        specificationVersion: 'v4',
        wrapGenerate: async ({ doGenerate }) => {
          const start = this.now();
          this.requests += 1;
          try {
            const result = await doGenerate();
            this.inputTokens += result.usage.inputTokens.total ?? 0;
            this.outputTokens += result.usage.outputTokens.total ?? 0;
            return result;
          } finally {
            this.modelMs += this.now() - start;
          }
        },
      },
    });
  }
}

export function isRateLimit(error: unknown): boolean {
  return APICallError.isInstance(error) && error.statusCode === 429;
}
