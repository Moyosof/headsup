# The final report is written by code

Everything here is **simulated**: the market, sellers and money. Added on 28 Dec 2026.

**Rule:** the report never blames a seller that had no failed order. In 3 of 50 saved runs the model did, and clearer
receipts made this rarer in a replay but did not rule it out (see [REPLAY.md](REPLAY.md)). So the model no longer writes the
report. It still shops, decides and picks what to buy.

## How it works

1. **Receipts.** Every `pay`, `get_delivery` and `check_delivery` result for an order names its seller.
2. **Order log** (`src/order-log.ts`). When a payment returns, code writes down the order, the seller's ID and name, the amount
   and what was promised. Each check adds its result. The log is fed only by what the agent's own tools return. It never sees
   the market's hidden record of who cheats.
3. **Last look.** Before the report, code looks once more at every order that has no good record yet.
4. **Report** (`src/order-report.ts`). Code sorts each order into delivered, failed or not clear. A seller that was only asked
   for a price can only appear as "asked for a price, not used".

The model's own words stay in the Sentry trace as `agent.own_words`, next to `report`. They are not shown.

## When nobody is blamed

An order is "not clear" if it was never checked, if the money went to an address that is not in the quote, if the receipt and
the quote name different sellers, or if the money came back for a good record. A payment that was refused or broke off has no
order, so nobody is blamed for it.

Seller names are untrusted. They are shown after the ID, in quotes, on one line, cut to 40 characters, without control, hidden
or formatting characters.

## Checked against the saved runs

`npx tsx src/report-proof.ts` rebuilds the log of each saved run from its tool results and compares the report with the market's
hidden record. A test does the same.

| Saved runs | Runs | Orders | Blamed wrongly | Not rebuilt | Failed orders named | Failed orders missed |
|---|---|---|---|---|---|---|
| Finished | 50 | 100 | **0** | 0 | 50 of 56 | 6 |
| Stopped by an error | 3 | 3 | **0** | 1 | 2 of 3 | 0 |

- **The 6 missed** are all from the lookalike shop, which sends a well-formed but wrong price. The check cannot see that, so the
  report lists the order as delivered. It says that it cannot tell whether a price is true.
- **The 1 not rebuilt** (`13807e34`) stopped before anyone looked at the delivery, so the report blames nobody.
- In the same 50 finished runs, the model's own reports were 3 false and 12 unclear, by the scorer of REPLAY.md.

These saved runs were used while building this, so they show that it works on them, not how it does on new ones.

## Five new real trips

Run on 27 Dec 2026, 23:43 to 23:48 UTC, with `gemini-3.5-flash-lite`. All 33 receipts named the right seller. All 5 reports match the
market's hidden record. Sentry accepted every span. We checked what was sent and that it was accepted, not the Sentry website.

| Sellers | Payments | Called failed | Trace ID |
|---|---|---|---|
| 2 | up front | ClearRate | `0c36f71230eb4536aa01e210cfdeb2dc` |
| 6 | held | QuickTick, PulseData | `8a8d26374a6a4f32bf165a18752d0eea` |
| 6 | held | QuickTick, PulseData | `f58316b6c9b04c4b98987ec01814ba6a` |
| 2 | held | nobody | `805b04c7d3f447899daa30d09ff02043` |
| 6 | up front | QuickTick, PulseData | `eb9d404903af455eade38a18f3054533` |

The model's own words were right in all five too, so these trips show that the new path works, not that it corrected anything. The
trips are not saved in `results/`.

## Limits

- The report is only as good as the check: format, range and age.
- It trusts the market to say whose order it is and what arrived. If the market itself lies, so does the report.
- If an agent pays the wrong address because a seller told it to, the report does not call that seller failed.
- The page at `npm run demo` still shows the model's words from the old saved runs, under "What the agent said".
