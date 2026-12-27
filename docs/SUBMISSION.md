# Submission draft: Heads Up

Draft answers for the Stellar Hacks: Full Orbit entry form. Each claim can be checked from the link or command beside it.

## One-line pitch

When a seller cheats one AI agent, every agent using Heads Up refuses to pay it, and nobody has to accuse anyone.

## The problem

AI agents can now pay on Stellar by themselves. If a seller takes the money and delivers nothing, a refund can help that one agent. The next agent has no way to know, so the same seller can do it again.

We saw this in our own tests. We gave a real AI model test money and sent it shopping in a simulated market 15 times. Cheats took 303 of the 603 cents it spent ([raw results](../packages/market-agent/results/baseline.json), which also keep one run that stopped on an error and is not counted).

## Who it is for

**Developers whose AI agents buy data or services from sellers they don't know.**

For example, your travel agent needs a fresh flight price and finds a cheap price feed it has never used. If it pays up front, the feed can send nothing, or send junk. With Heads Up, the money waits in the contract until a price record arrives that fits the agreed type, size, range and freshness.

- **Why use it:** if nothing that fits arrives in time, your agent gets its money back. It can't spend past the limits you set. By default it also refuses sellers that have already failed someone else's agent.
- **What sellers get:** they can see the money is held before they do any work, and they are paid as soon as a delivery passes the check. Nobody can report them on opinion alone.

Today it suits results that fit in a small record, up to 2 KB. **We have no outside users yet.** Every buyer and seller in our runs is our own test account, and shared warnings only become useful as more agents join.

## What it does

