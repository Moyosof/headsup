import * as Sentry from '@sentry/node';
import { APICallError, generateText, isStepCount, type LanguageModel } from 'ai';
import {
  type agentSettings, CASES, describedTools, loadCase, rebuildMessages, type Variant, VARIANTS,
} from './replay-cases.ts';
import { failedSellers, scoreReport, type Score, type Verdict } from './replay-score.ts';

export const REPEATS = 40;
const TIMEOUT_MS = 60_000;

export interface Call {
  originalRun: string;
  variant: Variant;
  repeat: number;
  attempt: number;
}

export interface Reply extends Call, Omit<Score, 'verdict'> {
  verdict: Verdict | 'errored';
  startedAt: string;
  traceId: string;
  model: string;
  report: string | null;
  toolCalls: { name: string; input: unknown }[];
  finishReason: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  warnings: string[];
  error: { name: string; statusCode: number | null } | null;
  /** Null until Sentry has been asked to confirm. */
  sentryAccepted: boolean | null;
}

/** No HTTP reply at all: the connection failed or timed out, so the provider answered nothing. */
export const gotNoAnswer = (r: Pick<Reply, 'error'>) => r.error !== null && r.error.statusCode === null;

/**
 * A, B, A, B... through the three runs, 40 times. A call that errors is tried once more. Calls that
 * got no answer are saved, but do not use up a try (see the dated note in REPLAY.md).
 */
export function nextCall(done: readonly Reply[]): Call | undefined {
  for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
    for (const { id } of CASES) {
      for (const variant of VARIANTS) {
        const tries = done.filter((r) => r.originalRun === id && r.variant === variant && r.repeat === repeat);
        if (tries.filter((r) => !gotNoAnswer(r)).length < 2 && tries.every((r) => r.error)) {
          return { originalRun: id, variant, repeat, attempt: tries.length + 1 };
        }
      }
    }
  }
  return undefined;
}

/** One request for the final report, as its own Sentry trace. */
export async function askForReport(
  call: Call,
  model: LanguageModel,
  settings: Awaited<ReturnType<typeof agentSettings>>,
): Promise<{ reply: Reply; requestBody: unknown }> {
  const run = loadCase(call.originalRun);
  const startedAt = new Date().toISOString();
  const tags = {
    'replay.original_run': call.originalRun,
    'replay.variant': call.variant,
    'replay.repeat': call.repeat,
    'replay.attempt': call.attempt,
  };
  return Sentry.withIsolationScope((scope) =>
    Sentry.startNewTrace(() => {
      scope.setAttributes(tags); // Reaches the model call's own span too.
      return Sentry.startSpan(
        { name: `report replay: ${call.originalRun} ${call.variant}`, op: 'report.replay', attributes: tags },
        async (span) => {
          const base = { ...call, startedAt, traceId: span.spanContext().traceId, model: run.model };
          const tag = (verdict: Reply['verdict'], blamed: string[]) =>
            span.setAttributes({
              'replay.verdict': verdict,
              'replay.false_accusation': verdict === 'false' ? 'yes' : verdict === 'not_false' ? 'no' : verdict,
              'replay.wrongly_blamed': blamed.join(','),
            });
          try {
            const done = await generateText({
              model,
              instructions: settings.instructions,
              messages: [{ role: 'user', content: settings.task }, ...rebuildMessages(run, call.variant)],
              tools: describedTools(),
              stopWhen: isStepCount(1),
              maxOutputTokens: settings.maxOutputTokens,
              telemetry: { functionId: 'report-replay' },
              include: { requestBody: true },
              timeout: { totalMs: TIMEOUT_MS },
              maxRetries: 0,
            });
            // Wanting another tool is not a report, whatever text came with it.
            const score = scoreReport(done.toolCalls.length > 0 ? '' : done.text, failedSellers(run));
            tag(score.verdict, score.wronglyBlamed);
            const reply: Reply = {
              ...base,
              ...score,
              report: done.text,
              toolCalls: done.toolCalls.map((t) => ({ name: t.toolName, input: t.input })),
              finishReason: done.finishReason,
              inputTokens: done.usage.inputTokens ?? null,
              outputTokens: done.usage.outputTokens ?? null,
              reasoningTokens: done.usage.outputTokenDetails.reasoningTokens ?? null,
              warnings: (done.warnings ?? []).map((w) => ('message' in w ? w.message : w.type)),
              error: null,
              sentryAccepted: null,
            };
            return { reply, requestBody: done.request.body };
          } catch (error) {
            span.setStatus({ code: 2, message: 'internal_error' });
            tag('errored', []);
            const reply: Reply = {
              ...base, verdict: 'errored', wronglyBlamed: [], unclear: [], boughtFromFailed: false,
              report: null, toolCalls: [], finishReason: null, inputTokens: null, outputTokens: null,
              reasoningTokens: null, warnings: [], sentryAccepted: null,
              // Kept short: provider messages can hold account details.
              error: {
                name: error instanceof Error ? error.name : 'unknown',
                statusCode: APICallError.isInstance(error) ? (error.statusCode ?? null) : null,
              },
            };
            return { reply, requestBody: undefined };
          }
        },
      );
    }),
  );
}

export function table(replies: readonly Reply[]): string {
  const rows = CASES.flatMap(({ id }) =>
    VARIANTS.map((variant) => {
      const cell = replies.filter((r) => r.originalRun === id && r.variant === variant);
      const count = (v: Reply['verdict']) => cell.filter((r) => r.verdict === v).length;
      return `| ${id} | ${variant} | ${cell.length - count('errored')} | ${count('false')} | ${count('unclear')} | ${count('not_false')} | ${count('no_report')} | ${count('errored')} |`;
    }),
  );
  return ['| Run | Version | Replies | False | Unclear | Not false | No report | Errored calls |', '|---|---|---|---|---|---|---|---|', ...rows].join('\n');
}
