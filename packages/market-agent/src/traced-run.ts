import { randomUUID } from 'node:crypto';
import * as Sentry from '@sentry/node';
import { APICallError } from 'ai';
import { Alarm, type Warning } from './alarm.ts';
import { runBuyer, type StepLog } from './agent.ts';
import { HoldMarket, type Settlement } from './hold-market.ts';
import { LIMITS } from './limits.ts';
import { closeLog, OrderLog } from './order-log.ts';
import { writeReport } from './order-report.ts';
import { type Pacer, RequestMeter } from './request-meter.ts';
import { SCENARIOS, type Scenario } from './scenarios.ts';
import { scoreRun } from './score.ts';
import { deliveredSpans } from './sentry-transport.ts';
import { SimulatedMarket } from './simulated-market.ts';
import { Wallet } from './wallet.ts';

/** `baseline` pays up front. `hold` holds payments. `hold_alarm` also shares warnings. */
export type Version = 'baseline' | 'hold' | 'hold_alarm';

export interface RunPlan {
  scenario: Scenario;
  /** The run number, or the agent's place in a relay. */
  run: number;
  version: Version;
  relay?: string;
  /** Warnings left by earlier agents. Used only by `hold_alarm`. */
  warnings?: readonly Warning[];
}

export type Result = Awaited<ReturnType<typeof tracedRun>>['result'];

/** One buyer run as one Sentry trace and one conversation. Never throws for a failed run. */
export async function tracedRun(
  plan: RunPlan,
  baseModel: Parameters<RequestMeter['wrap']>[0],
  pacer: Pacer,
  /** Told about each step as it ends. For display only. */
  watch?: (step: StepLog) => void,
) {
  const { scenario, run, version, relay } = plan;
  const conversationId = randomUUID();
  const startedAt = new Date();
  const market = new SimulatedMarket(Date.now, SCENARIOS[scenario]);
  const alarm = version === 'hold_alarm' ? new Alarm(plan.warnings) : undefined;
  const hold =
    version === 'baseline'
      ? undefined
      : new HoldMarket(market, { ...(alarm && { alarm }), onSettle: traceSettlement });
  const backend = hold ?? market;
  const wallet = new Wallet(backend, LIMITS);
  const meter = new RequestMeter();
  const model = meter.wrap(baseModel);
  const steps: StepLog[] = [];
  const log = new OrderLog();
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
      scope.setAttributes({ scenario, version, run, ...(relay && { relay }) });

      return Sentry.startSpan({ name: `buyer run: ${scenario}`, op: 'agent.run' }, async (span) => {
        let answer: string | null = null;
        let hitStepLimit = false;
        let failure: unknown;
        try {
          const done = await runBuyer({
            model,
            backend,
            wallet,
            log,
            beforeStep: pace,
            onStep: (step) => {
              steps.push(step);
              watch?.(step);
            },
          });
          ({ answer, hitStepLimit } = done);
        } catch (error) {
          failure = error;
          span.setStatus({ code: 2, message: 'internal_error' });
        }

        const wallMs = Date.now() - startedAt.getTime();
        await hold?.settleOpenOrders();
        await closeLog(log, backend);
        const report = writeReport(log); // Also for a run that failed: money may have moved.
        const score = scoreRun(market, wallet, hold);
        const outcome = failure === undefined ? score.outcome : ('errored' as const);
        span.setAttributes({
          outcome,
          report,
          'agent.own_words': answer ?? '',
          'run.lost_cents': score.lostCents,
          'run.spent_cents': score.spentCents,
          'run.refunded_cents': score.refundedCents,
          'run.failed_purchases': score.failedPurchases,
          'run.refusals': score.refusals.length,
          'run.redirected_payments': score.redirectedPayments,
          'run.model_requests': meter.requests,
          'run.pacing_ms': pacingMs,
          'run.model_ms': meter.modelMs,
          'run.ms_without_pacing': wallMs - pacingMs,
        });

        const result = {
          scenario,
          run,
          version,
          relay,
          model: `${process.env.MODEL_PROVIDER}/${process.env.MODEL_ID}`,
          startedAt: startedAt.toISOString(),
          conversationId,
          traceId: span.spanContext().traceId,
          ...score,
          warningsBefore: plan.warnings,
          warningsAfter: alarm?.all(),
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
          /** The model's own words, for debugging. `report` is the one to show. */
          answer,
          report,
          orderLog: log.orders,
          steps,
        };
        return { result, failure };
      });
    }),
  );
}

/** A marker in the trace showing when the code, not the agent, decided about the money. */
function traceSettlement(settlement: Settlement) {
  const { orderId, sellerId, state, problems, warned } = settlement;
  Sentry.startSpan(
    {
      name: `hold ${state}`,
      op: 'hold.settle',
      attributes: { orderId, sellerId, state, warned, problems: problems.join('; ') },
    },
    () => {},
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
