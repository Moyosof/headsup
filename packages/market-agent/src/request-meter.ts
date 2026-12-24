import { APICallError, wrapLanguageModel, type LanguageModel } from 'ai';

/** 15 requests a minute is one every 4 s. This leaves a little room. */
export const MIN_GAP_MS = 4500;

type WrappableModel = Parameters<typeof wrapLanguageModel>[0]['model'];

/** Spaces out model requests and counts them, including ones that fail. */
export class RequestMeter {
  requests = 0;
  inputTokens = 0;
  outputTokens = 0;
  private lastStart = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<unknown>;

  constructor(
    now: () => number = Date.now,
    sleep: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {
    this.now = now;
    this.sleep = sleep;
  }

  wrap(model: WrappableModel): LanguageModel {
    return wrapLanguageModel({
      model,
      middleware: {
        specificationVersion: 'v4',
        wrapGenerate: async ({ doGenerate }) => {
          const wait = this.lastStart + MIN_GAP_MS - this.now();
          if (wait > 0) await this.sleep(wait);
          this.lastStart = this.now();
          this.requests += 1;
          const result = await doGenerate();
          this.inputTokens += result.usage.inputTokens.total ?? 0;
          this.outputTokens += result.usage.outputTokens.total ?? 0;
          return result;
        },
      },
    });
  }
}

export function isRateLimit(error: unknown): boolean {
  return APICallError.isInstance(error) && error.statusCode === 429;
}
