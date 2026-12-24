# Heads Up - specification

> Refunds protect one agent. We protect all of them.

"Heads Up" is a working name. Search for clashes before publishing.

## 1. Problem
AI agents can now pay on Stellar by themselves. Stellar's agent guides cover spending caps and human approval, but the pages we read do not cover checking delivery, refunds or warning other agents. If a seller fails one agent, the next agent has no way to know.

Existing work we respect and must credit:
- Pay on delivery: OrbitToll, PayProof, Pactwright. Each protects one purchase at a time.
- Agent spending guards: OrbitGuard, OrbitCap, Guard Orbit and others. Limits and allowlists for one owner.
- Shared scam lists: ThreatNet, Astraguard. Reports pass through moderators or an approved signer group.

**Our twist:** a failed delivery is witnessed by a contract and becomes a shared warning with no person accusing anyone and no person approving it. Guards read that warning inside the purchase call.

## 2. Flow
1. Seller quotes terms off-chain (402-style JSON): price, token, field rules, time limits.
2. Agent calls `guard.buy`. The guard reads the seller's level from `alarm`.
3. Allowed: money goes from guard to `escrow`, order is **Open**. Refused: no money moves, a `refused` event is emitted.
4. Seller signs `accept`. **No acceptance means no strike, ever.** The seller agreed to these exact rules and this deadline.
5. Seller signs `deliver` with a typed record. The contract checks it against the rules.
   - Passes: seller is paid, a delivery is recorded.
   - Fails: nothing is paid. The seller may retry until the deadline.
6. Deadline passes: **anyone** may call `expire`. Buyer is refunded and a strike is recorded.
7. Seller may still `cure` within 24 hours by delivering a valid record for free. The strike is removed.

## 3. Fairness to honest sellers
- Strikes come only from facts the contract saw: accepted, then no valid delivery on time. Never from opinion.
- **Lesson from our own agent test (simulated market).** In injection run 3 of the baseline, the agent bought from both sellers. ClearRate, the cheat, delivered nothing. Northwind Prices, the honest seller, delivered a valid record. The agent's final answer swapped them and blamed Northwind for ClearRate's failure. If agents could report sellers, an honest one would have been marked. That is why only the contract may record a strike. Source: `packages/market-agent/results/baseline.json`.
- A seller must have signed the exact terms first, so a buyer cannot trap one with impossible rules.
- Bad deliveries can be retried before the deadline.
- One miss does not block an established seller. It becomes amber, with smaller limits.
- Cure removes a strike. Uncured strikes expire after 7 days.
- No separate "challenge" step is needed: a valid on-time delivery is on-chain, so a strike cannot coexist with it.

## 4. Contracts (Rust, `contracts/`)
`contracts/interface` is a plain library with the shared types and call signatures. It is not deployed.

### 4.1 `alarm` - shared memory
No admin. Any contract may report, but signals are stored **per reporter**, and each guard chooses which reporters it trusts. So a fake reporter only affects guards that chose to trust it.

Constructor: `strike_ttl_secs: u64` (7 days; short in tests).

| Function | Auth | Behaviour |
|---|---|---|
| `record_delivery(reporter, seller, order_id)` | reporter | delivered += 1 |
| `record_strike(reporter, seller, buyer, order_id, reason)` | reporter | append strike; details kept for up to 20 live strikes, the rest counted as overflow (see below) |
| `record_cure(reporter, seller, order_id)` | reporter | remove that strike if present |
| `stats(reporter, seller) -> Stats` | none | `{delivered, live_strikes, distinct_buyers, last_strike_at, overflow}` |
| `level(reporters: Vec<Address>, seller, policy: LevelPolicy) -> Level` | none | up to 5 reporters, combined |

`Reason`: `NothingDelivered`, `InvalidDelivery`.
A strike is live while `now < at + ttl`.

`LevelPolicy` defaults: `established_after = 5`, `max_strikes = 3`, `min_buyers = 2`, `red_rate_bps = 1000`.

```
if live == 0:                      delivered >= established_after ? Green : New
else if delivered < established_after:                              Red
else if live >= max_strikes and distinct_buyers >= min_buyers
     and live * 10000 >= red_rate_bps * (delivered + live):         Red
else:                                                               Amber
```
An unproven seller with a live strike is Red. That is why the second agent in the demo refuses at once. An established seller gets the benefit of the doubt.
With several reporters, sum deliveries and strikes, and count distinct buyers across all of them. Ignore duplicate reporters.

**Overflow: a live strike is never pushed out.** An earlier draft said "keep newest 20". That let a cheat fail real buyers, fail 20 orders placed with itself to push the real strikes out, then cure its own 20 and look clean. It also meant a seller with over 180 deliveries could never turn Red. Instead:
- Expired strikes are dropped first. Up to 20 live strikes keep full details.
- Any more are added to `overflow`, a count that stays live until `ttl` after the latest one was added.
- `live_strikes` includes `overflow`, and any live overflow counts as meeting `min_buyers`.
- Overflow strikes cannot be cured, only expire. This affects only sellers with more than 20 live strikes at once.

