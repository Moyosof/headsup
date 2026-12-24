import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import { test } from 'node:test';
import {
  CONNECT_ATTEMPT_MS,
  deliveredSpans,
  makeAuditedTransport,
  MAX_SEND_ATTEMPTS,
  neverConnected,
  sendFailures,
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

/** A transport to a local port, and what it reports to Sentry as dropped. */
function transportTo(port: number) {
  const dropped: string[] = [];
  const transport = makeAuditedTransport({
    url: `http://127.0.0.1:${port}/`,
    recordDroppedEvent: (reason, category, count) => {
      dropped.push(`${reason} ${category} ${count}`);
    },
  });
  return { transport, dropped };
}

/** An HTTP server that counts requests and answers with `status`. */
async function answering(status: number, port = 0) {
  const seen = { requests: 0 };
  const server = createServer((request, response) => {
    seen.requests += 1;
    request.resume();
    request.on('end', () => {
      response.statusCode = status;
      response.setHeader('connection', 'close');
      response.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { seen, server, port: (server.address() as AddressInfo).port };
}

async function closedPort() {
  const { server, port } = await answering(200);
  await new Promise((resolve) => server.close(resolve));
  return port;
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

test('only spans in accepted envelopes count as delivered, and a refusal is not retried', async () => {
  const good = await answering(200);
  await transportTo(good.port).transport.send(envelope('accepted'));
  assert.equal(deliveredSpans('accepted', 'test.op'), 1);
  good.server.close();

  const bad = await answering(500);
  await transportTo(bad.port).transport.send(envelope('refused'));
  assert.equal(bad.seen.requests, 1);
  assert.equal(deliveredSpans('refused', 'test.op'), 0);
  assert.equal(sendFailures().at(-1)!.code, 'HTTP 500');
  bad.server.close();
});

test('retries when the connection never opened, and a flush waits for the retry', async () => {
  const port = await closedPort();
  const { transport, dropped } = transportTo(port);
  const before = sendFailures().length;
  const sending = transport.send(envelope('late'));
  setTimeout(() => void answering(200, port).then(({ server }) => server.unref()), 100);
  assert.equal(await transport.flush(5000), true);
  assert.equal(deliveredSpans('late', 'test.op'), 1);
  assert.equal((await sending).statusCode, 200);
  const [failure, ...others] = sendFailures().slice(before);
  assert.equal(others.length, 0);
  assert.equal(failure!.code, 'ECONNREFUSED');
  assert.equal(failure!.connectionOpened, false);
  assert.equal(failure!.willRetry, true);
  assert.deepEqual(dropped, []);
});

test('gives up after the last attempt and reports the loss once', async () => {
  const { transport, dropped } = transportTo(await closedPort());
  const before = sendFailures().length;
  await assert.rejects(transport.send(envelope('unreachable')));
  assert.equal(sendFailures().length - before, MAX_SEND_ATTEMPTS);
  assert.equal(sendFailures().at(-1)!.willRetry, false);
  assert.deepEqual(dropped, ['network_error span 1']);
});

test('never retries once the connection has opened', async () => {
  let connections = 0;
  const server = createTcpServer((socket) => {
    connections += 1;
    socket.once('data', () => socket.destroy()); // Got the data, then hung up without a reply.
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { transport } = transportTo((server.address() as AddressInfo).port);
  await assert.rejects(transport.send(envelope('maybe-received')));
  assert.equal(connections, 1);
  assert.equal(sendFailures().at(-1)!.connectionOpened, true);
  assert.equal(sendFailures().at(-1)!.willRetry, false);
  server.close();
});

test('recognises the fault we saw: IPv4 too slow, then no IPv6', () => {
  const failed = (code: string, syscall: string) =>
    Object.assign(new Error(code), { code, syscall });
  const seen = [failed('ETIMEDOUT', 'connect'), failed('ENETUNREACH', 'connect')];
  assert.equal(neverConnected(new AggregateError(seen)), true);
  assert.equal(neverConnected(new AggregateError([...seen, failed('ECONNRESET', 'read')])), false);
  assert.equal(neverConnected(failed('EAI_AGAIN', 'getaddrinfo')), true);
  assert.equal(neverConnected(new Error('something else')), false);
});
