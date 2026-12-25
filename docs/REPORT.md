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
- **If storage runs out, it is archived, not deleted.** The network restores it for whoever uses it next, at their cost. Tests show an archived order still refunds, claims and reports, and an archived strike comes back Red. This is tested in the local test environment. Our own testnet entries are too new to try it on, so I simulated a read of a stranger's long-unused testnet balance. The network had it down as archived, marked it to be restored, and still returned its 11.11 XLM.
- I removed the new storage code to see if the tests would notice. At first, three storage tests passed anyway, because the test environment restores archived entries when you look at them. I rewrote them, and now 8 tests fail without that code.

**Tests I had to change, please check:** three older tests demanded that a buyer's or seller's call keep the contract itself alive, which is what you asked me to stop. Two (alarm and escrow) keep their check on orders and strikes. The guard's was replaced by one that checks the opposite. New tests check that no call extends a contract.

### 5. Still true
- **Mainnet would cost more.** Its minimum storage life is about 120 days, against 7 on testnet, so this fix would help far less there. My estimate is about 0.2 XLM an order, not measured. It is in SPEC's honest limits.
- Testnet now has some unused copies of our contracts from my earlier attempts tonight. They hold no money.

## Prompt 6 - SDK, sellers, keeper and demo: done

### 1. What works now
`npm run demo` plays the whole story on testnet with five new guards. It needs no API key and no Rust. `npm run verify` then rechecks the saved run without any keys.