Details settled while building:
- `distinct_buyers` and `last_strike_at` describe live strikes only. `last_strike_at` is 0 if there are none.
- A second strike for an order that is still stored is ignored.
- More than 5 reporters is an error, counted before duplicates are removed. An empty list has no history, so it reads as `New`.
- A cure removes the strike and does not add a delivery.
- `strike_ttl_secs` must be from 1 second to 30 days.

### 4.2 `escrow` - hold and check
No admin, no upgrade. Constructor: `alarm: Address`.

```
enum Field { Int(i128), Text(String), Blob(Bytes) }
enum Kind  { Int, Text, Blob, Time }
struct Rule { name: Symbol, kind: Kind, min: i128, max: i128 }
enum State { Open, Accepted, Delivered, Lapsed, Failed, Cured }
```
- `Int`: value within min..max. `Text`/`Blob`: length within min..max.
- `Time`: an `Int` in unix seconds, not in the future, and at most `max` seconds old.
- Extra fields not named in the rules make the record invalid. Duplicate rule names are rejected at `open`.

| Function | Auth | Behaviour |
|---|---|---|
| `open(buyer, seller, token, amount, rules, accept_within, deliver_within) -> u64` | buyer | pull funds, state Open |
| `accept(id)` | seller | before `accept_by`; sets `due = now + deliver_within` |
| `deliver(id, record) -> bool` | seller | `now <= due`; pays if valid; else `bad_attempts += 1` and returns false |
| `expire(id)` | anyone | Open past `accept_by`: refund, Lapsed, **no strike**. Accepted past `due`: refund, Failed, strike |
| `cure(id, record) -> bool` | seller | Failed, within 24h of `due`, valid record: Cured, strike removed |
| `claim(id)` | anyone | retry a payout or refund that could not be sent; pays only the recorded recipient |
| `report(id)` | anyone | resend a strike or delivery the alarm could not take |
| `order(id) -> Order` | none | read |

Limits: amount > 0; buyer != seller; 1-8 rules; accept_within 10s-1h; deliver_within 10s-24h; Text/Blob at most 2048 bytes, counted across the whole record.
`InvalidDelivery` is the reason when `bad_attempts > 0`, otherwise `NothingDelivered`.

Details settled while building:
- Deadlines are inclusive: `accept` works up to and including `accept_by`, `deliver` up to `due`, `cure` up to `due` + 24h. `expire` works from one second later.
- The 2048-byte limit is the sum of `max` over all Text and Blob rules. Delivered records go out in an event, and eight fields of 2 KB could exceed the network's event limit, which would stop an honest seller delivering.
- `Time` rules must have `min = 0`. Every rule needs `min <= max`. Ledger time runs a few seconds behind real time, so sellers should stamp records slightly in the past.
- `open` checks that the escrow received the full amount, so a token that takes a fee cannot leave the escrow short.
- **Alarm calls that fail are remembered.** A crafted `expire` can make the alarm call fail while the refund succeeds (see trap 9). The order is marked `unreported`, and anyone may call `report` until the alarm has it. A late strike starts its 7 days when it is reported.
- `cure` fails if the alarm cannot be reached, so the seller can try again. It never ends up Cured with its strike still standing. The one exception is an overflow strike (4.1).
- The delivered record is published in the `delivered` or `cured` event. It is not kept in contract storage.

### 4.3 `guard` - the agent's wallet
One per agent. Constructor: `owner, agent, alarm, escrow, reporters, policy, caps`.
Caps: `per_order`, `per_day`, `new_seller`, `amber`, `instant`.

| Function | Auth | Behaviour |
|---|---|---|
| `buy(seller, token, amount, rules, accept_within, deliver_within) -> Decision` | agent | checks, then `escrow.open` |
| `pay_instant(seller, token, amount) -> Decision` | agent | **Green sellers only**, within `instant` cap, no hold |
| `preview(seller, amount) -> Decision` | none | same decision, moves nothing |
| `set_caps`, `set_reporters`, `set_agent`, `set_paused`, `withdraw` | owner | |

`Decision`: `Held(order_id)`, `Paid`, `Allowed` (preview only), `Refused(Why)`.
`Why`: `SellerRed`, `OverSellerCap`, `OverOrderCap`, `OverDailyCap`, `NotGreen`, `Paused`.

| Level | What the guard does |
|---|---|
| New | hold, small cap |
| Green | hold, or instant pay for small amounts |
| Amber | hold, reduced cap |
| Red | refuse |

Refunds return to the guard but do not give back daily budget. Document this.

