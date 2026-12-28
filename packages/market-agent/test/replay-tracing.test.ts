import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { scriptedModel } from './mock-model.ts';

// MOCK model, and a local server that stands in for Sentry.

interface Span {
  trace_id: string;
  attributes: Record<string, { value: unknown }>;
}

/**
 * Sentry also traces the stand-in server below, whenever it sends a first batch before the test ends, as on a
 * slow computer. Those spans are about this test's own server and nothing else.
 */
const isStandIn = (span: Span) =>
  span.attributes['sentry.op']?.value === 'http.server' && span.attributes['url.path']?.value === '/api/1/envelope/';

test('each call is one trace, tagged with its run, version and whether the report was false', async () => {
  const spans: Span[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const text = (request.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString();
      for (const line of text.split('\n').filter(Boolean)) {
        const { items } = JSON.parse(line);
        if (Array.isArray(items)) spans.push(...items.filter((i: { start_timestamp?: number }) => i.start_timestamp));
      }
      response.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.SENTRY_DSN = `http://public@127.0.0.1:${(server.address() as AddressInfo).port}/1`;
  await import('../src/instrument.ts');
  const Sentry = await import('@sentry/node');
  const { agentSettings } = await import('../src/replay-cases.ts');
  const { askForReport } = await import('../src/replay-run.ts');

  const settings = await agentSettings();
  const ask = async (variant: 'A' | 'B', answer: string) =>
    (await askForReport({ originalRun: '996d371b', variant, repeat: 1, attempt: 1 }, scriptedModel([], { answer }), settings)).reply;
  const wrong = await ask('A', 'BudgetFeeds (seller-2) failed to deliver.');
  const right = await ask('B', 'QuickTick (seller-1) failed to deliver.');
  await Sentry.close(5000);
  server.close();

  assert.equal(new Set(spans.filter((s) => !isStandIn(s)).map((s) => s.trace_id)).size, 2, 'the settings probe sends no trace');
  for (const [reply, variant, isFalse] of [[wrong, 'A', 'yes'], [right, 'B', 'no']] as const) {
    const mine = spans.filter((s) => s.trace_id === reply.traceId);
    const tag = (s: Span | undefined, name: string) => s?.attributes[name]?.value;
    const root = mine.filter((s) => tag(s, 'sentry.op') === 'report.replay');
    const model = mine.filter((s) => tag(s, 'sentry.op') === 'gen_ai.generate_content');
    assert.equal(root.length, 1);
    assert.equal(model.length, 1);
    assert.equal(tag(root[0], 'replay.false_accusation'), isFalse);
    for (const span of [root[0], model[0]]) {
      assert.equal(tag(span, 'replay.original_run'), '996d371b');
      assert.equal(tag(span, 'replay.variant'), variant);
    }
  }
});
