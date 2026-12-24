import http from 'node:http';
import https from 'node:https';
import * as Sentry from '@sentry/node';

type NodeTransportOptions = Parameters<typeof Sentry.makeNodeTransport>[0];
/** Node passes this on to the socket, but its types for `request` leave it out. */
export type PatientOptions = https.RequestOptions & { autoSelectFamilyAttemptTimeout?: number };
type HttpModule = NonNullable<NodeTransportOptions['httpModule']>;

/**
 * Node gives up on an address after 250 ms when a host has several. Sentry's host has
 * an IPv4 and an IPv6 address. On a computer with no IPv6, one slow IPv4 connection
 * therefore failed completely, and the SDK dropped that batch of spans without a word.
 */
export const CONNECT_ATTEMPT_MS = 5000;

export function withPatientConnect(module: Pick<typeof https, 'request'>): HttpModule {
  return {
    request: (options, callback) => {
      const patient: PatientOptions = {
        ...(options as https.RequestOptions),
        autoSelectFamilyAttemptTimeout: CONNECT_ATTEMPT_MS,
      };
      return module.request(patient, callback);
    },
  };
}

export const MAX_SEND_ATTEMPTS = 3;
const RETRY_DELAY_MS = 500;

export interface SendFailure {
  at: string;
  code: string;
  connectionOpened: boolean;
  willRetry: boolean;
}

/** Counts of delivered spans by operation, for each trace. Only 2xx replies count. */
const delivered = new Map<string, Map<string, number>>();
const failures: SendFailure[] = [];

export function deliveredSpans(traceId: string, op: string): number {
  return delivered.get(traceId)?.get(op) ?? 0;
}

/** Every failed attempt so far, including ones that a retry then fixed. */
export function sendFailures(): readonly SendFailure[] {
  return failures;
}

/** One error, or the list Node gives when it tried several addresses. */
function causes(error: unknown): NodeJS.ErrnoException[] {
  return error instanceof AggregateError ? error.errors : [error as NodeJS.ErrnoException];
}

/** True only if looking up or connecting to the host failed, so Sentry cannot have the data. */
export function neverConnected(error: unknown): boolean {
  const list = causes(error);
  return (
    list.length > 0 && list.every((e) => e?.syscall === 'connect' || e?.syscall === 'getaddrinfo')
  );
}

const errorCode = (error: unknown) =>
  causes(error)
    .map((e) => e?.code ?? e?.name ?? 'unknown')
    .join('+');

/**
 * The SDK's own transport, with a patient connection, a record of what got through, and a
 * retry when the connection never opened. Any other failure is not retried: Sentry may
 * already have the spans, and sending them again could count them twice.
 */
export function makeAuditedTransport(options: NodeTransportOptions) {
  const module = new URL(options.url).protocol === 'https:' ? https : http;
  const transport = Sentry.makeNodeTransport({
    ...options,
    httpModule: withPatientConnect(module as Pick<typeof https, 'request'>),
    // The SDK would report a loss for every failed attempt. We report it once, if it is final.
    recordDroppedEvent: (reason, category, count) => {
      if (reason !== 'network_error') options.recordDroppedEvent(reason, category, count);
    },
  });
  const pending = new Set<Promise<unknown>>();

  const sendWithRetry = async (envelope: Envelope) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const reply = await transport.send(envelope);
        const status = reply.statusCode ?? 0;
        if (status >= 200 && status < 300) recordSpans(envelope);
        else recordFailure(`HTTP ${status}`, true, false);
        return reply;
      } catch (error) {
        const safeToRetry = neverConnected(error);
        const willRetry = safeToRetry && attempt < MAX_SEND_ATTEMPTS;
        recordFailure(errorCode(error), !safeToRetry, willRetry);
        if (!willRetry) {
          const lost = spansIn(envelope).length;
          if (lost > 0) options.recordDroppedEvent('network_error', 'span', lost);
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * attempt));
      }
    }
  };

  return {
    ...transport,
    send: (envelope: Envelope) => {
      const sending = sendWithRetry(envelope);
      pending.add(sending);
      const done = () => pending.delete(sending);
      sending.then(done, done);
      return sending;
    },
    // Between two attempts the SDK's own queue is empty, so a flush must wait for ours too.
    flush: async (timeout?: number) => {
      const settled = Promise.allSettled(pending).then(() => true);
      if (!timeout) await settled;
      else {
        let timer: NodeJS.Timeout | undefined;
        const tooLate = new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeout);
        });
        const inTime = await Promise.race([settled, tooLate]);
        clearTimeout(timer);
        if (!inTime) return false;
      }
      return transport.flush(timeout);
    },
  };
}

function recordFailure(code: string, connectionOpened: boolean, willRetry: boolean) {
  failures.push({ at: new Date().toISOString(), code, connectionOpened, willRetry });
}

type Envelope = Parameters<ReturnType<typeof Sentry.makeNodeTransport>['send']>[0];

interface SentSpan {
  trace_id: string;
  attributes?: Record<string, { value?: unknown } | undefined>;
}

function spansIn(envelope: Envelope): SentSpan[] {
  const spans: SentSpan[] = [];
  for (const [header, payload] of envelope[1]) {
    if (header.type === 'span') spans.push(...((payload as { items?: SentSpan[] }).items ?? []));
  }
  return spans;
}

function recordSpans(envelope: Envelope) {
  for (const span of spansIn(envelope)) {
    const counts = delivered.get(span.trace_id) ?? new Map<string, number>();
    const op = String(span.attributes?.['sentry.op']?.value ?? 'none');
    counts.set(op, (counts.get(op) ?? 0) + 1);
    delivered.set(span.trace_id, counts);
  }
}
