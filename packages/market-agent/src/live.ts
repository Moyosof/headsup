// npm run live -w packages/market-agent
// One real run on the full market, with holds and Sentry tracing on, told in plain English.
// It is not part of the experiment: it reads and writes no saved results.
import * as Sentry from '@sentry/node';
import { LiveView } from './live-view.ts';
import { modelFromEnv } from './model.ts';
import { Pacer } from './request-meter.ts';
import { checkTracing, tracedRun } from './traced-run.ts';

async function main() {
  if (!process.env.SENTRY_DSN) throw new Error('Set SENTRY_DSN in packages/market-agent/.env');
  const model = modelFromEnv();
  const view = new LiveView((line) => console.log(line), !process.env.NO_COLOR);
  view.start();
  // Run 0 keeps this trace apart from the numbered runs of the experiment.
  const { result } = await tracedRun({ scenario: 'full', run: 0, version: 'hold' }, model, new Pacer(), (step) => view.step(step));
  await Sentry.flush(15_000);
  view.end(result, checkTracing(result));
  await Sentry.close(15_000);
  if (result.error) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
