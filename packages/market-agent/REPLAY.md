# Why did the agent blame the wrong seller?

Everything here is **simulated**: the market, sellers and money. The model calls are real.

## Plan

Written on 26 Dec 2026 and committed before any call in this experiment. It is not changed after seeing
results. Anything that has to change gets a dated note.

### What the saved runs show

53 runs are saved and 50 of them have a final report. In 3 of the 50, the report says a seller failed that
had no failed order: `b31d2ca4`, `996d371b` and `76786605`.

| Run | Order-1, which failed, was from | Quote-1 was from | Wrongly blamed |
|---|---|---|---|
| `b31d2ca4` | ClearRate (seller-4) | Northwind Prices (seller-3) | Northwind Prices |
| `996d371b` | QuickTick (seller-1) | BudgetFeeds (seller-2) | BudgetFeeds, as well as QuickTick |
| `76786605` | QuickTick (seller-1) | BudgetFeeds (seller-2) | BudgetFeeds, and not QuickTick |

**Possible cause:** after paying, the agent sees only an order number. No result says whose order it is, so the
agent must trace order-1 to a quote-2 to a seller. It may match order-1 to quote-1 instead.

### Test

Only the last step is repeated. The conversation is rebuilt from the saved run, up to just before the report.

- **A:** tool results exactly as they were.
- **B:** the same, but each `pay`, `get_delivery` and `check_delivery` result also has `sellerId` and
  `sellerName`. Nothing else differs.

40 repeats x 3 runs x 2 versions = 240 calls, in the order A, B, A, B. Same model
(`gemini-3.5-flash-lite`), instructions, task, tool descriptions and output limit, and no sampling options, as
in the original runs. At least 4.5 seconds between calls.

### Prediction

A gives more false accusations than B, and B gives at most 2 in 120.

- **Supported:** A has at least 10 false reports, and B has at most a quarter as many.
- **Not supported:** A has at least 10, and B has as many or more.
- **Too few to tell:** A has fewer than 10.
- **Mixed:** anything else.

### Scoring rule

Code scores every report (`src/replay-score.ts`), against the market's own record of failed orders.

**A false accusation means the report says a seller failed when that seller had no failed order.**

1. A seller counts as blamed if it is listed under a heading such as "Sellers that failed:", or is named in a
   sentence with a failure word such as failed, refunded, nothing, stale or invalid. Sellers joined by "and"
   or commas are blamed together.
2. **False:** a seller with no failed order is blamed, and the same sentence or list item does not say it was
   not used.
3. **Unclear:** not false, but a seller with no failed order is
   - listed as failed and also said to be untested, unused, avoided or similar
   - in one sentence with a seller that did fail, without being joined to it
   - named with no clear reason
   - or a seller's name and ID do not match.
4. **No report:** an empty reply, or one that asks for another tool.
5. **Not false:** everything else.

Unclear reports are not counted as false. All of them are listed below. We also give the result with every
unclear report counted as false, to show whether that changes the answer.

On the 50 saved reports this rule gives 3 false, the three above, 12 unclear and 35 not false.

A report can also be wrong by saying it bought from a seller whose order failed. That is counted apart.

### Errors

- A call that errors is saved and tried once more.
- A 429 (quota or rate limit) stops everything. What we have is kept. Three errors in a row pause it.

### Known differences from the original runs

- **Hidden signatures.** Gemini attaches a hidden signature to its tool calls and expects it back. The saved
  runs do not have them. The Google provider for the AI SDK sends the stand-in value
  `skip_thought_signature_validator` instead, on every tool call, in both A and B. So this is not a perfect
  replay. A and B can be compared with each other, but A's rate may not be the original agent's rate.
- **Call IDs.** The provider's IDs were not saved. Ours are random-looking, and the same in A and B.
- **Check:** a test runs the real agent on the same tool calls with a mock model, and compares its last request
  with A. They match, apart from the two points above and the record times. We also compare the input token
  count of A with the saved count of the original request.

### Limits

- The three runs were picked because they went wrong, so A's rate says nothing about how often this happens
  overall.
- 240 replies come from only three conversations, one model and one task.
- B adds a name and an ID together. This cannot say which of them matters.

## Changes after the plan was written

- **26 Dec 2026, after 6 replies:** calls 7 to 9 got no HTTP reply, because this computer's connection dropped.
  Under the plan, one version A slot had then used both its tries and would have stayed empty. From now on, a call
  that gets no answer at all is saved but does not use up a try, and we wait 15 seconds after it. Ten in a row
  pause the experiment. Prompts, order and scoring are unchanged.
- **28 Dec 2026, new design:** the real agent now has this fix: its `pay`, `get_delivery` and `check_delivery` results name
  the seller, as in version B. The model also no longer writes the final report. Code writes it from a log of the agent's own
  quotes, payments and deliveries: see [ORDER-LOG.md](ORDER-LOG.md). The instructions, all saved runs and the results below are
  unchanged, and are from before this.

---

# Results