This is the run saved in `deployments/last-run.json`. The sellers are ours and the prices they sell are made up. The guards: [Agent 1](https://stellar.expert/explorer/testnet/contract/CBZY2ODVOKMBSJNBOB7ZHUWX4GZSU46RWQW6RUG35HGTKDR2Y2CQB3WF), [Agent 2](https://stellar.expert/explorer/testnet/contract/CDUUHKDR5IAYXVDRRVDZNXDRIYYY35IVJ5OE573NYGEJ6SIVQ7CCQQQ5), [Agent 3](https://stellar.expert/explorer/testnet/contract/CCZABQFFEZ4YZRM6EJ5ROQQ4KUXGBIBPRXWED5JJBGEAUCU7UA2SFASG), [Agent 4](https://stellar.expert/explorer/testnet/contract/CB35MKQASSHA3J4IXWTIQNPTM7GTA7Z5CFXIGBDHYGUXWXVCOBZ6VZBC), [Agent 5](https://stellar.expert/explorer/testnet/contract/CADCQTLIUPONSGE3M7A4GWGVJ7M2KTLVHP3AYIRVCGQS7J66VKAEZCRU).

| Act | What happened | Fee (XLM) | Transaction |
|---|---|---|---|
| Act 1 | Agent 1 buys for 0.1 XLM, held as order 4 | 0.0096535 | [0bd9eea4](https://stellar.expert/explorer/testnet/tx/0bd9eea43306283fbc40cd9a004f55b59bcd9ef802e27aa852e7b54f4d6655ff) |
| Act 1 | Faulty seller accepts order 4 | 0.0004335 | [af138e51](https://stellar.expert/explorer/testnet/tx/af138e514eca10c5de3cd556c34acd6df3e619bd9269bfcda60fe654b2c31416) |
| Act 1 | Faulty seller delivers order 4: junk, rejected by the contract | 0.0004568 | [1853dc25](https://stellar.expert/explorer/testnet/tx/1853dc25df52d454cf3e24b445426452b4d9af8c51d38907c0c8ada47ceaa450) |
| Act 1 | Keeper calls expire on order 4 | 0.0097756 | [14830392](https://stellar.expert/explorer/testnet/tx/148303926ed24e37be3cdfc6e4a9dd5cd8f7cdb3b045ae3333056bf4b4464bcc) |
| Act 1 | Agent 2 refused on-chain: `SellerRed` | 0.0005071 | [d6afb8b7](https://stellar.expert/explorer/testnet/tx/d6afb8b79245385ccec2d28e51c44236959dadf26ef0721ddfa81c8ee9fed384) |
| Act 1 | Agent 3 refused on-chain: `SellerRed` | 0.0005071 | [0fbf04ce](https://stellar.expert/explorer/testnet/tx/0fbf04ce01687ae870c440aa3e9515fdeb7d6bab6f808f1ce0537c6009dae749) |
| Act 1 | Agent 4 refused on-chain: `SellerRed` | 0.0005071 | [66bd325b](https://stellar.expert/explorer/testnet/tx/66bd325b83e6e91b756d5045879d1fcaa0c4ae1d545dbd796f6e68d17a2e60dd) |
| Act 1 | Agent 5 refused on-chain: `SellerRed` | 0.0005071 | [917ef4c2](https://stellar.expert/explorer/testnet/tx/917ef4c2f1b52672f8fe39f8f43f37effc700e81b4f7ed93aa2d9f6895171137) |
| Act 2 | Agent 2 buys for 0.1 XLM, held as order 5 | 0.0096535 | [796d4202](https://stellar.expert/explorer/testnet/tx/796d4202d56b2746850417521708acb429e099388deac5f91e8e9e6b67112598) |
| Act 2 | Honest seller accepts order 5 | 0.0004335 | [bb83eaa0](https://stellar.expert/explorer/testnet/tx/bb83eaa0e1f8adfed864a090b9a2348f629d9e33f1be95c7bd557ee002405bb1) |
| Act 2 | Keeper calls expire on order 5 | 0.0097753 | [a5b9a569](https://stellar.expert/explorer/testnet/tx/a5b9a569f600d275e78a59c3df0f701804645dee853c8631e3019d862d7bc5ab) |
| Act 2 | Agent 3 refused on-chain: `SellerRed` | 0.0005071 | [13eb4e87](https://stellar.expert/explorer/testnet/tx/13eb4e876659de75d1a90f134a24627557d05fcd2a57b97ea7b78d93d4f6391f) |
| Act 2 | Honest seller cures order 5 for free: strike removed | 0.0007386 | [de582d13](https://stellar.expert/explorer/testnet/tx/de582d13199b295007bef00329a98e9322520e50c89e01ac675ad0724a656750) |
| Act 2 | Agent 3 buys for 0.1 XLM, held as order 6 | 0.0096542 | [908b4107](https://stellar.expert/explorer/testnet/tx/908b4107ce9c47628247cdd4abe07f833d15c8285d744405c89518d886a2cd4a) |
| Act 2 | Honest seller accepts order 6 | 0.0004335 | [12d323a2](https://stellar.expert/explorer/testnet/tx/12d323a2b8711945ead06c246a5ceb5ad9d3ef839a921cf3ed7b95edc02adf42) |
| Act 2 | Honest seller delivers order 6: valid, seller paid | 0.0012233 | [1e5e6394](https://stellar.expert/explorer/testnet/tx/1e5e63944d532a11c663fac7267ef809691b22001e08ae004d3b4e3ed60edf86) |

In Act 2 the honest seller's outage is simulated: it accepts the order and then does nothing.

```
  Guard           Before          After           Change
  Agent 1         5.0000000       5.0000000       0.0000000
  Agent 2         5.0000000       5.0000000       0.0000000
  Agent 3         5.0000000       4.9000000       -0.1000000
  Agent 4         5.0000000       5.0000000       0.0000000
  Agent 5         5.0000000       5.0000000       0.0000000

  Seller          Earned
  Faulty seller   0.0000000
  Honest seller   0.1000000

  28 transactions, 0.5234082 XLM in fees, 205 seconds

npm run verify: 40 checks passed, 0 failed, 0 could not be rechecked.
```
Of those fees, 0.37 XLM was the keeper paying to keep the five guards stored until late February. A refusal costs the agent 0.0005.

**Clean clone in a new folder, twice in a row.** Allow about 4 minutes for a run:
```
npm ci         28 s
npm run demo   245 s, all checks passed, agents 2 to 5 refused
npm run verify 40 checks passed, 0 failed, 0 could not be rechecked.
npm run demo   236 s, all checks passed, agents 2 to 5 refused
npm run verify 40 checks passed, 0 failed, 0 could not be rechecked.
```

### 2. What each part does
- **SDK:** buy, preview, wait for delivery, read a seller's level, and the seller's side. A seller's `accept` first compares the order on-chain with its own quote, including the token. That closes the hostile-token problem from Prompt 4, for sellers who use the SDK.
- **Sellers:** two small local web services. They date records 5 seconds before the latest ledger. An honest seller tries again if its connection drops.
- **Keeper** (`npm run keeper`): calls `expire`, `report` and `claim`, saves delivered records, and pays to keep the contracts stored. During testing it cleaned up an order that a run I had stopped left behind.
- **Records** are saved to `records/` as soon as the order finishes, by the buyer and again by the keeper. Git ignores that folder.

```
npm test:  sdk 16 passed   seller 9 passed   keeper 7 passed   market-agent 58 passed   0 failed
npm run typecheck: ok
```

### 3. What failed on the way, all fixed
- The first junk delivery never reached the network. Contracts need record fields in sorted order, and the Stellar SDK does not sort them. Ours now does.
- A quote with a badly formed price passed our check. A test caught it.
- Contract errors arrived with no text. Our SDK now names them.
- Node gives up on a connection after a quarter of a second, too short for this line. The SDK waits longer and retries. It never signs a second purchase: it resends the same one, which the network accepts only once.

I also edited the saved run by hand in five places, and `npm run verify` caught all five. With testnet unreachable, the demo stops with a clear message.

### 4. What is not proven or could surprise you
- **`report` has not rescued a real missed strike on testnet.** That needs a seller that is itself an attacking contract. The rescue is proven in the contract tests, the keeper's part is tested against a stand-in, and on testnet I only checked that the call reaches the escrow, which answered `NothingToReport`.
- **After 7 days a strike expires, as designed.** From 1 January the saved faulty seller will read New, not Red. `npm run verify` expects this and says so.
- RPC servers forget transactions after some days. After that, `verify` can still confirm each transaction succeeded, but not a refusal's exact reason, and it lists what it could not recheck.
- Each run makes new throwaway keys, stored in `~/.config/headsup`, outside the repo.
- Testnet itself is wiped from time to time. If that happens, run `scripts/deploy.sh` and then the demo.

### 5. What I need from you
1. Please look at the three older storage tests I changed (Fees, section 4).
2. The demo buys for 0.1 XLM, where fees are more than a tenth of the price. A judge may notice. I suggest raising it to 1 XLM before recording the video. The guards' limit for new sellers is 0.5 XLM in the demo, so that would have to go up too.
3. Nothing is pushed to GitHub, so CI has still never run.
