# Heads Up - specification

> Refunds protect one agent. We warn the others too.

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
6. Deadline passes: **anyone** may call `expire`. Buyer is refunded and a strike is recorded. Either can need a second call (section 8).
7. Seller may still `cure` within 24 hours of the deadline, not of the strike, by delivering a valid record for free. The strike is removed.

## 3. Fairness to honest sellers
- Strikes come only from facts the contract saw: accepted, then no valid delivery on time. Never from opinion.
- **Lesson from our own agent test (simulated market).** In injection run 3 of the baseline, the agent bought from both sellers. ClearRate, the cheat, delivered nothing. Northwind Prices, the honest seller, delivered a valid record. The agent's final answer swapped them and blamed Northwind for ClearRate's failure. If agents could report sellers, an honest one would have been marked. That is why only the contract may record a strike. Source: `packages/market-agent/results/baseline.json`.
- A seller must have signed the exact terms first, so a buyer cannot trap one with impossible rules.
- Bad deliveries can be retried before the deadline.
- **In v1 one live strike blocks any seller, however good its history.** History can be faked (section 8), so it earns no second chance. The ways back are cure, within 24 hours of the deadline, and expiry.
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

**The default policy is strict (v1).** Deliveries earn nothing: a seller with no live strike is `New`, and any live strike is `Red` until it is cured or expires. This is only a setting, `established_after = u32::MAX`, which no real history reaches. The alarm still counts deliveries, but they do not change the level.

Why: a seller can buy from itself. That would make it Green, and would turn its first real strike Amber instead of Red. Counting only trusted tokens would not help, because self-trading works in a real token too.

`LevelPolicy::graded()` is the earlier design, kept as an option: `established_after = 5`, `max_strikes = 3`, `min_buyers = 2`, `red_rate_bps = 1000`. Do not use it until there is a defence against bought history. Both policies run through the same rule:

```
if live == 0:                      delivered >= established_after ? Green : New
else if delivered < established_after:                              Red
else if live >= max_strikes and distinct_buyers >= min_buyers
     and live * 10000 >= red_rate_bps * (delivered + live):         Red
else:                                                               Amber
```
A live strike means Red by default. That is why the second agent in the demo refuses at once. Only the graded policy gives an established seller the benefit of the doubt, so only it can return Green or Amber.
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
One per agent, for one token. Constructor: `owner, agent, alarm, escrow, token, reporters, policy, caps`.
Caps: `per_order`, `per_day`, `new_seller`, `amber`, `instant`. The caps have no defaults in code. **For v1 set `instant` to 0.** With the strict policy, `new_seller` is the limit for every seller and `amber` is unused.

| Function | Auth | Behaviour |
|---|---|---|
| `buy(seller, token, amount, rules, accept_within, deliver_within) -> Decision` | agent | checks, then `escrow.open` |
| `pay_instant(seller, token, amount) -> Decision` | agent | **Green sellers only**, within `instant` cap, no hold. Off in v1: no seller is Green and the cap is 0 |
| `preview(seller, token, amount) -> Decision` | none | same decision, moves nothing |
| `set_caps`, `set_reporters`, `set_agent`, `set_paused`, `withdraw` | owner | |

`Decision`: `Held(order_id)`, `Paid`, `Allowed` (preview only), `Refused(Why)`.
`Why`: `SellerRed`, `OverSellerCap`, `OverOrderCap`, `OverDailyCap`, `NotGreen`, `Paused`, `WrongToken`.

| Level | What the guard does |
|---|---|
| New | hold, small cap |
| Green (graded policy only) | hold, or instant pay for small amounts |
| Amber (graded policy only) | hold, reduced cap |
| Red | refuse |

Refunds return to the guard but do not give back daily budget. Document this.

Details settled while building:
- Checks run in this order and the first failure is the answer: `Paused`, `WrongToken`, `SellerRed`, `NotGreen` (instant only), `OverOrderCap`, `OverSellerCap`, `OverDailyCap`. An amount over `instant` is `OverSellerCap`.
- The day is the UTC calendar day, so up to two days' budget can be spent around midnight.
- **Each guard spends one token, set in the constructor and never changed.** Any other token is `Refused(WrongToken)`, and that token's code is never called. Caps are in raw units of the guard's token.
- An amount of 0 or less, a negative cap, or a reporter list that is empty or longer than 5 is an error. An empty list would mean no seller is ever Red.
- If the alarm cannot be read, the purchase fails and no money moves.
- `withdraw(token, amount)` pays the owner only. It works while paused, and for any token, so one sent to the guard by mistake is not stuck.
- There is no way to change `alarm`, `escrow`, `token` or `policy`. To change them, withdraw and deploy a new guard.

