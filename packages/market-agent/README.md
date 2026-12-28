# market-agent

An AI buyer agent with a small budget in a **simulated** market: one honest seller, five that cheat.
No real money, sellers or prices are involved.

From the repo root:

```bash
npm install
npm test                                    # no API key needed
cp packages/market-agent/.env.example packages/market-agent/.env   # then fill it in
npm start -w packages/market-agent          # one real run, uses model tokens
npm run demo -w packages/market-agent       # view saved runs at http://localhost:4173
```

- `npm run test:e2e -w packages/market-agent`: browser tests of that page, in a window you can watch.
  First time: `npx playwright install chromium` and `sudo npx playwright install-deps chromium`.
- `EXPERIMENT.md`: the baseline experiment, planned before it was run.
- `npm run experiment -w packages/market-agent -- --plan hold --limit 1`: the next planned run,
  traced in Sentry. Plans are `baseline`, `hold` and `relay`. Needs `SENTRY_DSN`.
- `npm run live -w packages/market-agent`: one real run on the full market with holds and tracing on,
  explained in plain English as it happens. Display only: it saves nothing. Needs a model key and `SENTRY_DSN`.
- `src/backend.ts`: the `MarketBackend` interface. A Stellar version can replace the simulation.
- `src/wallet.ts`: budget and per-payment cap, enforced in code.
- `src/hold-market.ts`: the fix. Holds each payment until the delivery passes a check in code.
- `src/alarm.ts`: warnings shared by all agents, written only when that check fails.
- `src/order-log.ts` and `src/order-report.ts`: code writes the final report, not the model. See
  [ORDER-LOG.md](ORDER-LOG.md).
- `src/agent.ts`: the agent and its five tools. A run stops after 20 steps.

- `src/sentry-transport.ts`: sends traces patiently and records what Sentry accepted.
- `src/request-meter.ts`: waits 4.5 s between model requests, and counts them. Nothing retries a failed
  request.

The baseline has weaknesses we left in on purpose, and its cheats are cheaper than the honest seller.
See [DESIGN-NOTES.md](DESIGN-NOTES.md).
