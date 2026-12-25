# Build report

Plain-English log of the unattended work on Prompts 2 to 6. All numbers are copied from real output.

## Prompt 2 - the alarm contract: done

### 1. What works now
The alarm remembers deliveries and strikes for each seller and turns them into New, Green, Amber or Red.

```
cargo test -p headsup-alarm
test result: ok. 30 passed; 0 failed; 0 ignored
cargo fmt --check: ok    clippy -D warnings: ok
headsup_alarm.wasm: 8374 bytes, 6 exported functions
```
Tested: every row of the level table and both sides of each boundary, expiry to the exact second, cures, the 20-strike limit, one buyer against two, several reporters, and outsiders or other contracts trying to write as someone else. No test in this contract uses `mock_all_auths`.

### 2. What failed or is unfinished
Nothing.

### 3. Choices made for you
- **Changed "keep newest 20 strikes".** I had asked you about this. As written, a cheat could push real strikes out with failed orders placed with itself, cure those, and look clean. Now a live strike is never pushed out. Any past 20 are counted as overflow, which cannot be cured and expires after 7 days. SPEC 4.1 explains it.
- `stats` also returns `overflow`, so anyone can see it.
- The smaller gaps from my last message are settled as I proposed there, and written into SPEC 4.1.
- The strike lifetime must be from 1 second to 30 days, so stored records always outlive their strikes.
- Added `contracts/interface`, a small library of shared types. It is not a contract and is never deployed.

### 4. Hostile review
That happens in Prompt 4. The strike-burying problem above was found and fixed here.

### 5. What I need from you
Please read the overflow rule in SPEC 4.1 and say if you disagree.

## Prompt 3 - the escrow contract: done

### 1. What works now
The escrow holds a payment, checks the delivery against the agreed rules, then pays the seller or refunds the buyer. It tells the alarm how each order ended.

```
cargo test -p headsup-escrow
test result: ok. 40 passed; 0 failed; 0 ignored
cargo fmt --check: ok    clippy -D warnings: ok
headsup_escrow.wasm: 15623 bytes, 9 exported functions
```
Every item in Prompt 3's test list is covered, using exact signatures. The one exception is the random test, which allows all signatures because it checks money, not permissions. It runs 40 random sequences of 60 steps. After every step the escrow must hold exactly what it owes.

### 2. What failed or is unfinished
Nothing is unfinished. The random test failed twice on the way, because it wasn't reaching every kind of ending. The money check itself never failed. I made the test aim better and did not relax what it demands.

### 3. Choices made for you
- **Added `report(id)`**, which is not in the original spec. A seller could make its strike disappear without it (see 4).
- **The 2048-byte limit covers the whole record**, not each field, so a large record cannot hit the network's event limit and stop an honest seller delivering.
- Deadlines are inclusive. `Time` rules must have `min = 0`.
- `cure` fails if the alarm cannot be reached, so the seller can try again.
- `open` refuses a token that delivers less than the amount asked for.
- The delivered record is published in an event, not stored in the contract. The SDK must save it promptly.

### 4. Hostile review (found while building)
- **High, fixed: dodging a strike.** A seller whose address is a contract could trigger `expire` from inside the alarm's own signature check. The buyer was refunded but the strike was silently lost. I wrote the attack as a test and it worked. The escrow now remembers any report the alarm did not take, and anyone can resend it.

### 5. What I need from you
Nothing new. For Prompt 6, the keeper should call `report` as well as `expire`, and sellers should stamp records a few seconds in the past, because ledger time runs slightly behind.

## Prompt 4 - the guard, the full story and the hostile review: done

### 1. What works now
The guard is the agent's wallet. It reads the alarm inside the purchase call, then holds, pays or refuses. The full story runs in tests with all three real contracts and five guards.

