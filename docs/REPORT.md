# Build report

Plain-English log of the unattended work on Prompts 2 to 4. All numbers are copied from real output.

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
