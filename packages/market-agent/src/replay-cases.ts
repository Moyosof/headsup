import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as Sentry from '@sentry/node';
import type { ModelMessage, ToolSet } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { createTools, runBuyer, type StepLog } from './agent.ts';
import type { MarketBackend } from './backend.ts';
import type { OrderTruth } from './simulated-market.ts';
import type { Wallet } from './wallet.ts';

/** A: tool results as they were. B: each result about an order also names the seller. */
export type Variant = 'A' | 'B';
export const VARIANTS: readonly Variant[] = ['A', 'B'];

/** The three saved runs whose final report blamed a seller that had no failed order. */
export const CASES = [
  { id: 'b31d2ca4', file: 'baseline.json' },
  { id: '996d371b', file: 'relay.json' },
  { id: '76786605', file: 'relay.json' },
] as const;

export interface SavedRun {
  traceId: string;
  scenario: string;
  version: string;
  model: string;
  answer: string | null;
  orders: (OrderTruth & { refunded?: boolean })[];
  steps: StepLog[];
}

export function loadRuns(file: string): SavedRun[] {
  return JSON.parse(readFileSync(new URL(`../results/${file}`, import.meta.url), 'utf8'));
}

export function loadCase(id: string): SavedRun {
  const found = CASES.find((c) => c.id === id);
  const run = found && loadRuns(found.file).find((r) => r.traceId.startsWith(id));
  if (!run) throw new Error(`No saved run ${id}`);
  return run;
}

type Fields = Record<string, unknown>;
const NAMED_IN_B = ['pay', 'get_delivery', 'check_delivery'];

/**
 * The messages the model had seen just before it wrote its final report. The saved runs do not hold
 * the provider's call IDs or hidden thought signatures. The IDs here are made up, and are the same
 * in A and B. The missing signatures are dealt with by the Google provider: see REPLAY.md.
 */
export function rebuildMessages(run: SavedRun, variant: Variant): ModelMessage[] {
  const before = run.steps.slice(0, -1);
  if (run.steps.at(-1)?.tools.length !== 0) throw new Error('The last step is not a report.');
  return before.flatMap((step, i): ModelMessage[] => {
    if (step.text !== '' || step.tools.length === 0) throw new Error(`Step ${i} is not only tool calls.`);
    const calls = step.tools.map((call, n) => ({ ...call, id: callId(run.traceId, i, n) }));
    return [
      {
        role: 'assistant',
        content: calls.map(({ id, name, input }) => ({
          type: 'tool-call' as const, toolCallId: id, toolName: name, input,
        })),
      },
      {
        role: 'tool',
        content: calls.map(({ id, name, input, output }) => ({
          type: 'tool-result' as const,
          toolCallId: id,
          toolName: name,
          output: {
            type: 'json' as const,
            value: (variant === 'B' && NAMED_IN_B.includes(name)
              ? { ...(output as Fields), ...sellerOf(run, input as Fields, output as Fields) }
              : output) as never,
          },
        })),
      },
    ];
  });
}

/** Whose order a tool call was about, from the market's own record. */
function sellerOf(run: SavedRun, input: Fields, output: Fields) {
  const order = run.orders.find((o) => o.orderId === (input.orderId ?? output.orderId));
  if (!order) throw new Error('A tool result belongs to no known order.');
  return { sellerId: order.sellerId, sellerName: order.sellerName };
}

/** Looks random, so that it gives the model no hint about order numbers. */
const callId = (traceId: string, step: number, n: number) =>
  createHash('sha256').update(`${traceId}/${step}/${n}`).digest('hex').slice(0, 16);

/** The tools as the model sees them, without the code behind them, so nothing can run. */
export function describedTools(): ToolSet {
  const tools: ToolSet = createTools({} as MarketBackend, {} as Wallet);
  return Object.fromEntries(
    Object.entries(tools).map(([name, { execute: _, ...rest }]) => [name, rest]),
  ) as ToolSet;
}

/** Reads the prompt and limits from the real agent, so they cannot drift from a copy kept here. */
export async function agentSettings() {
  const probe = new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: 'text', text: 'unused' }],
      finishReason: { unified: 'stop', raw: undefined },
      usage: {
        inputTokens: { total: 0, noCache: 0, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 0, text: 0, reasoning: undefined },
      },
      warnings: [],
    },
  });
  await Sentry.suppressTracing(() =>
    runBuyer({ model: probe, backend: {} as MarketBackend, wallet: {} as Wallet }),
  );
  const { prompt, maxOutputTokens } = probe.doGenerateCalls[0]!;
  const [system, user] = prompt;
  if (prompt.length !== 2 || system?.role !== 'system' || user?.role !== 'user') {
    throw new Error('The agent no longer starts with one system and one user message.');
  }
  const task = user.content[0];
  if (task?.type !== 'text' || !maxOutputTokens) throw new Error('Unexpected agent settings.');
  return { instructions: system.content, task: task.text, maxOutputTokens };
}