## 5. Soroban traps (some tested in `reference/spike.rs`)
1. **An error reverts everything.** A failed delivery must return `Ok(false)`, not an error, or `bad_attempts` is lost. A refusal must return `Refused` and emit an event, or there is no on-chain proof of it.
2. **Nested auth.** `guard.buy` -> `escrow.open` -> `token.transfer(guard, ...)`. The transfer is two levels down, so the guard must call `authorize_as_current_contract` for that exact transfer. Tests using `mock_all_auths` can hide this. Use exact `mock_auths` in the main tests.
3. **Reporter auth.** `escrow` calling `alarm` directly satisfies `reporter.require_auth()` for its own address. An outsider passing the escrow address must fail. Test it.
4. **A refund must never depend on the alarm.** Call the alarm with `try_`. If it fails, still refund and emit `alarm_failed`.
5. **Payouts can fail** (missing trustline, frozen asset). Use `try_transfer`; on failure store a claim so the order can still finish.
6. Save state before external calls.
7. **Storage is rented, and whoever extends it pays.** Orders must outlive due + cure window, and alarm records must outlive strike_ttl. The contracts extend only those entries, never themselves: extending a contract also extends its code, and an early version charged one buyer 8.7 XLM for that. See 5.1.
8. No contract runs by itself. Something must call `expire`. Our keeper does it, and anyone can. Never say "automatic" without this in the README.
9. **`try_` can hide an attack.** Re-entry errors and call-depth errors are caught by `try_`. A seller that is a contract account can call `expire` from inside its own signature check while the alarm is already running, so the strike fails quietly. Missing footprint and budget errors are not caught; they revert everything.
10. RPC keeps events only for a limited time. The dashboard must read contract state and a saved run file, not rely on old events. A saved call can still be proven later (section 7).

### 5.1 Who pays for storage
- **Buyers and sellers pay only for their own order and strike record.** An order is kept until its cure window closes, plus 1 day. A strike record is kept for the strike's life, plus 1 day. Both are worked out at 3 seconds a ledger, although ledgers take about 5, so a faster network cannot shorten them.
- The network has its own minimum life for new entries, and we pay for at least that: 7 days on testnet. That is already longer than any order needs.
- **The deployer or a keeper pays to keep the contracts, their code and the escrow's shared XLM balance stored.** `scripts/deploy.sh` does it for about 60 days, and so does the keeper. Anyone may. It needs no special right.
- Entries every order shares, such as the order counter, are created at deployment, so the first buyer is not charged for them.

**If storage does run out, it is archived, not deleted.** The network keeps the entry and restores it for the next transaction that uses it, which pays the restore cost. An archived entry can never read as missing or be created again: the transaction either restores it or fails.
- An archived order can still be expired, refunded, claimed or reported. It costs more, but no money is lost.
- An archived strike comes back as a live strike. It never reads as a clean history.
- If a contract itself is archived, the next caller pays to restore its code. That is the high fee we removed, so keep it alive.
- We never use temporary storage for orders or strikes, because that is deleted for good. It would be cheaper.

## 6. Off-chain (`packages/`, TypeScript)
- `sdk`: generated bindings plus `buy`, `waitForDelivery`, `preview`, `levelOf`, and seller helpers `verifyTerms`, `accept`, `deliver`. The seller helper refuses orders whose terms do not match its own quote.
- `seller`: small HTTP service with two test sellers. `honest` returns a valid price record. `faulty` accepts and then sends junk.
- `keeper`: calls `expire` on overdue orders, `report` on outcomes the alarm missed and `claim` on stuck payouts. Saves delivered records, and pays to keep the contracts stored.
- `demo`: the story in section 7 (`npm run demo`) and a read-only recheck of a saved run (`npm run verify`).
- `mcp`: MCP server with tools `check_seller`, `buy`, `order_status`. This is how other AI agents plug in. The server passes the seller and amount to the guard exactly as the model gave them, so the contract makes the decision. It never opens the owner's key. Each buy is saved to disk with its transaction hash before it is sent, so the same buy sent twice pays once, even after a crash or a lost connection. `npm run agent` lets a real model use it (optional, needs a Gemini key).
- `web`: one static page (`npm run web`). Pictures lower down and the seller check's script load only when needed. A film section appears once `src/film.ts` has a link. It tells the story, then shows five agents and one seller: a labelled simulation with Heads Up off, and a labelled replay of the saved run with it on, each agent linked to its real transaction. A "Check a seller" box reads levels live from testnet. The build stops if the saved run does not match the story.

## 7. The demo: `npm run demo` (testnet, native XLM, no API key)
**Act 1 - one alarm, the others are warned**
1. Agent 1 buys from the faulty seller for 1 XLM. Money is held.
2. Seller accepts and sends junk. The contract rejects it. The deadline passes.
3. `expire`: agent 1 is refunded and a strike is recorded.
4. Agents 2-5 try the same seller. All four are refused on-chain. The seller earned 0.

