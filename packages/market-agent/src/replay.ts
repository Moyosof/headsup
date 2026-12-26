// Asks for the final report again, with and without the seller's name in the tool results.
// The plan and scoring rule are in REPLAY.md. Run from packages/market-agent:
//   npx tsx --import ./src/instrument.ts src/replay.ts --limit 240
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as Sentry from '@sentry/node';
import { modelFromEnv } from './model.ts';
import { agentSettings } from './replay-cases.ts';
import { askForReport, gotNoAnswer, nextCall, table, type Reply } from './replay-run.ts';
import { Pacer } from './request-meter.ts';
import { deliveredSpans, sendFailures } from './sentry-transport.ts';

const MAX_LOST_IN_A_ROW = 10;
const RECONNECT_WAIT_MS = 15_000;
const path = (name: string) => fileURLToPath(new URL(`../results/${name}`, import.meta.url));
const REPLIES = path('replay.json');
const REQUESTS = path('replay-requests.json');
const read = <T>(file: string, empty: T): T => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : empty);
const write = (file: string, data: unknown) => writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);

async function confirmTraces(replies: Reply[]) {
  await Sentry.flush(15_000);
  for (const r of replies.filter((reply) => reply.sentryAccepted === null)) {
    r.sentryAccepted =
      deliveredSpans(r.traceId, 'report.replay') === 1 && deliveredSpans(r.traceId, 'gen_ai.generate_content') === 1;
  }
  write(REPLIES, replies);
}

async function main() {
  const { values } = parseArgs({ options: { limit: { type: 'string' } } });
  const limit = Number(values.limit);
  if (!Number.isInteger(limit) || limit < 1) throw new Error('Say how many calls: --limit 6');
  if (!process.env.SENTRY_DSN) throw new Error('Set SENTRY_DSN in packages/market-agent/.env');
  // The missing-signature warning comes with every call. It is saved with each reply instead.
  (globalThis as { AI_SDK_LOG_WARNINGS?: boolean }).AI_SDK_LOG_WARNINGS = false;
  const model = modelFromEnv();
  const settings = await agentSettings();
  const pacer = new Pacer();
  let lost = 0;
  const replies = read<Reply[]>(REPLIES, []);
  const requests = read<Record<string, unknown>>(REQUESTS, {});

  for (let count = 0; count < limit; count += 1) {
    const next = nextCall(replies);
    if (!next) break;
    await pacer.wait();
    const { reply, requestBody } = await askForReport(next, model, settings);
    replies.push(reply);
    write(REPLIES, replies); // After every call, so nothing is lost.
    const cell = `${next.originalRun}/${next.variant}`;
    if (requestBody && !requests[cell]) write(REQUESTS, Object.assign(requests, { [cell]: requestBody }));
    console.log(
      `${replies.length} ${cell} #${next.repeat}: ${reply.verdict} ${reply.wronglyBlamed.join(',')} ` +
        `${reply.error ? `${reply.error.name} ${reply.error.statusCode}` : `${reply.inputTokens} in`} ${reply.traceId}`,
    );
    if (replies.length % 6 === 0) await confirmTraces(replies);
    if (reply.error?.statusCode === 429) {
      console.log('Stopped: quota or rate limit (429). Everything so far is saved.');
      break;
    }
    if (gotNoAnswer(reply)) {
      lost += 1;
      if (lost >= MAX_LOST_IN_A_ROW) {
        console.log(`Paused: ${lost} calls in a row got no answer. Check the connection.`);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, RECONNECT_WAIT_MS));
    } else {
      lost = 0;
      const answered = replies.filter((r) => !gotNoAnswer(r));
      if (answered.length >= 3 && answered.slice(-3).every((r) => r.error)) {
        console.log('Paused: 3 calls in a row failed.');
        break;
      }
    }
  }
  await confirmTraces(replies);
  console.log(table(replies));
  console.log(`Sentry: closed=${await Sentry.close(15_000)}, failed send attempts=${sendFailures().length}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
