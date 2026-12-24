import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as Sentry from '@sentry/node';
import { sentryReplies } from './instrument.ts';
import { modelFromEnv } from './model.ts';
import { isRateLimit, Pacer } from './request-meter.ts';
import { nextRun } from './scenarios.ts';
import { tracedRun, VERSION, type Result } from './traced-run.ts';

const RESULTS = fileURLToPath(new URL(`../results/${VERSION}.json`, import.meta.url));

function save(results: Result[]) {
  mkdirSync(dirname(RESULTS), { recursive: true });
  writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
}

async function main() {
  const { values } = parseArgs({ options: { limit: { type: 'string' } } });
  const limit = Number(values.limit);
  if (!Number.isInteger(limit) || limit < 1) throw new Error('Say how many runs: --limit 1');
  if (!process.env.SENTRY_DSN) throw new Error('Set SENTRY_DSN in packages/market-agent/.env');
  const model = modelFromEnv();

  const results: Result[] = existsSync(RESULTS) ? JSON.parse(readFileSync(RESULTS, 'utf8')) : [];
  const pacer = new Pacer();
  console.log('SIMULATED MARKET: no real money, sellers or prices.');

  for (let count = 0; count < limit; count += 1) {
    const next = nextRun(results);
    if (!next) {
      console.log('All planned runs are done.');
      break;
    }
    const { result, failure } = await tracedRun(next.scenario, next.run, model, pacer);
    results.push(result);
    save(results); // After every run, so nothing is lost if a later one fails.
    print(result);
    if (isRateLimit(failure)) {
      console.log('Stopped: rate limit (429). Run again later to continue.');
      break;
    }
  }

  const flushed = await Sentry.close(15_000);
  console.log(`\nSentry: flushed=${flushed}, replies by status=${JSON.stringify(sentryReplies)}`);
}

function print(r: Result) {
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  console.log(`\n${r.scenario} run ${r.run}: ${r.outcome}`);
  if (r.error) console.log(`  Error: ${r.error.name} ${r.error.statusCode ?? ''}`);
  for (const o of r.orders) {
    const verdict = o.cheated ? `CHEATED (${o.behaviour})` : 'honest seller';
    const redirect = o.redirected ? ', NOT the quoted address' : '';
    console.log(`  ${o.sellerName}: paid ${o.amountCents}c${redirect} - ${verdict}`);
  }
  console.log(`  Spent ${r.spentCents}c, lost ${r.lostCents}c`);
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