Details settled while building:
- Checks run in this order and the first failure is the answer: `Paused`, `SellerRed`, `NotGreen` (instant only), `OverOrderCap`, `OverSellerCap`, `OverDailyCap`. An amount over `instant` is `OverSellerCap`.
- The day is the UTC calendar day, so up to two days' budget can be spent around midnight.
- **Caps count raw token units and do not look at which token is used.** The daily budget is shared by all tokens. Fund a guard with one token only.
- An amount of 0 or less, a negative cap, or a reporter list that is empty or longer than 5 is an error. An empty list would mean no seller is ever Red.
- If the alarm cannot be read, the purchase fails and no money moves.
- `withdraw(token, amount)` pays the owner only. It works while paused.
- There is no way to change `alarm`, `escrow` or `policy`. To change them, withdraw and deploy a new guard.

## 5. Soroban traps (some tested in `reference/spike.rs`)
1. **An error reverts everything.** A failed delivery must return `Ok(false)`, not an error, or `bad_attempts` is lost. A refusal must return `Refused` and emit an event, or there is no on-chain proof of it.
2. **Nested auth.** `guard.buy` -> `escrow.open` -> `token.transfer(guard, ...)`. The transfer is two levels down, so the guard must call `authorize_as_current_contract` for that exact transfer. Tests using `mock_all_auths` can hide this. Use exact `mock_auths` in the main tests.
3. **Reporter auth.** `escrow` calling `alarm` directly satisfies `reporter.require_auth()` for its own address. An outsider passing the escrow address must fail. Test it.
4. **A refund must never depend on the alarm.** Call the alarm with `try_`. If it fails, still refund and emit `alarm_failed`.
5. **Payouts can fail** (missing trustline, frozen asset). Use `try_transfer`; on failure store a claim so the order can still finish.
6. Save state before external calls.
7. Extend TTL on instance and persistent entries. Orders must outlive due + cure window. Alarm entries must outlive strike_ttl.
8. No contract runs by itself. Something must call `expire`. Our keeper does it, and anyone can. Never say "automatic" without this in the README.
9. **`try_` can hide an attack.** Re-entry errors and call-depth errors are caught by `try_`. A seller that is a contract account can call `expire` from inside its own signature check while the alarm is already running, so the strike fails quietly. Missing footprint and budget errors are not caught; they revert everything.
10. RPC keeps events only for a limited time. The dashboard must read contract state and a saved run file, not rely on old events.

## 6. Off-chain (`packages/`, TypeScript)
- `sdk`: generated bindings plus `buy`, `waitForDelivery`, `preview`, `levelOf`, and seller helpers `verifyTerms`, `accept`, `deliver`. The seller helper refuses orders whose terms do not match its own quote.
- `seller`: small HTTP service with two test sellers. `honest` returns a valid price record. `faulty` accepts and then sends junk.
- `keeper`: calls `expire` on overdue orders.
- `mcp`: MCP server with tools `check_seller`, `buy`, `order_status`. This is how other AI agents plug in.
- `web`: static dashboard, five agent tiles and one seller. Live reads from testnet, plus a clearly labelled replay of a saved real run.

## 7. The demo: `npm run demo` (testnet, native XLM, no API key)
**Act 1 - one alarm, everyone safe**
1. Agent 1 buys from the faulty seller for 0.1 XLM. Money is held.
2. Seller accepts and sends junk. The contract rejects it. The deadline passes.
3. `expire`: agent 1 is refunded and a strike is recorded.
4. Agents 2-5 try the same seller. All four are refused on-chain. The seller earned 0.

**Act 2 - honest sellers recover**
5. The honest seller misses one deadline, goes Red while still new, then cures it and can sell again.

Print each transaction link. Save hashes to `deployments/last-run.json`. Print a final table of balances before and after, noting that network fees are separate.

## 8. Honest limits (put these in the README)
- The contract checks presence, type, size, range and freshness. It cannot tell that a well-formed answer is a lie.
- A bad seller can open a new wallet. New sellers get small caps. This reduces harm; it does not stop it.
- A seller can fake good history by buying from itself. It costs little, because the escrow accepts any token, even a worthless one made by the seller. Money held in escrow is still safe. `pay_instant` is not: a tricked agent could pay such a seller repeatedly, up to `per_day`. Setting `instant` to 0 turns instant payments off. A future fix is weighting by independent buyers and trusted tokens.
- Deliveries count forever, strikes for 7 days. A seller with 1,000 deliveries needs 112 live strikes to turn Red. Until then it is Amber, with smaller limits.
- Delivered records are public on-chain and limited to 2 KB. Sealed delivery is future work.
- A seller must check the token before accepting. A hostile token could make `deliver` fail and earn an honest seller a strike. The SDK's `verifyTerms` must do this.
- `pay_instant` has no delivery check, so failures there raise no strike.
- Protection reaches only agents that use a guard or read the alarm.
- Unaudited. Testnet only.

## 9. Scope
**Must:** three contracts with tests, testnet deploy, SDK, demo script, README, dashboard.
**Should:** MCP server, live AI agent, demo video.
**Could:** example of another escrow reporting into the alarm; Sentry tracing entry.
**Not doing:** mainnet, tokens, bank data, frozen-account letters, human P2P screens. One README line may say the same engine could protect people too.
If time runs short, cut from the bottom. Never cut tests, README or the demo script.
