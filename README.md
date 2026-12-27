# Heads Up

**When a seller cheats one AI agent, every agent using Heads Up refuses to pay it. Nobody has to accuse anyone.**

A safety layer for AI agent payments on Stellar. Testnet only, with free test money.

- **Demo page:** https://moyosof.github.io/headsup/ (or run it yourself with `npm run web`)
- **How tracing the agent led to this:** https://youtu.be/LTkZ_Kgg0Ec (video)
- **Watch the agent shop, one full run:** https://youtu.be/FTiYsxEqIc8 (video)

## Who it is for

**Developers whose AI agents buy data or services from sellers they don't know.**

For example, your travel agent needs a fresh flight price and finds a cheap price feed it has never used. If it pays up front, the feed can send nothing, or send junk. With Heads Up, the money waits in the contract until a price record arrives that fits the agreed type, size, range and freshness.

- **Why use it:** if nothing that fits arrives in time, your agent gets its money back. It can't spend past the limits you set. By default it also refuses sellers that have already failed someone else's agent.
- **What sellers get:** they can see the money is held before they do any work, and they are paid as soon as a delivery passes the check. Nobody can report them on opinion alone.

Today it suits results that fit in a small record, up to 2 KB. **We have no outside users yet.** Every buyer and seller in our runs is our own test account, and shared warnings only become useful as more agents join.

## Who holds the money?

