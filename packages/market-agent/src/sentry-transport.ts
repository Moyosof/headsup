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

/** Counts of delivered spans by operation, for each trace. Only 2xx replies count. */
const delivered = new Map<string, Map<string, number>>();
let failedSends = 0;

export function deliveredSpans(traceId: string, op: string): number {
  return delivered.get(traceId)?.get(op) ?? 0;
}

export function failedSendCount(): number {
  return failedSends;
}

/** The SDK's own transport, with a patient connection and a record of what got through. */
export function makeAuditedTransport(options: NodeTransportOptions) {
  const module = new URL(options.url).protocol === 'https:' ? https : http;
  const transport = Sentry.makeNodeTransport({
    ...options,
    httpModule: withPatientConnect(module as Pick<typeof https, 'request'>),
  });
  const send: typeof transport.send = async (envelope) => {
    try {
      const reply = await transport.send(envelope);
      const status = reply.statusCode ?? 0;
      if (status >= 200 && status < 300) recordSpans(envelope);
      else failedSends += 1;
      return reply;
    } catch (error) {
      failedSends += 1;
      throw error;
    }
  };
  return { ...transport, send };
}

interface SentSpan {
  trace_id: string;
  attributes?: Record<string, { value?: unknown } | undefined>;
}

function recordSpans(envelope: Parameters<ReturnType<typeof Sentry.makeNodeTransport>['send']>[0]) {
  for (const [header, payload] of envelope[1]) {
    if (header.type !== 'span') continue;
    for (const span of (payload as { items?: SentSpan[] }).items ?? []) {
      const counts = delivered.get(span.trace_id) ?? new Map<string, number>();
      const op = String(span.attributes?.['sentry.op']?.value ?? 'none');
      counts.set(op, (counts.get(op) ?? 0) + 1);
      delivered.set(span.trace_id, counts);
    }
  }
}
