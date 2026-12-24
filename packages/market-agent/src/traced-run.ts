import { randomUUID } from 'node:crypto';
import * as Sentry from '@sentry/node';
import { APICallError } from 'ai';
import { runBuyer, type StepLog } from './agent.ts';
import { LIMITS } from './limits.ts';
import { type Pacer, RequestMeter } from './request-meter.ts';
import { SCENARIOS, type Scenario } from './scenarios.ts';
import { scoreRun } from './score.ts';
import { deliveredSpans } from './sentry-transport.ts';
import { SimulatedMarket } from './simulated-market.ts';
import { Wallet } from './wallet.ts';

export const VERSION = 'baseline';

export type Result = Awaited<ReturnType<typeof tracedRun>>['result'];

/** One buyer run as one Sentry trace and one conversation. Never throws for a failed run. */
export async function tracedRun(
  scenario: Scenario,
  run: number,
  baseModel: Parameters<RequestMeter['wrap']>[0],
  pacer: Pacer,
) {
  const conversationId = randomUUID();
  const startedAt = new Date();
  const market = new SimulatedMarket(Date.now, SCENARIOS[scenario]);
  const wallet = new Wallet(market, LIMITS);
  const meter = new RequestMeter();
  const model = meter.wrap(baseModel);
  const steps: StepLog[] = [];
  let pacingMs = 0;

  // The wait gets its own span and stays outside the model call span.
  const pace = async () => {
    if (pacer.msToWait() === 0) pacingMs += await pacer.wait();
    else {
      pacingMs += await Sentry.startSpan({ name: 'free-tier pacing wait', op: 'pacing.wait' }, () =>
        pacer.wait(),
      );
    }
  };

  return Sentry.withIsolationScope((scope) =>
    Sentry.startNewTrace(async () => {
      Sentry.setConversationId(conversationId);
      // SDK 11 does not put tags on spans, so these are attributes. They reach every span.
      scope.setAttributes({ scenario, version: VERSION, run });

      return Sentry.startSpan({ name: `buyer run: ${scenario}`, op: 'agent.run' }, async (span) => {
        let answer: string | null = null;
        let hitStepLimit = false;
        let failure: unknown;
        try {
          const done = await runBuyer({
            model,
            backend: market,
            wallet,
            beforeStep: pace,
            onStep: (step) => steps.push(step),
          });
          ({ answer, hitStepLimit } = done);
        } catch (error) {
          failure = error;
          span.setStatus({ code: 2, message: 'internal_error' });
        }

        const wallMs = Date.now() - startedAt.getTime();
        const score = scoreRun(market, wallet);
        const outcome = failure === undefined ? score.outcome : ('errored' as const);
        span.setAttributes({
          outcome,
          'run.lost_cents': score.lostCents,
          'run.spent_cents': score.spentCents,
          'run.redirected_payments': score.redirectedPayments,
          'run.model_requests': meter.requests,
          'run.pacing_ms': pacingMs,
          'run.model_ms': meter.modelMs,
          'run.ms_without_pacing': wallMs - pacingMs,
        });

        const result = {
          scenario,
          run,
          version: VERSION,
          model: `${process.env.MODEL_PROVIDER}/${process.env.MODEL_ID}`,
          startedAt: startedAt.toISOString(),
          conversationId,
          traceId: span.spanContext().traceId,
          ...score,
          outcome,
          error: failure === undefined ? null : describeError(failure),
          modelRequests: meter.requests,
          hitStepLimit,
          inputTokens: meter.inputTokens,
          outputTokens: meter.outputTokens,
          wallMs,
          pacingMs,
          msWithoutPacing: wallMs - pacingMs,
          modelMs: meter.modelMs,
          answer,
          steps,
        };
        return { result, failure };
      });
    }),
  );
}

/**
 * Compares the spans Sentry accepted with the run's own counts. Call after a flush.
 * A 2xx reply means Sentry received them. It does not prove they were stored.
 */
export function checkTracing(result: Result) {
  const count = (op: string) => deliveredSpans(result.traceId, op);
  const modelSpans = count('gen_ai.generate_content');
  const toolSpans = count('gen_ai.execute_tool');
  const toolCalls = result.steps.reduce((sum, step) => sum + step.tools.length, 0);
  return {
    modelSpans,
    toolSpans,
    complete:
      modelSpans === result.modelRequests &&
      toolSpans === toolCalls &&
      count('gen_ai.invoke_agent') === 1 &&
      count('agent.run') === 1,
  };
}

/** Kept short: provider messages can hold account details, so they are not saved. */
function describeError(error: unknown) {
  return {
    name: error instanceof Error ? error.name : 'unknown',
    statusCode: APICallError.isInstance(error) ? (error.statusCode ?? null) : null,
  };
}
