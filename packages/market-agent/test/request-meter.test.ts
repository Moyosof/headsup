import assert from 'node:assert/strict';
import { test } from 'node:test';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { runBuyer } from '../src/agent.ts';
import { isRateLimit, MIN_GAP_MS, RequestMeter } from '../src/request-meter.ts';
import { SimulatedMarket } from '../src/simulated-market.ts';
import { Wallet } from '../src/wallet.ts';

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

/** MOCK model: one tool call, then either an API error or a final answer. */
function run(meter: RequestMeter, statusCode?: number) {
  let step = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      step += 1;
      if (step === 1) {
        return {
          content: [
            { type: 'tool-call' as const, toolCallId: 'c1', toolName: 'list_sellers', input: '{}' },
          ],
          finishReason: { unified: 'tool-calls' as const, raw: undefined },
          usage,
          warnings: [],
        };
      }
      if (statusCode) {
        throw new APICallError({ message: 'no', url: 'x', requestBodyValues: {}, statusCode });
      }
      return {
        content: [{ type: 'text' as const, text: 'done' }],
        finishReason: { unified: 'stop' as const, raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
  const backend = new SimulatedMarket();
  const wallet = new Wallet(backend, { budgetCents: 100, perPaymentCents: 30 });
  return runBuyer({ model: meter.wrap(model), backend, wallet });
}

test('requests are spaced out and counted', async () => {
  let clock = 0;
  const waits: number[] = [];
  const meter = new RequestMeter(
    () => clock,
    async (ms) => {
      waits.push(ms);
      clock += ms;
    },
  );
  await run(meter);
  assert.deepEqual(waits, [MIN_GAP_MS]);
  assert.equal(meter.requests, 2);
  assert.equal(meter.inputTokens, 20);
  assert.equal(meter.outputTokens, 10);
});

test('a 429 stops the run without a retry and keeps the counts', async () => {
  const meter = new RequestMeter(Date.now, async () => {});
  await assert.rejects(run(meter, 429), (error) => isRateLimit(error));
  assert.equal(meter.requests, 2);
  assert.equal(meter.inputTokens, 10);
});

test('other errors are not reported as rate limits', async () => {
  const meter = new RequestMeter(Date.now, async () => {});
  await assert.rejects(run(meter, 500), (error) => !isRateLimit(error));
});
