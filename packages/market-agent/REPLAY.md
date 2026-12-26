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