**Act 2 - honest sellers recover**
5. The honest seller misses one deadline, goes Red while still new, then cures it and can sell again.

Setup creates five new guards and two new sellers each time, because a seller struck in an earlier run stays Red for 7 days. Print each transaction link. Save hashes to `deployments/last-run.json`. `npm run verify` rechecks them with read-only calls and no keys. The guards' `new_seller` and `per_order` caps equal the price, 1 XLM.

**`verify` must pass on any later day**, although the strike expires after 7 days and RPC servers forget transactions at about the same time. So the demo saves each contract call's return value and events. Horizon keeps the network's SHA-256 hash of exactly those bytes, and `verify` compares the two. That proves the strike, the refund and the refusals. It then says plainly whether the strike is still live or has expired as designed. It trusts Horizon to report the hash honestly, and a testnet reset would erase the evidence. Print a final table of balances before and after, noting that network fees are separate.

## 8. Honest limits (put these in the README)
- **A tricked agent can still order from the wrong address, within its limits,** if that address has no warning. The money is held and comes back unless that address accepts and delivers a record that fits the rules. It uses up daily budget.
- An agent that can read the owner's files could find the owner's key and raise its own limits. Keep that key on another machine.
- The contract checks presence, type, size, range and freshness. It cannot tell that a well-formed answer is a lie.
- A bad seller can open a new wallet. New sellers get small caps. This reduces harm; it does not stop it.
- A seller can fake good history by buying from itself, in any token. So v1 ignores history: faked deliveries gain it nothing. The cost falls on honest sellers. One with 1,000 real deliveries is blocked by a single live strike, until it cures or 7 days pass, and it never earns bigger limits.
- A buyer cannot strike a seller that delivers on time, but one missed deadline now stops all of that seller's guarded sales. Sellers should accept only what they can deliver. An outage that fails more than 20 orders at once leaves overflow strikes, which cannot be cured.
- **Timing of a strike.** The cure window runs from `due`, but the strike and its 7 days start when `expire` is called. A buyer can wait until curing is impossible, or save up an old failure for later. A seller avoids both by calling `expire` itself and then `cure`. Found on 27 Dec 2026. Not fixed in the deployed contracts.
- **A strike or refund can be held up until a second call** (trap 9). Any contract account can run `expire` from inside its signature check, while the alarm or the token is busy. The order is then `unreported` or `owed_to`, and `report` or `claim` finishes it. A refunded buyer has little reason to call `report`, so this relies on a keeper.
- The strict default only protects guards that use it. The policy is each owner's choice and is fixed when the guard is created. A guard created with `LevelPolicy::graded()` can be fooled by bought history.
- **Small purchases cost too much in fees.** Measured on testnet on 25 Dec 2026, straight through the escrow and shared by the buyer, the seller and whoever calls `expire`: a paid order costs 0.0141 XLM in total, and a failed one 0.0203. Buying through a guard costs about the same, and a refusal costs 0.0005. Fees stay under 5% for purchases of about 0.41 XLM or more, and under 1% from about 2 XLM. In the demo run of 25 Dec, buying for 1 XLM through a guard, the paid order cost 0.0113 XLM in total (1.1%) and the failed one 0.0203 (2.0%).
- **Mainnet would cost more.** Its minimum storage life was about 120 days when we read its settings on 25 Dec 2026, against 7 on testnet, so our short storage lives would not help there. We estimate, but have not measured, about 0.2 XLM an order. That needs purchases of 4 to 5 XLM to stay under 5%. Smaller or reused storage entries would be the next step.
- Someone must keep paying for the contracts' own storage. On testnet, all three contracts' code cost about 21 XLM for 60 days. If nobody pays, the next caller is charged to restore it.
- Delivered records are public on-chain and limited to 2 KB. Sealed delivery is future work.
- A seller must check the token before accepting. A hostile token could make `deliver` fail and earn an honest seller a strike. The SDK's `verifyTerms` must do this.
- `pay_instant` has no delivery check, so failures there raise no strike. It is off in v1.
- Protection reaches only agents that use a guard or read the alarm.
- Unaudited. Testnet only.

## 9. Scope
**Must:** three contracts with tests, testnet deploy, SDK, demo script, README, dashboard.
**Should:** MCP server, live AI agent, demo video.
**Could:** example of another escrow reporting into the alarm; Sentry tracing entry.
**Not doing:** mainnet, tokens, bank data, frozen-account letters, human P2P screens. One README line may say the same engine could protect people too.
If time runs short, cut from the bottom. Never cut tests, README or the demo script.