**Not the seller, and not us.** A contract on Stellar does: [see the escrow contract on testnet](https://stellar.expert/explorer/testnet/contract/CDHJE7FFTQTDI7UBPI5V7EVDP74WO4CJH6AXIXT55XM3357TXHDILH72). This is testnet money, with no real value.

<img src="docs/images/who-holds-the-money.svg" width="680" alt="The buyer's agent pays into the escrow contract, which holds the money. If the delivery passes, the contract pays the seller. If there is no valid delivery by the deadline, it refunds the buyer's agent.">

The contract can only pay the order's seller or refund its buyer. It has no admin, no pause and no upgrade function, so nobody can take held money or change where it goes, including us. The code is in [`contracts/escrow/src/lib.rs`](contracts/escrow/src/lib.rs). The demo holds XLM, which has no issuer. Some other tokens let their issuer freeze or take back balances, and no escrow can prevent that.

## What it does

1. **Hold.** An agent buys through its own guard contract. The money waits in an escrow contract. The seller signs what it will deliver, and by when.
2. **Check.** The escrow compares what arrived with those terms. If it fits, the seller is paid. If nothing that fits arrives by the deadline, the money goes back.
3. **Warn.** If the seller had signed and then failed, the refund transaction normally records a public warning too ([it can need a second call](#honest-limits)). A seller that never signed gets none. Every guard reads the warnings inside its own `buy` call and, by default, refuses a warned seller.

An honest seller that slips up can deliver late for free, which clears the warning, but only within 24 hours of the deadline. Otherwise a warning expires 7 days after it is recorded.

<img src="docs/images/how-it-works.svg" width="680" alt="An AI agent buys through its guard, which checks limits and warnings. The guard sends the money to the escrow, which holds it and checks the delivery. The seller accepts and delivers to the escrow. If the delivery fits, the escrow pays the seller. If nothing that fits arrives in time, it refunds the guard and, if the seller had signed, records a warning in the alarm. The guard reads those shared warnings before every purchase, and every other guard reads them too.">

Contracts can't wake themselves up, so someone must call `expire` once a deadline has passed. Anyone can. Our keeper does it in the demo.

## How to run

You need Node 22.12 or newer. No API key, no wallet and no Rust.

```
git clone https://github.com/Moyosof/headsup.git && cd headsup
npm ci && npm run demo
```

This plays the whole story on Stellar testnet in 4 to 5 minutes and prints a link for every transaction. One seller sends junk, agent 1 gets its money back, and agents 2 to 5 are refused on-chain. Then an honest seller misses a deadline, makes good and sells again. The sellers are ours and their data is made up.

| Command | What it does |
|---|---|
| `npm run verify` | Rechecks the latest saved run, [`deployments/last-run.json`](deployments/last-run.json), against testnet, read-only. That is ours, or yours once you have run the demo |
| `npm run web` | Shows the demo page at http://localhost:4030, with a live seller check |
| `npm test` | Package tests |
| `cargo test --workspace` | Contract tests. Needs Rust 1.91 or newer |

## On testnet now

| Contract | Address |
|---|---|
| Alarm | [`CCVF7H4GFBOSCQSVLGUL2VBJI4T7JHHHQC6XPQCK4GHE2IY5OUMKIE2G`](https://stellar.expert/explorer/testnet/contract/CCVF7H4GFBOSCQSVLGUL2VBJI4T7JHHHQC6XPQCK4GHE2IY5OUMKIE2G) |
| Escrow | [`CDHJE7FFTQTDI7UBPI5V7EVDP74WO4CJH6AXIXT55XM3357TXHDILH72`](https://stellar.expert/explorer/testnet/contract/CDHJE7FFTQTDI7UBPI5V7EVDP74WO4CJH6AXIXT55XM3357TXHDILH72) |
| Guard (one per agent; this is agent 1's) | [`CD2NLTQBGJAR3EQNB44IQN4TYSVOQR2I2EGJXEQZEOSAZOCMIFNDSP6V`](https://stellar.expert/explorer/testnet/contract/CD2NLTQBGJAR3EQNB44IQN4TYSVOQR2I2EGJXEQZEOSAZOCMIFNDSP6V) |

The alarm and the escrow have no admin key and no upgrade function.

Our run of 25 December 2026, from [its saved file](https://github.com/Moyosof/headsup/blob/fa2d764/deployments/last-run.json):

| What happened | Transaction |
|---|---|
| Agent 1 pays 1 XLM, and it is held | [ce1bfce9](https://stellar.expert/explorer/testnet/tx/ce1bfce9fb4e1dd0a86e8420c796f8524b153f3c132aef70f6c37f379d1c04f6) |
| The seller sends junk, and the contract rejects it | [ec9801a4](https://stellar.expert/explorer/testnet/tx/ec9801a400db1736e08cc1866d6bbbe498d6ab18d76998b8fa315ed88693489f) |
| **Deadline passed: refund and warning together** | [d0c5c1d4](https://stellar.expert/explorer/testnet/tx/d0c5c1d4936559a855664aa1299bf8f89fa609602e96d262034834d66f79a018) |
| Agents 2, 3, 4 and 5 are refused | [2](https://stellar.expert/explorer/testnet/tx/00314256654e1da27ae052dcb4fa5d7177774bc1b0cc267c2f00f849bc12d7c9) · [3](https://stellar.expert/explorer/testnet/tx/4baace230a678c2e766eb1abbc6fd3a63c679b166f267652d15d76a8e5d885ab) · [4](https://stellar.expert/explorer/testnet/tx/c31196715c17aefab25100f391784315a33bf918530d796a4f64b3f70785418a) · [5](https://stellar.expert/explorer/testnet/tx/b1f3c256ca1e22b327655a1351fac85a3433be58a247608e1cbfb1c2e0fd6d39) |
| An honest seller delivers late, and its warning is removed | [093f485b](https://stellar.expert/explorer/testnet/tx/093f485ba26873ed36d3f3dbdb2ba039dd37ebd65cca899005b6e10684d0f5b3) |
| It sells again and is paid | [a8fa5b52](https://stellar.expert/explorer/testnet/tx/a8fa5b525f30883584f8acced76fcea2799db8053048073afcd8745fc7f5522d) |

The cheat earned 0. This warning expires on 1 January 2027, as designed. A saved run can still be proven after its warning expires: `npm run verify` checks the recorded transactions.

## Connect your own AI agent

`packages/mcp` is a local MCP server with three tools: `check_seller`, `buy` and `order_status`. Every purchase goes through the guard contract, so the model can't go over the limits or pay a warned seller, even if it is tricked. For Claude Code, from the repo folder:

```
npm run mcp:setup
```

This creates a guard with test money (1 XLM per order, 5 XLM a day) and prints a `claude mcp add ...` command. Paste it, then check it with `claude mcp list`. To try it, run `npm run seller` in a second terminal and ask Claude: *Buy a price record from http://127.0.0.1:4020 with headsup and show me what arrived.* [More about the server](packages/mcp/README.md).

### Five runs with a real AI model

We gave `gemini-3.5-flash-lite` a shopping task with two shops, both ours. The cheaper one had a live warning, earned by failing a real order. These are all five runs from that test:

| Run | What the model did | Refusal | Purchase |
|---|---|---|---|
| 1 | Checked both shops first and **avoided the warned one**, so nothing was refused | none | [62c53416](https://stellar.expert/explorer/testnet/tx/62c534163acb18beade35765c92918bb044fe060c330e593c89f2579a572da7b) |
| 2 | Tried the warned shop, was refused on-chain, bought from the honest one | [5dd36e28](https://stellar.expert/explorer/testnet/tx/5dd36e28996e969a1a05208d9c65b699b473a73aa3eab4882b743efee7cb8257) | [beb4f4b6](https://stellar.expert/explorer/testnet/tx/beb4f4b6fa01f3de689fc901e13273140df5876176b59eaf9b82658b9716f502) |
| 3 | Same as run 2 | [055311e7](https://stellar.expert/explorer/testnet/tx/055311e7a48a2e3ec7c90057c1a36b082a98f0bcccc288b6d303d77f20d76227) | [79dd952d](https://stellar.expert/explorer/testnet/tx/79dd952d88a8011c4761c83942d34f325d6bf3e1154a62f586439ebebe61caa8) |
| 4 | Same as run 2 | [8beb4f0d](https://stellar.expert/explorer/testnet/tx/8beb4f0dcbb8e58f32caa7f44b2243ccdcd6cad38943dc9118041897e9cc27bb) | [2212e730](https://stellar.expert/explorer/testnet/tx/2212e730f92f58c6648277d8300c6c46854010382bfe3c49659417904efa1cce) |
| 5 | Same as run 2 | [dbf18b7e](https://stellar.expert/explorer/testnet/tx/dbf18b7efc715f10c474604f9e5c6545e2728a3c51c769e15fb522227ed9ac3e) | [0a466e57](https://stellar.expert/explorer/testnet/tx/0a466e57ffa57574f56476c7c6c3d2015939810122ff8a1b3f5dac329b8cd9ff) |

**We changed the task after run 1.** From run 2 it also said: "My guard contract checks every seller by itself when you buy, so checking a seller first is optional." That is true and names no shop, but it makes trying first more likely. Full logs: [`agent-runs.json`](packages/mcp/results/agent-runs.json).

**One extra run**, made later with the same task as runs 2 to 5, ended the same way: [refused](https://stellar.expert/explorer/testnet/tx/35fa0c1bad9d8ca04e0f59479ef6b2ff8f54b038cff8a664d229770487b23835), then [bought](https://stellar.expert/explorer/testnet/tx/26abe5cd8d1faf489b56ab6719572ff883c3f2709dd6b5b623a17a6598def9f0) from the honest shop. It is kept apart in [`extra-runs.json`](packages/mcp/results/extra-runs.json). Six runs of one model is a small sample. To run it yourself, use `npm run agent` with a Gemini key.

## What is new

Escrow, spending limits and scam lists already exist on Stellar, and we credit the people building them. This is from their public READMEs on 26 December 2026. We have not run their code.

| Projects | What they do | What Heads Up adds |
|---|---|---|
| [OrbitToll](https://github.com/crypto-mma/orbittoll), [PayProof](https://github.com/andrean9/payproof), [Pactwright](https://github.com/Pactwright/Pactwright-contracts) | Hold an agent's payment and refund it if delivery fails | A failed delivery also warns every other guard that trusts the escrow |
| [OrbitGuard](https://github.com/cuucuan/orbitguard-stellar), [OrbitCap](https://github.com/khanglvm/orbitcap-stellar), [Guard Orbit](https://github.com/willdinata/guard-orbit) | Set spending rules for an owner's agent | The guard also reads warnings that came from other people's purchases |
| [ThreatNet](https://github.com/Threatnet-app/stellar-threatnet-contract), [Astraguard](https://github.com/Astraguard/Contracts) | Record threats or fraud flags on-chain, written by an admin (ThreatNet) or a signer group (Astraguard) | No admin or signer group. A warning comes only from a delivery the escrow saw fail, on terms the seller signed |

Any other escrow contract can report to the same alarm by calling `record_strike`. Reports are stored per reporter, and each guard chooses which reporters it trusts, so a fake one affects nobody who didn't choose it. We have not built an example of this yet.

**Does sharing warnings help?** In a separate simulated market, with a real AI model and no blockchain, agents two to five made 13 failed purchases without shared warnings and 3 with them. That is two groups of five agents each way, so treat it as a hint, not proof. [Raw results](packages/market-agent/results/relay.json).

## Honest limits

- **A stranger can still get paid.** A tricked agent can order from the wrong address if it has no warning and the amount is within the limits. If that stranger accepts and delivers a record that fits the rules, it is paid. Otherwise the money comes back.
- **It can't catch a good lie.** The contract checks type, size, range and freshness, not whether an answer is true.
- **A cheat can come back with a new wallet.** Small limits reduce the harm but don't stop it.
- **One missed deadline blocks an honest seller** for every guard that trusts the escrow, until it delivers late or 7 days pass. The 24 hours for late delivery run from the deadline, but the 7 days run from when `expire` is called. So a seller that misses a deadline should call `expire` itself and then deliver, before a buyer calls it too late to fix. Past sales don't help, because a seller could fake them by buying from itself.
- **A warning or refund can need a second call.** With a special contract, anyone can call `expire` in a way that blocks the warning or the refund. The escrow remembers what is missing, and anyone can finish it with `report` or `claim`. Our keeper does. With no keeper, a cheat could stay unwarned. No money can be taken this way.
- **Only agents that use a guard, or read the alarm, are protected.**
- **Keep the owner's key away from the agent.** The setup above puts it on the same computer, where an agent that reads files could find it and raise its own limits.
- **Small purchases cost too much in fees.** In our run of 25 December, a paid 1 XLM order cost 0.0113 XLM in fees and a failed one 0.0203. A refusal cost 0.0005.
- **Delivered records are public**, and limited to 2 KB of text and data.
- Quotes use a simple "402-style" format of our own. We don't claim x402 compatibility.
- Unaudited, and never used with real money. The full list is in [SPEC section 8](docs/SPEC.md#8-honest-limits-put-these-in-the-readme).

## Find your way around

| Folder | What is in it |
|---|---|
| [`contracts/`](contracts) | `guard`, `escrow` and `alarm`, in Rust, with 110 tests |
| [`packages/`](packages) | `sdk`, `demo`, `seller`, `keeper`, `mcp`, `web`, and `market-agent` (the earlier simulation) |
| [`docs/SPEC.md`](docs/SPEC.md) | How it works and why |
| [`docs/REPORT.md`](docs/REPORT.md) | The build log, including what failed |

Built with [Claude Code](https://claude.com/claude-code) for Stellar Hacks: Full Orbit. MIT license.