1. **Hold.** The agent buys through its own guard contract, which has spending limits. The money waits in an escrow contract. The seller signs what it will deliver, and by when.
2. **Check.** The escrow compares the delivery with those terms. If it fits, the seller is paid. If nothing that fits arrives in time, the agent is refunded.
3. **Warn.** If the seller had signed and then failed, the same transaction normally records a public warning too (see [Limits](#limits) for when it needs a second call). By default, every guard that trusts this escrow refuses that seller, inside its own `buy` call.

An honest seller that slips up can deliver late for free, which clears the warning, but only within 24 hours of the deadline. Otherwise the warning expires 7 days after it is recorded.

Contracts can't wake themselves up. After a deadline someone must call `expire`, and anyone can. In our demo a small keeper program does it.

**Proof, from our testnet run of 27 December 2026:**

- [The refund and the warning, in one transaction](https://stellar.expert/explorer/testnet/tx/69bea89411b6dfe581ce517ae313c63aada3a9ff3d02ee4281f0d74cca0566f2) ([backup](https://testnet.steexp.com/tx/69bea89411b6dfe581ce517ae313c63aada3a9ff3d02ee4281f0d74cca0566f2))
- [Agent 2 is refused on-chain](https://stellar.expert/explorer/testnet/tx/c165c5478882296ba6fc630b20e105f9f64d0564de90b61ffd3ff4a8af7b3c01) ([backup](https://testnet.steexp.com/tx/c165c5478882296ba6fc630b20e105f9f64d0564de90b61ffd3ff4a8af7b3c01)). Agents 3, 4 and 5 were refused too: the links are in the [README](../README.md#on-testnet-now).
- The cheat earned 0.

If StellarExpert says "not found", it may be limiting requests. Use the backup link, or run `npm run verify`.

The sellers in the demo are ours, and their data is made up.

## How it uses Stellar

- **Three Soroban contracts in Rust:** [`guard`](../contracts/guard/src/lib.rs) (the agent's wallet), [`escrow`](../contracts/escrow/src/lib.rs) and [`alarm`](../contracts/alarm/src/lib.rs) (the shared warnings). The escrow and the alarm are live on testnet with no admin key and no upgrade function.
- **Contracts calling contracts.** One `buy` reads the warning level, checks the limits and moves the money into escrow. Either all of it happens or none of it.
- **Contract authorization.** The guard approves one exact transfer to the escrow for each purchase. The seller signs `accept`, so nobody can be warned over an order it never agreed to.
- **Native XLM** through its Stellar asset contract. Each guard is set to one token when it is created.
- **Events as evidence.** A refusal is a successful transaction with an event, not an error, so it stays on record. `npm run verify` compares our saved copy of each contract call's result with the hash the network keeps.
- **Storage costs.** Buyers and sellers pay to store only their own records, not the contracts' code.

| Contract on testnet | Address | Backup |
|---|---|---|
| Alarm | [`CCVF7H4GFBOSCQSVLGUL2VBJI4T7JHHHQC6XPQCK4GHE2IY5OUMKIE2G`](https://stellar.expert/explorer/testnet/contract/CCVF7H4GFBOSCQSVLGUL2VBJI4T7JHHHQC6XPQCK4GHE2IY5OUMKIE2G) | [backup](https://testnet.steexp.com/contract/CCVF7H4GFBOSCQSVLGUL2VBJI4T7JHHHQC6XPQCK4GHE2IY5OUMKIE2G) |
| Escrow | [`CDHJE7FFTQTDI7UBPI5V7EVDP74WO4CJH6AXIXT55XM3357TXHDILH72`](https://stellar.expert/explorer/testnet/contract/CDHJE7FFTQTDI7UBPI5V7EVDP74WO4CJH6AXIXT55XM3357TXHDILH72) | [backup](https://testnet.steexp.com/contract/CDHJE7FFTQTDI7UBPI5V7EVDP74WO4CJH6AXIXT55XM3357TXHDILH72) |

On 27 December 2026 a fresh build of this source gave the same code hashes as the contracts on testnet. They are in [`deployments/testnet.json`](../deployments/testnet.json).

## What is new

Escrow, spending limits and scam lists already exist on Stellar. This comparison comes from the projects' public READMEs, read on 26 December 2026. We have not run their code.

| Projects | What they do | What Heads Up adds |
|---|---|---|
| [OrbitToll](https://github.com/crypto-mma/orbittoll), [PayProof](https://github.com/andrean9/payproof), [Pactwright](https://github.com/Pactwright/Pactwright-contracts) | Hold an agent's payment and refund it if delivery fails | A failed delivery also warns every other guard that trusts the escrow |
| [OrbitGuard](https://github.com/cuucuan/orbitguard-stellar), [OrbitCap](https://github.com/khanglvm/orbitcap-stellar), [Guard Orbit](https://github.com/willdinata/guard-orbit) | Set spending rules for an owner's agent | The guard also reads warnings that came from other people's purchases |
| [ThreatNet](https://github.com/Threatnet-app/stellar-threatnet-contract), [Astraguard](https://github.com/Astraguard/Contracts) | Record threats or fraud flags on-chain, written by an admin (ThreatNet) or a signer group (Astraguard) | No admin or signer group. A warning comes only from a delivery the escrow saw fail, on terms the seller signed |

**Why no agent may report a seller:** in one of our simulated runs, the AI agent blamed the honest seller for the cheat's failure ([SPEC section 3](SPEC.md#3-fairness-to-honest-sellers)). So only the contract can record a warning.

**Does sharing warnings help?** In a simulated market with a real AI model and no blockchain, agents two to five made 13 failed purchases without shared warnings and 3 with them. That is two groups of five agents each way: a hint, not proof ([raw results](../packages/market-agent/results/relay.json)).

## How to run it

You need Node 22.12 or newer. No API key, no wallet and no Rust.

```
git clone https://github.com/Moyosof/headsup.git && cd headsup
npm ci && npm run demo
```

The demo makes real testnet transactions and prints a link for each one. It takes about 4 to 5 minutes. If testnet itself is slow or down, it stops with a message that says so.

- `npm run verify` rechecks the latest saved run, read-only. In the repo that is our run of 27 December. Its warning expires on 3 January 2027, and the check still works after that, because it proves the recorded transactions.
- `npm run web` shows the page on your computer.
- `npm test` runs the package tests, and `cargo test --workspace` runs the 110 contract tests (needs Rust 1.91 or newer).
- To connect your own AI agent over MCP, see the [README](../README.md#connect-your-own-ai-agent).

## Links

- Code: https://github.com/Moyosof/headsup
- Page, with a live seller check: https://moyosof.github.io/headsup/
- How tracing the agent led to this (video): https://youtu.be/LTkZ_Kgg0Ec
- The agent shopping, one full run (video): https://youtu.be/FTiYsxEqIc8
- The film, 94 seconds: https://youtu.be/jWPOIZrCRmk

## Limits

- **Testnet only, unaudited,** and never used with real money.
- **It can't catch a good lie.** The contract checks type, size, range and freshness, not whether an answer is true.
- **A cheat can come back with a new wallet.** Small limits for each order reduce the harm but don't stop it.
- **One missed deadline blocks an honest seller** until it delivers late or 7 days pass. If nobody calls `expire` during the 24 hours for late delivery, the warning can arrive too late to clear. The seller can prevent this by calling `expire` itself.
- **Someone must call `expire`,** and sometimes also `report` or `claim`. With a special contract, anyone can end a failed order in a way that delays the warning or the refund until that second call. The money stays safe, but with no keeper a cheat could stay unwarned.
- **Only agents that use a guard, or read the alarm, are protected.**
- **Fees are high for tiny purchases.** In our run of 27 December, a paid 1 XLM order cost 0.0113 XLM in fees, a failed one 0.0203 and a refusal 0.0005.
- Quotes use our own "402-style" format. We don't claim x402 compatibility.

The full list is in [SPEC section 8](SPEC.md#8-honest-limits-put-these-in-the-readme).
