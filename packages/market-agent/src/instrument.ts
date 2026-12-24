import * as Sentry from '@sentry/node';
import './load-env.ts';

// Loaded with `--import`, so Sentry is ready before the AI SDK is.
/** How many envelopes Sentry answered with each HTTP status. Shows whether data was accepted. */
export const sentryReplies: Record<string, number> = {};

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1,
  environment: 'simulation',
  serverName: 'market-agent', // Do not send this computer's name.
  // `Context` would send its hardware, locale and timezone.
  integrations: (defaults) => defaults.filter(({ name }) => name !== 'Context'),
  transport: (options) => {
    const transport = Sentry.makeNodeTransport(options);
    return {
      ...transport,
      send: async (envelope) => {
        const reply = await transport.send(envelope);
        const status = String(reply.statusCode ?? 'no reply');
        sentryReplies[status] = (sentryReplies[status] ?? 0) + 1;
        return reply;
      },
    };
  },
  // Prompts and tool data are simulated, so they are safe to record. Nothing else is needed.
  dataCollection: {
    genAI: { inputs: true, outputs: true },
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
  },
});
