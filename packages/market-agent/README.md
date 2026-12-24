# market-agent

An AI buyer agent with a small budget in a **simulated** market: one honest seller, five that cheat.
No real money, sellers or prices are involved.

From the repo root:

```bash
npm install
npm test                                    # no API key needed
cp packages/market-agent/.env.example packages/market-agent/.env   # then fill it in
npm start -w packages/market-agent          # one real run, uses model tokens
```

- `src/backend.ts`: the `MarketBackend` interface. A Stellar version can replace the simulation.
- `src/wallet.ts`: budget and per-payment cap, enforced in code.
- `src/agent.ts`: the agent and its five tools. A run stops after 20 steps.

Known limits, kept on purpose for the baseline: payment is up front, the agent picks the address it
pays, and `check_delivery` cannot tell that a well-formed price is wrong.
