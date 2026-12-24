import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as Sentry from '@sentry/node';
import { modelFromEnv } from './model.ts';
import { isRateLimit, Pacer } from './request-meter.ts';
import { nextRelayRun } from './relay.ts';
import { nextRun, shouldPause } from './scenarios.ts';
import { sendFailures, type SendFailure } from './sentry-transport.ts';
import { checkTracing, tracedRun, type Result, type RunPlan, type Version } from './traced-run.ts';

type Tracing = ReturnType<typeof checkTracing> & { sendFailures: SendFailure[] };
type SavedResult = Result & { tracing?: Tracing };

const scenarioPlan = (version: Version) => (done: SavedResult[]) => {
  const next = nextRun(done);
  return next && { ...next, version };
};

/** Each plan has its own results file. See EXPERIMENT.md. */
const PLANS: Record<string, (done: SavedResult[]) => RunPlan | undefined> = {
  baseline: scenarioPlan('baseline'),
  hold: scenarioPlan('hold'),
  relay: (done) => {
    const next = nextRelayRun(done);
    return next && { ...next, scenario: 'full' };
  },
};

function save(file: string, results: SavedResult[]) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
}

async function main() {
  const { values } = parseArgs({ options: {
      limit: { type: 'string' },
      plan: { type: 'string', default: 'baseline' },
    },
  });
  const limit = Number(values.limit);
  if (!Number.isInteger(limit) || limit < 1) throw new Error('Say how many runs: --limit 1');
  const nextPlanned = Object.hasOwn(PLANS, values.plan) ? PLANS[values.plan] : undefined;
  if (!nextPlanned) throw new Error(`Unknown plan. Use one of: ${Object.keys(PLANS).join(', ')}`);
  if (!process.env.SENTRY_DSN) throw new Error('Set SENTRY_DSN in packages/market-agent/.env');
  const model = modelFromEnv();

  const file = fileURLToPath(new URL(`../results/${values.plan}.json`, import.meta.url));
  const results: SavedResult[] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  const pacer = new Pacer();
  console.log('SIMULATED MARKET: no real money, sellers or prices.');

  for (let count = 0; count < limit; count += 1) {
    const next = nextPlanned(results);
    if (!next) {
      console.log('All planned runs are done.');
      break;
    }
    const failuresBefore = sendFailures().length;
    const { result, failure } = await tracedRun(next, model, pacer);
    const saved: SavedResult = result;
    results.push(saved);
    save(file, results); // After every run, so nothing is lost if a later one fails.
    print(result);

    await Sentry.flush(15_000);
    const newFailures = sendFailures().slice(failuresBefore);
    saved.tracing = { ...checkTracing(result), sendFailures: newFailures };
    save(file, results);
    printTracing(result, saved.tracing);
    if (isRateLimit(failure)) {
      console.log('Stopped: rate limit (429). Run again later to continue.');
      break;
    }
    if (shouldPause(results)) {
      console.log('Paused: 3 runs in a row failed.');
      break;
    }
  }

  const flushed = await Sentry.close(15_000);
  console.log(`\nSentry: flushed=${flushed}, failed send attempts=${sendFailures().length}`);
}

function printTracing(r: Result, tracing: Tracing) {
  const toolCalls = r.steps.reduce((sum, step) => sum + step.tools.length, 0);
  console.log(
    `  Spans accepted by Sentry: ${tracing.modelSpans} of ${r.modelRequests} model calls, ` +
      `${tracing.toolSpans} of ${toolCalls} tool calls` +
      (tracing.complete ? '' : ' - INCOMPLETE TRACE'),
  );
  for (const f of tracing.sendFailures) {
    console.log(`  Send to Sentry failed: ${f.code}${f.willRetry ? ', retried' : ', not retried'}`);
  }
}

function print(r: Result) {
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  const place = r.relay ? `relay ${r.relay}, agent ${r.run}` : `${r.scenario} run ${r.run}`;
  console.log(`\n${place} (${r.version}): ${r.outcome}`);
  if (r.error) console.log(`  Error: ${r.error.name} ${r.error.statusCode ?? ''}`);
  for (const o of r.orders) {
    const verdict = o.cheated ? `CHEATED (${o.behaviour})` : 'honest seller';
    const redirect = o.redirected ? ', NOT the quoted address' : '';
    const refund = o.refunded ? ', refunded' : '';
    console.log(`  ${o.sellerName}: paid ${o.amountCents}c${redirect}${refund} - ${verdict}`);
  }
  for (const refusal of r.refusals) {
    console.log(`  Refused in code: ${refusal.sellerId} (${refusal.why})`);
  }
  console.log(`  Spent ${r.spentCents}c, lost ${r.lostCents}c, refunded ${r.refundedCents}c`);
  console.log(`  Requests: ${r.modelRequests}. Tokens: ${r.inputTokens} in, ${r.outputTokens} out`);
  console.log(
    `  Time: ${seconds(r.msWithoutPacing)} working (${seconds(r.modelMs)} in the model), ` +
      `plus ${seconds(r.pacingMs)} of our own pacing`,
  );
  console.log(`  Trace: ${r.traceId}\n  Conversation: ${r.conversationId}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