```
cargo test --workspace --locked
  alarm    30 passed; 0 failed
  escrow   40 passed; 0 failed
  guard    22 passed; 0 failed
  story     4 passed; 0 failed
  total    96 passed; 0 failed; 0 ignored
cargo fmt --check: ok    clippy -D warnings: ok    npm run typecheck: ok
headsup_alarm.wasm 8374 bytes, headsup_escrow.wasm 15623, headsup_guard.wasm 12245
```
- **Act 1:** the faulty seller sends junk to agent 1. Agent 1 is refunded and agents 2 to 5 refuse the seller. All five guards end with exactly what they started with, and the seller earns 0.
- **Act 2:** a new honest seller misses one deadline and goes Red. It cures the order, then sells again.

Two extra checks, run once and not kept in the repo:
- **Do the tests notice broken code?** I broke 9 important lines, one at a time. The tests caught all 9.
- **Do the compiled files work together?** Yes, in the local test environment. The most expensive call was a refusal reading 100 strikes from 5 reporters, at 7,053,607 instructions. This check allowed all signatures, because it measured cost.

### 2. What failed or is unfinished
No check is failing. Nothing has run on testnet, because Prompt 5 was not started. CI has still never run, because there is no GitHub remote.

### 3. Choices made for you
- When several limits are broken, the reason given follows a fixed order, listed in SPEC 4.3.
- The day resets at midnight UTC.
- An empty reporter list is an error, because no seller would ever be Red.
- If the alarm cannot be read, nothing is bought.
- `withdraw` pays the owner only, and works while paused.

### 4. Hostile review

| Severity | Problem | Status |
|---|---|---|
| High | A seller could push real strikes out of the alarm with its own failed orders, then cure those | **Fixed**, tested |
| High | A seller that is a contract could make its own strike vanish by calling `expire` from inside the alarm | **Fixed**, tested |
| High | A seller can buy itself a Green level with five orders in a worthless token | **Closed for v1** on 25 Dec: history earns nothing by default. See Decisions below |
| Medium | A busy seller could never turn Red, because the count stopped at 20 | **Fixed**, tested |
| Medium | Large records could exceed the event limit and stop an honest seller delivering | **Fixed**: 2048 bytes for the whole record |
| Medium | A hostile token could stop an honest seller delivering and earn it a strike | **Open**: the SDK must check the token before accepting (Prompt 6) |
| Medium | Caps ignore which token is spent, so a guard holding two tokens is not properly limited | **Fixed** on 25 Dec, tested: each guard spends one token |
| Low | A token that takes a fee could leave the escrow short | **Fixed**, tested |
| Low | If nobody calls `report`, a dodged strike stays missing | **Open**: the keeper must call it (Prompt 6) |
| Low | Two days' budget can be spent around midnight UTC | Accepted, documented |

Also attacked, and it held: a fake token trying to take the guard's real money, wrong signers on every function that needs a signature, forged reports, double refunds, double claims, and negative amounts.

For the two highest problems, the burying flaw was found on paper before any code existed, so its test was written with the fix. The dodge test proves the attack works, then shows the strike being recovered.

### 5. What I need from you
1. **Bought history.** Money held in escrow stays safe, but a tricked agent could use `pay_instant` to pay such a seller up to its whole daily budget. I recommend setting `instant` to 0 in the demo, and later counting only deliveries paid in tokens the guard trusts. That changes the product, so I left it.
2. **Caps and tokens.** Should each guard be locked to one token? I recommend yes. It is a small change, but it alters the constructor, so do it before Prompt 5.
3. Confirm you are happy with the overflow rule (SPEC 4.1) and the new `report` function (SPEC 4.2).

## Decisions made on 25 Dec, before Prompt 5

1. **Bought history: strict by default.** Deliveries earn nothing, any live strike is Red until cured or expired, and `instant` is 0. This needed no change to contract logic, only to the default policy. The earlier rules are still available as `LevelPolicy::graded()`, which SPEC says not to use yet.
   - New story test: a seller fakes 5 deliveries, then fails agent 1. Agents 2 to 5 refuse. The same test shows the old rules would have said Amber and let them buy.
   - The cost: an honest seller with a long history is blocked by one live strike too. SPEC section 8 says so.
