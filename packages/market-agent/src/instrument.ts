import * as Sentry from '@sentry/node';
import './load-env.ts';
import { makeAuditedTransport } from './sentry-transport.ts';

// Loaded with `--import`, so Sentry is ready before the AI SDK is.
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1,
  environment: 'simulation',
  serverName: 'market-agent', // Do not send this computer's name.
  // `Context` would send its hardware, locale and timezone.
  integrations: (defaults) => defaults.filter(({ name }) => name !== 'Context'),
  transport: makeAuditedTransport,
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
