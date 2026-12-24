import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import {
  CONNECT_ATTEMPT_MS,
  deliveredSpans,
  failedSendCount,
  makeAuditedTransport,
  withPatientConnect,
  type PatientOptions,
} from '../src/sentry-transport.ts';

type Transport = ReturnType<typeof makeAuditedTransport>;

const envelope = (traceId: string) =>
  [
    {},
    [
      [
        { type: 'span', item_count: 1 },
        { items: [{ trace_id: traceId, attributes: { 'sentry.op': { value: 'test.op' } } }] },
      ],
    ],
  ] as unknown as Parameters<Transport['send']>[0];

async function transportTo(status: number) {
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.statusCode = status;
      response.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const transport = makeAuditedTransport({
    url: `http://127.0.0.1:${port}/`,
    recordDroppedEvent: () => {},
  });
  return { transport, server };
}

test('Sentry connections get longer than the 250 ms Node allows by default', () => {
  let seen: PatientOptions = {};
  const fake = {
    request: (options: PatientOptions) => {
      seen = options;
      return {} as never;
    },
  };
  withPatientConnect(fake as never).request({ hostname: 'example.test' }, () => {});
  assert.equal(seen.hostname, 'example.test');
  assert.equal(seen.autoSelectFamilyAttemptTimeout, CONNECT_ATTEMPT_MS);
  assert.ok(CONNECT_ATTEMPT_MS > 250);
});

test('only spans in accepted envelopes count as delivered', async () => {
  const good = await transportTo(200);
  await good.transport.send(envelope('accepted'));
  assert.equal(deliveredSpans('accepted', 'test.op'), 1);
  good.server.close();

  const before = failedSendCount();
  const bad = await transportTo(500);
  await bad.transport.send(envelope('refused'));
  bad.server.close();
  assert.equal(deliveredSpans('refused', 'test.op'), 0);
  assert.equal(failedSendCount(), before + 1);
});

test('a connection failure is counted, not hidden', async () => {
  const { transport, server } = await transportTo(200);
  await new Promise((resolve) => server.close(resolve));
  const before = failedSendCount();
  await assert.rejects(Promise.resolve(transport.send(envelope('unreachable'))));
  assert.equal(deliveredSpans('unreachable', 'test.op'), 0);
  assert.equal(failedSendCount(), before + 1);
});