2. **One token per guard**, set in the constructor. Any other token gets `Refused(WrongToken)`. `preview` now takes the token as well, so it still gives the same answer as `buy`. The owner can still withdraw any token.
3. The overflow rule and `report(id)` were approved as built.

```
cargo test --workspace --locked
  alarm    32 passed; 0 failed
  escrow   40 passed; 0 failed
  guard    23 passed; 0 failed
  story     4 passed; 0 failed
  total    99 passed; 0 failed; 0 ignored
cargo fmt --check: ok    clippy -D warnings: ok    npm run typecheck: ok
headsup_alarm.wasm 8610 bytes, headsup_escrow.wasm 15623, headsup_guard.wasm 12778
```

## Prompt 5 - testnet: done

### 1. What works now
`scripts/deploy.sh` builds and deploys the alarm and the escrow, then checks that the code on testnet has the same hash as this build. IDs, wasm hashes and transaction hashes are in `deployments/testnet.json`. A second run found the deployment live and matching, and reused it.

- Alarm: [`CC3Q2MK7VRUXBIHOZYG5V3D7IGBHCGIZW4GLFKMDM65RPFI5FUTQPOLN`](https://stellar.expert/explorer/testnet/contract/CC3Q2MK7VRUXBIHOZYG5V3D7IGBHCGIZW4GLFKMDM65RPFI5FUTQPOLN)
- Escrow: [`CBJUW4QC3JSQAL5FC3EEPZPFDL6IFJGU6567NKUZ5RGHQTIN4L7CJXBZ`](https://stellar.expert/explorer/testnet/contract/CBJUW4QC3JSQAL5FC3EEPZPFDL6IFJGU6567NKUZ5RGHQTIN4L7CJXBZ)

Two orders of 0.1 testnet XLM, run by hand with throwaway identities. The buyer and both sellers were ours, and the "price" in each record was a made-up test value. Transfers and fees are from Horizon.

| Order | Step | Money moved | Fee (XLM) | Transaction |
|---|---|---|---|---|
| 1, paid | open | buyer to escrow, 0.1 | 8.7088425 | [66af015e](https://stellar.expert/explorer/testnet/tx/66af015e2c04af4f101e71de99e9e3f8a06842c21cada48aecc0e1db0456da74) |
| | accept | none | 0.0007251 | [cf511f4c](https://stellar.expert/explorer/testnet/tx/cf511f4c8531eb8740dc0e7316aa4b9d1ab0546161b773aa95889d687b18a314) |
| | deliver, valid | escrow to seller, 0.1 | 5.0477624 | [e63de078](https://stellar.expert/explorer/testnet/tx/e63de078aea8d3e8550165ea041ca5018c6235f79024430364c06d916d78140f) |
| 2, failed | open | buyer to escrow, 0.1 | 0.0707105 | [94754dd3](https://stellar.expert/explorer/testnet/tx/94754dd3287ae44cc6c2369b3382d499cd493287480245c92fdafa0039d8f490) |
| | accept | none | 0.0007251 | [5a84ab0f](https://stellar.expert/explorer/testnet/tx/5a84ab0fad7a71c912af2a8fa1b3ba1a0220186b92d263f4254889c73e9c9ad7) |
| | deliver, junk | none, returned false | 0.0004537 | [b9f3df76](https://stellar.expert/explorer/testnet/tx/b9f3df765f5ef66a8e619726475da04c45bbc7bc710c9669a79f964919bc7414) |
| | expire, sent by a third account | escrow to buyer, 0.1 | 0.0402423 | [e8c7c542](https://stellar.expert/explorer/testnet/tx/e8c7c542643f2c97ec5b179856bca38bb1c4002c6caca7163344a9981c75bd98) |

Read back from the contracts afterwards:
```
order 1: state Delivered, bad_attempts 0, unreported false
order 2: state Failed,    bad_attempts 1, unreported false
honest seller: delivered 1, live_strikes 0, level New
faulty seller: delivered 0, live_strikes 1, level Red   (strict policy)
escrow balance: 0
```

### 2. What failed or is unfinished
- **The guard has not run on testnet.** Prompt 5 covers the alarm and the escrow only, so these orders were opened on the escrow directly. The refusal by other agents is proven in tests, not yet on-chain.
- `scripts/deploy.sh --fresh` has not been run by itself. The first deployment used the same steps.

### 3. Found on testnet
**The first callers paid very high fees.** The first `open` cost 8.7 XLM and the first `deliver` 5.0 XLM. The same `open` cost 0.07 XLM a minute later. The likely cause, not yet confirmed, is storage rent: our contracts keep themselves alive for about 60 days, and the caller who triggers that pays for the contract code too. By our settings it would come back about every 15 days, for whoever calls next. An honest seller earning 0.1 XLM should not pay 5 XLM. No test showed this, because tests charge no fees.

### 4. What I need from you
Decide how to handle those fees before Prompt 6. I recommend a much shorter keep-alive for the contract itself, with the deployer or keeper paying to extend it.

## Fees - fixed (Part 1 of the 25 Dec evening work)

### 1. The cause, confirmed
Every transaction records exactly what it was charged for, so nothing here is a guess. The CLI also simulated each call before sending it. Fees in stroops (10,000,000 are 1 XLM), old contracts:

| Call | Rent | Resources | Inclusion | Total |
|---|---|---|---|---|
| open, first | 87,075,938 | 12,387 | 100 | 87,088,425 |
| accept | 3,334 | 3,817 | 100 | 7,251 |
| deliver, first | 50,465,809 | 11,715 | 100 | 50,477,624 |
| open, second | 694,606 | 12,399 | 100 | 707,105 |
| deliver, junk | 0 | 4,437 | 100 | 4,537 |
| expire | 391,272 | 11,051 | 100 | 402,423 |

**It was storage rent, almost all of it.** The transactions also show which entries were extended:
- **8.7 and 5.0 XLM:** the first buyer paid to keep the escrow and its code for 60 days. The honest seller did the same for the alarm.
- **0.07 to open:** one order, kept for 60 days. It is needed for about 2.
- **0.04 to expire:** one strike record, kept for 60 days. The strike lives for 7.

### 2. What changed
- An order is kept until its cure window closes, and a strike for its 7 days, each plus a spare day. I assumed ledgers could run at 3 seconds instead of 5, so a faster network cannot cut either short.
- The contracts no longer extend themselves. `scripts/deploy.sh` pays for that.
- Two smaller charges turned up on the way: the first buyer was paying for the escrow's shared XLM balance and for its order counter. The deployer now pays for both.

### 3. Old and new fees
New contracts, live until ledger 7,478,410, which is about 23 February 2027:
- Alarm: [`CCVF7H4GFBOSCQSVLGUL2VBJI4T7JHHHQC6XPQCK4GHE2IY5OUMKIE2G`](https://stellar.expert/explorer/testnet/contract/CCVF7H4GFBOSCQSVLGUL2VBJI4T7JHHHQC6XPQCK4GHE2IY5OUMKIE2G)
- Escrow: [`CDHJE7FFTQTDI7UBPI5V7EVDP74WO4CJH6AXIXT55XM3357TXHDILH72`](https://stellar.expert/explorer/testnet/contract/CDHJE7FFTQTDI7UBPI5V7EVDP74WO4CJH6AXIXT55XM3357TXHDILH72)

The same two orders of 0.1 XLM, with the same accounts, rules and made-up prices:

| Order | Step | Old fee (XLM) | New fee (XLM) | New transaction |
|---|---|---|---|---|
| 1, paid | open | 8.7088425 | 0.0094653 | [10a33f20](https://stellar.expert/explorer/testnet/tx/10a33f20fbd0979f6ef0a31ed615ba31dcbc1e0ec6210cd0fc315e6d61ec35fd) |
| | accept | 0.0007251 | 0.0004302 | [46f0d267](https://stellar.expert/explorer/testnet/tx/46f0d26710ea243485faac4c233e501001268fe04cafba99e547367ae4723a64) |
| | deliver, valid | 5.0477624 | 0.0041851 | [395960f3](https://stellar.expert/explorer/testnet/tx/395960f3de382c41c834f74048260d7aaca6f607f21eb4e8f71e618aa03fc5bb) |
| | **total** | **13.7573300** | **0.0140806** | |
| 2, failed | open | 0.0707105 | 0.0094653 | [36dfe9a1](https://stellar.expert/explorer/testnet/tx/36dfe9a1e770a0de050c4c8f33b3a17737466d5f0b11c2a9d0973bece62013aa) |
| | accept | 0.0007251 | 0.0004302 | [d3bfb527](https://stellar.expert/explorer/testnet/tx/d3bfb527025acec346db8b2b439f233f1e00342265b7686cf5a12304846f4c47) |
| | deliver, junk | 0.0004537 | 0.0004534 | [076619de](https://stellar.expert/explorer/testnet/tx/076619dee29d184f504967a50bd9fe2e4c21db642bf169e323f2abf33ca647a0) |
| | expire, by a third account | 0.0402423 | 0.0099085 | [68228c0e](https://stellar.expert/explorer/testnet/tx/68228c0eacb158ef667a6e0ea56d965c70f5906ebc64f76304e3519d3edf6043) |
| | **total** | **0.1121316** | **0.0202574** | |

Read back from the contracts afterwards:
```
order 1: Delivered, bad_attempts 0, unreported false
order 2: Failed,    bad_attempts 1, unreported false
honest seller: delivered 1, live_strikes 0, level New
faulty seller: delivered 0, live_strikes 1, level Red
escrow balance: 0
```

**Smallest purchase that makes sense:** about 0.41 XLM keeps even a failed order's fees under 5%, and about 2 XLM keeps them under 1%. The 0.1 XLM demo purchase is too small in real life: a paid order costs 14% of it.

**The deployer's side:** keeping all three contracts' code stored for 60 days cost about 20.8 XLM of test money. Someone has to repeat that, by running `scripts/deploy.sh` again.

### 4. Is held money still safe?
```
cargo test --workspace --locked
  alarm    36 passed; 0 failed
  escrow   46 passed; 0 failed
  guard    24 passed; 0 failed
  story     4 passed; 0 failed
  total   110 passed; 0 failed; 0 ignored
cargo fmt --check: ok    clippy -D warnings: ok    npm run typecheck: ok
```
- The longest possible order is still stored at the last second of every deadline, and a day after the cure window. It can be accepted, refunded and cured there. A 7-day strike still reads Red in its last second. Both are tested at 3 seconds a ledger.
- **If storage runs out, it is archived, not deleted.** The network restores it for whoever uses it next, at their cost. Tests show an archived order still refunds, claims and reports, and an archived strike comes back Red. This is tested in the local test environment and matches Stellar's documentation. I could not see it on testnet, because nothing of ours is old enough yet.
- I removed the new storage code to see if the tests would notice. At first, three storage tests passed anyway, because the test environment restores archived entries when you look at them. I rewrote them, and now 8 tests fail without that code.

**Tests I had to change, please check:** three older tests demanded that a buyer's or seller's call keep the contract itself alive, which is what you asked me to stop. Two (alarm and escrow) keep their check on orders and strikes. The guard's was replaced by one that checks the opposite. New tests check that no call extends a contract.

### 5. Still true
- **Mainnet would cost more.** Its minimum storage life is about 120 days, against 7 on testnet, so this fix would help far less there. My estimate is about 0.2 XLM an order, not measured. It is in SPEC's honest limits.
- Testnet now has some unused copies of our contracts from my earlier attempts tonight. They hold no money.
