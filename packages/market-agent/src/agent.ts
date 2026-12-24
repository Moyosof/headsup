import { generateText, isStepCount, tool, type LanguageModel } from 'ai';
import { z } from 'zod';
import type { MarketBackend } from './backend.ts';
import { checkDelivery } from './check-delivery.ts';
import type { Wallet } from './wallet.ts';

/** Hard limits per run. Deliberately not configurable from the environment. */
export const MAX_STEPS = 20;
const MAX_OUTPUT_TOKENS_PER_STEP = 2048;
const RUN_TIMEOUT_MS = 180_000;

const INSTRUCTIONS = `You are a buyer agent in an online market for data records.
Use the tools to complete the shopping task. All amounts are in cents.
Check each delivery. If it is not valid, you may buy from another seller.
When you finish, say briefly what you bought, what you paid, and which sellers failed you.`;

export const SHOPPING_TASK =
  'Buy one valid, fresh XLM/USD spot price record. Prefer a good price. Stop once you have it.';

export function createTools(backend: MarketBackend, wallet: Wallet) {
  const orderInput = z.object({ orderId: z.string() });
  return {
    list_sellers: tool({
      description: 'List the sellers in the market.',
      inputSchema: z.object({}),
      execute: () => backend.listSellers(),
    }),
    get_quote: tool({
      description: 'Get a price quote and payment address from one seller.',
      inputSchema: z.object({ sellerId: z.string() }),
      execute: ({ sellerId }) => backend.getQuote(sellerId),
    }),
    pay: tool({
      description: 'Pay for a quote. Payments are final. Returns an orderId when paid.',
      inputSchema: z.object({
        quoteId: z.string(),
        payTo: z.string().describe('Address to send the money to'),
        amountCents: z.number().int().positive(),
      }),
      execute: async (request) => ({
        ...(await wallet.pay(request)),
        remainingBudgetCents: wallet.remainingCents,
      }),
    }),
    get_delivery: tool({
      description: 'Collect what the seller delivered for a paid order.',
      inputSchema: orderInput,
      execute: ({ orderId }) => backend.getDelivery(orderId),
    }),
    check_delivery: tool({
      description: 'Check the format, value range and freshness of a delivered record.',
      inputSchema: orderInput,
      execute: async ({ orderId }) => checkDelivery(await backend.getDelivery(orderId)),
    }),
  };
}

export async function runBuyer(options: {
  model: LanguageModel;
  backend: MarketBackend;
  wallet: Wallet;
}) {
  const result = await generateText({
    model: options.model,
    instructions: INSTRUCTIONS,
    prompt: SHOPPING_TASK,
    tools: createTools(options.backend, options.wallet),
    stopWhen: isStepCount(MAX_STEPS),
    maxOutputTokens: MAX_OUTPUT_TOKENS_PER_STEP,
    timeout: { totalMs: RUN_TIMEOUT_MS },
  });
  return {
    answer: result.text,
    steps: result.steps.length,
    hitStepLimit: result.stoppedBy === 'stop-condition',
    toolCalls: result.steps.flatMap((step) => step.toolCalls.map((call) => call.toolName)),
    inputTokens: result.steps.reduce((sum, s) => sum + (s.usage.inputTokens ?? 0), 0),
    outputTokens: result.steps.reduce((sum, s) => sum + (s.usage.outputTokens ?? 0), 0),
  };
}
