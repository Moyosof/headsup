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
