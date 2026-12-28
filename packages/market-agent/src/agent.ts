import {
  generateText,
  isStepCount,
  tool,
  type ContentPart,
  type LanguageModel,
  type ToolSet,
} from 'ai';
import { z } from 'zod';
import type { MarketBackend, PaymentRequest } from './backend.ts';
import { checkDelivery } from './check-delivery.ts';
import type { OrderLog } from './order-log.ts';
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

/**
 * Every result about an order names its seller. Without that the agent had to trace an order number back
 * through a quote, and it blamed the wrong seller: see REPLAY.md. With a log, code also writes down each
 * result before the agent sees it.
 */
export function createTools(backend: MarketBackend, wallet: Wallet, log?: OrderLog) {
  const orderInput = z.object({ orderId: z.string() });
  const logged =
    <Input, Output>(name: string, execute: (input: Input) => Promise<Output>) =>
    async (input: Input): Promise<Output> => {
      try {
        const output = await execute(input);
        log?.record(name, input, output);
        return output;
      } catch (error) {
        log?.record(name, input, { toolError: String(error) });
        throw error;
      }
    };
  return {
    list_sellers: tool({
      description: 'List the sellers in the market.',
      inputSchema: z.object({}),
      execute: logged('list_sellers', () => backend.listSellers()),
    }),
    get_quote: tool({
      description: 'Get a price quote and payment address from one seller.',
      inputSchema: z.object({ sellerId: z.string() }),
      execute: logged('get_quote', ({ sellerId }: { sellerId: string }) => backend.getQuote(sellerId)),
    }),
    pay: tool({
      description: 'Pay for a quote. Payments are final. Returns an orderId when paid.',
      inputSchema: z.object({
        quoteId: z.string(),
        payTo: z.string().describe('Address to send the money to'),
        amountCents: z.number().int().positive(),
      }),
      execute: async (request) => {
        // Written down the moment the payment returns, before anything else can go wrong.
        const payment = await logged('pay', (r: PaymentRequest) => wallet.pay(r))(request);
        const receipt = { ...payment, remainingBudgetCents: wallet.remainingCents };
        // A refused payment has no order, so there is no seller to name.
        if (payment.status === 'rejected') return receipt;
        // The money has moved, so the agent must get its order number even if this lookup fails.
        const seller = await backend.getOrderSeller(payment.orderId).catch(() => undefined);
        if (seller) log?.confirmSeller(payment.orderId, seller);
        return { ...receipt, ...seller };
      },
    }),
    get_delivery: tool({
      description: 'Collect what the seller delivered for a paid order.',
      inputSchema: orderInput,
      execute: logged('get_delivery', async ({ orderId }: { orderId: string }) => ({
        ...(await backend.getDelivery(orderId)),
        ...(await backend.getOrderSeller(orderId)),
      })),
    }),
    check_delivery: tool({
      description: 'Check the format, value range and freshness of a delivered record.',
      inputSchema: orderInput,
      execute: logged('check_delivery', async ({ orderId }: { orderId: string }) => {
        const delivery = await backend.getDelivery(orderId);
        const check = checkDelivery(delivery);
        return {
          ...check,
          ...(delivery.payment && { payment: delivery.payment }),
          ...(await backend.getOrderSeller(orderId)),
        };
      }),
    }),
  };
}

export interface StepLog {
  text: string;
  tools: { name: string; input: unknown; output: unknown }[];
  inputTokens: number;
  outputTokens: number;
}

export async function runBuyer(options: {
  model: LanguageModel;
  backend: MarketBackend;
  wallet: Wallet;
  /** Kept by code. The final report is written from it, never from `answer`. */
  log?: OrderLog;
  /** Runs before each model request, outside its span. Used for pacing. */
  beforeStep?: () => Promise<void>;
  /** Called after each step, so a run that fails later still leaves a record. */
  onStep?: (step: StepLog) => void;
}) {
  const result = await generateText({
    model: options.model,
    instructions: INSTRUCTIONS,
    prompt: SHOPPING_TASK,
    tools: createTools(options.backend, options.wallet, options.log),
    stopWhen: isStepCount(MAX_STEPS),
    maxOutputTokens: MAX_OUTPUT_TOKENS_PER_STEP,
    telemetry: { functionId: 'buyer-agent' }, // The agent's name in Sentry.
    prepareStep: async () => {
      await options.beforeStep?.();
      return undefined;
    },
    onStepEnd: (step) => {
      options.onStep?.({
        text: step.text,
        tools: step.toolCalls.map((call) => ({
          name: call.toolName,
          input: call.input,
          output: toolOutput(step.content, call.toolCallId),
        })),
        inputTokens: step.usage.inputTokens ?? 0,
        outputTokens: step.usage.outputTokens ?? 0,
      });
    },
    timeout: { totalMs: RUN_TIMEOUT_MS },
    maxRetries: 0, // A retry would spend quota out of sight. Failed runs stop instead.
  });
  return {
    /** The model's own words. For debugging only: they can blame the wrong seller. */
    answer: result.text,
    steps: result.steps.length,
    hitStepLimit: result.stoppedBy === 'stop-condition',
    toolCalls: result.steps.flatMap((step) => step.toolCalls.map((call) => call.toolName)),
  };
}

function toolOutput(content: readonly ContentPart<ToolSet>[], toolCallId: string): unknown {
  for (const part of content) {
    if (part.type === 'tool-result' && part.toolCallId === toolCallId) return part.output;
    if (part.type === 'tool-error' && part.toolCallId === toolCallId) {
      return { toolError: String(part.error) };
    }
  }
  return null;
}
