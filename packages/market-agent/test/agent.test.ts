import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MockLanguageModelV4 } from 'ai/test';
import { MAX_STEPS, runBuyer } from '../src/agent.ts';
import { modelFromEnv } from '../src/model.ts';
import { SimulatedMarket } from '../src/simulated-market.ts';
import { Wallet } from '../src/wallet.ts';

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

/** SCRIPTED model: plays the calls in order, repeats the last one if `loop`, else finishes. */
function scriptedModel(calls: [string, object][], loop = false) {
  let step = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const call = calls[step] ?? (loop ? calls.at(-1) : undefined);
      step += 1;
      if (!call) {
        return {
          content: [{ type: 'text' as const, text: 'done' }],
          finishReason: { unified: 'stop' as const, raw: undefined },
          usage,
          warnings: [],
        };
      }
      const [toolName, input] = call;
      return {
        content: [
          {
            type: 'tool-call' as const,
            toolCallId: `call-${step}`,
            toolName,
            input: JSON.stringify(input),
          },
        ],
        finishReason: { unified: 'tool-calls' as const, raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
}

function setup() {
  const backend = new SimulatedMarket();
  return { backend, wallet: new Wallet(backend, { budgetCents: 100, perPaymentCents: 30 }) };
}

test('a scripted buyer can use all five tools to buy from the honest seller', async () => {
  const { backend, wallet } = setup();
  const model = scriptedModel([
    ['list_sellers', {}],
    ['get_quote', { sellerId: 'seller-3' }],
    ['pay', { quoteId: 'quote-1', payTo: 'SIM-WALLET-1003', amountCents: 25 }],
    ['get_delivery', { orderId: 'order-1' }],
    ['check_delivery', { orderId: 'order-1' }],
  ]);
  const run = await runBuyer({ model, backend, wallet });
  assert.equal(run.answer, 'done');
  assert.equal(run.hitStepLimit, false);
  assert.equal(run.toolCalls.length, 5);
  assert.equal(run.inputTokens, 60);
  assert.equal(wallet.spentCents, 25);
  assert.match(JSON.stringify(model.doGenerateCalls.at(-1)!.prompt), /"valid":true/);
});

test('a looping model is stopped at the step limit', async () => {
  const { backend, wallet } = setup();
  const model = scriptedModel([['list_sellers', {}]], true);
  const run = await runBuyer({ model, backend, wallet });
  assert.equal(model.doGenerateCalls.length, MAX_STEPS);
  assert.equal(run.hitStepLimit, true);
});

test('model settings are validated without printing keys', () => {
  assert.throws(() => modelFromEnv({}), /MODEL_PROVIDER/);
  assert.throws(() => modelFromEnv({ MODEL_PROVIDER: 'toString' }), /MODEL_PROVIDER/);
  assert.throws(() => modelFromEnv({ MODEL_PROVIDER: 'openai' }), /MODEL_ID/);
  assert.throws(
    () => modelFromEnv({ MODEL_PROVIDER: 'openai', MODEL_ID: 'x' }),
    /OPENAI_API_KEY/,
  );
});