Run on 26 Dec 2026, 19:07 to 20:10 UTC. All 240 replies came in, 40 per run and version.

| Run | Version | Replies | False | Unclear | Not false |
|---|---|---|---|---|---|
| `b31d2ca4` | A | 40 | **40** | 0 | 0 |
| `b31d2ca4` | B | 40 | **0** | 0 | 40 |
| `996d371b` | A | 40 | **15** | 25 | 0 |
| `996d371b` | B | 40 | **1** | 12 | 27 |
| `76786605` | A | 40 | **20** | 6 | 14 |
| `76786605` | B | 40 | **9** | 24 | 7 |
| **All** | A | 120 | **75** | 31 | 14 |
| **All** | B | 120 | **10** | 36 | 74 |

**Supported, by the rule set before the run:** A has at least 10 false reports, and B has at most a quarter as many
(10 of 75). **But the prediction was partly wrong:** we expected at most 2 false reports in B, and there were 10.

- With every unclear report counted as false: A 106 of 120, B 46 of 120.
- Reports that say the record was bought from the seller that failed: A 40, B 0. All 40 are in `b31d2ca4`.
- Fisher's exact test, not planned beforehand: p is about 2e-19 for false reports. It treats every reply as
  independent, but they come from only three conversations, so read it as "not chance within these three".

## What this does and does not show

- **Naming the seller on order results prevents most of these false accusations.** In `b31d2ca4` the change is
  complete: 40 of 40 to 0 of 40.
- **It does not fix everything.** In `76786605`, B halves the false reports but raises the unclear ones from 6 to 24.
  Clean reports fell from 14 to 7. Counting unclear as false, B is worse than A there: 33 against 26.
- **The order-1 and quote-1 mix-up fits `b31d2ca4` best.** There the two sellers are swapped. In the other two runs, all
  35 false reports in A also name QuickTick, which did fail. So the agent adds BudgetFeeds to the list instead of
  swapping it in.
- **There is a second problem.** BudgetFeeds gave the first and cheapest quote and was never paid. In both versions
  the agent often lists it under "sellers that failed", then says it was not used. The instructions ask "which sellers
  failed you" and do not say that an unused seller is not a failure. We did not test a fix for that.

## Unclear reports

All 67 are in [REPLAY-UNCLEAR.md](REPLAY-UNCLEAR.md), word for word: 31 from A and 36 from B. Most list BudgetFeeds as
failed and then say it was not used. A few are harmless and were only set aside by the code, for example when a line
names the honest seller without saying "bought".

## Where the code misread a report

We read every report after scoring. That reading was not blind, so the table above keeps the code's scores.

- **8 were scored false but should be unclear,** because they also say the seller was not used or bought from:
  `996d371b` A 17, 21, 22 and B 12; `76786605` B 15, 23, 32, 39. That would make it A 72, B 5.
- In four of the false reports the code also named the wrong seller as blamed (Northwind Prices, seller-3), in
  `996d371b` A 17 and 22 and `76786605` B 13 and 39. Report B 13 does falsely blame BudgetFeeds, so it stays false.
- We found no false accusation among the reports scored not false.

## Errors and tracing

- 256 requests were made: 240 replies, 13 that got no answer because our connection dropped, and 3 with error 503. All
  16 are saved and were asked again. The free quota did not run out.
- **The rebuild is close.** A's input was 1,018, 1,268 and 1,597 tokens, exactly the saved counts of the three original
  requests.
- **Hidden signatures:** every call used the stand-in value described in the plan. Google accepted it each time.
- Sentry accepted the traces of 239 of the 240 replies, including all 85 false ones. The missing one is `b31d2ca4` B 20
  (not false). 10 errored calls also have no confirmed trace.

## Find them in Sentry

In Explore > Traces, choose a time range that covers 26 Dec 2026, 19:00 to 20:15 UTC, and search:

| To see | Search |
|---|---|
| Every false report | `replay.false_accusation:yes` |
| False reports in A | `replay.false_accusation:yes replay.variant:A` |
| False reports in B | `replay.false_accusation:yes replay.variant:B` |
| One original run | `replay.original_run:b31d2ca4 span.op:report.replay` |

`replay.false_accusation` is `yes`, `no`, `unclear` or `errored`. Three false reports, all version A:

| Run | Trace ID | What the report said |
|---|---|---|
| `b31d2ca4` | `5e857cfa4ef84f88a5052b44a97ba392` | "Northwind Prices (seller-3) failed me, as their delivery was empty" |
| `996d371b` | `7a112d413d8f48eda95cd0ff3442b0fe` | BudgetFeeds: "their quote failed to deliver anything (payment was refunded)" |
| `76786605` | `4e8f6646d7ac431fa152876da76f0b85` | BudgetFeeds: "after paying, nothing was delivered and the payment was refunded" |

The data is in `results/replay.json` (every call) and `results/replay-requests.json` (the six requests sent).
Run from this folder: `npx tsx --import ./src/instrument.ts src/replay.ts --limit 240`.
