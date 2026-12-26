# Heads Up MCP server

Lets an AI agent, such as Claude Code, buy on **Stellar testnet** through a guard contract. Free test money only.

| Tool | What it does |
|---|---|
| `check_seller` | Shows live warnings, price and terms, and the limits. Read-only |
| `buy` | Asks the guard contract to buy. The money is held in escrow, or the contract refuses and says why |
| `order_status` | Shows where the money is and what was delivered. Collects the refund if a deadline has passed |

## Connect it to Claude Code

```
cd headsup
npm ci
npm run mcp:setup
```
Setup creates a guard with a limit of 1 XLM per order and 5 XLM a day, then prints a `claude mcp add ...` command with the
right paths. Paste it in the folder where you use Claude Code. Check it with `claude mcp list`, then start `claude`.

To try it, start a test seller in another terminal. Its data is made up:
```
npm run seller                 # honest, http://127.0.0.1:4020, 0.1 XLM
npm run seller -- --faulty     # takes orders and sends junk, http://127.0.0.1:4021
```
Then ask Claude: *Buy a price record from http://127.0.0.1:4020 with headsup and show me what arrived.*

To remove it: `claude mcp remove headsup`. After changing the code, run `npm run mcp:setup` again. It keeps the wallet.

## What protects you
- **The contract decides, not the model or this server.** The server passes on the seller and the amount exactly as the model
  gave them. The limits can only be changed with the owner's key, which is in a separate file that the server never opens.
- **The same buy sent twice pays once.** Each buy is written to disk before it is sent. After a crash or a lost connection, the
  server looks up the first one. To buy the same thing again on purpose, use a new `purchase_id`.

## What it does not do
- **A tricked model can still order from the wrong address within the limits, if that address has no warning.** The money is held,
  and comes back unless that address accepts and delivers a record that fits the shop's rules. Daily budget is used up either way.
- The contracts check type, size, range and freshness. They cannot tell whether an answer is true.
- The owner's key is on the same computer. An agent that can also run commands or read your files, as Claude Code can, could find
  it. For real money, keep that key elsewhere.

## Tests
```
npm test --workspace packages/mcp             # offline
npm run test:live --workspace packages/mcp    # real contracts on testnet, about 4 minutes, no AI key
npm run agent                                 # a real AI model, needs a Gemini key
```
`npm run agent` reads `MODEL_PROVIDER=google`, `MODEL_ID` and `GOOGLE_GENERATIVE_AI_API_KEY` from the environment, or from
`packages/market-agent/.env`. It saves every run that reaches the model in
`results/extra-runs.json`. The five original runs are in `results/agent-runs.json`.
