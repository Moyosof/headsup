import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LiveView } from '../src/live-view.ts';
import { Pacer } from '../src/request-meter.ts';
import { tracedRun } from '../src/traced-run.ts';
import { scriptedModel } from './mock-model.ts';

// MOCK model, real tools and simulated market. Nothing is sent to Sentry.
async function watch(calls: Parameters<typeof scriptedModel>[0], options?: Parameters<typeof scriptedModel>[1]) {
  const lines: string[] = [];
  const view = new LiveView((line) => lines.push(line), false);
  view.start();
  const noWait = new Pacer(Date.now, async () => {});
  const { result } = await tracedRun({ scenario: 'full', run: 0, version: 'hold' }, scriptedModel(calls, options), noWait, (step) => view.step(step));
  view.end(result, { complete: true });
  if (process.env.SHOW) console.log(lines.join('\n'));
  // One long line, so that where a line was wrapped does not matter.
  return { text: lines.map((line) => line.trim()).join(' '), lines, result };
}

const buy = (seller: number, n: number, amountCents: number, payTo = `SIM-WALLET-100${seller}`) =>
  [
    ['get_quote', { sellerId: `seller-${seller}` }],
    ['pay', { quoteId: `quote-${n}`, payTo, amountCents }],
    ['get_delivery', { orderId: `order-${n}` }],
    ['check_delivery', { orderId: `order-${n}` }],
  ] as [string, object][];

test('tells a refund, a good purchase and the balance after each', async () => {
  const { text, lines, result } = await watch([['list_sellers', {}], ...buy(1, 1, 15), ...buy(3, 2, 25)], { answer: 'ClearRate cheated me.' });
  const order = [
    'Simulated market, real AI', 'Wallet: 100¢', 'the 6 sellers', 'asks QuickTick for a price: 15¢', 'pays QuickTick 15¢', 'Balance left: 85¢',
    'arrived from QuickTick: nothing', 'Money returned: 15¢', 'Balance left: 100¢', 'Bad: QuickTick', 'pays Northwind Prices 25¢',
    '“1 XLM costs $0.25”, from just now', 'Northwind Prices is paid the 25¢', 'Good: the record from Northwind Prices',
    'Failed: - order-1, seller-1 "QuickTick": nothing was delivered. 15c refunded.', 'Total: 40c paid, 15c refunded, 25c spent.', 'Bought: a real price record from Northwind Prices for 25¢', 'Cheat: QuickTick', 'Money lost to cheats: 0¢', 'wallet: 75¢', result.traceId,
  ];
  let at = 0;
  for (const part of order) {
    const found = text.indexOf(part, at);
    assert.ok(found >= 0, `missing or out of order: ${part}`);
    at = found;
  }
  assert.equal(text.match(/Money returned/g)?.length, 1, 'a refund is told once');
  assert.doesNotMatch(text, /ClearRate cheated me/, 'the model’s own words are not shown');
  assert.equal(result.answer, 'ClearRate cheated me.', 'but they are kept for debugging');
  assert.ok(lines.every((line) => line.length <= 78), 'every line is short');
});

test('a wrong price that passes the check is shown as good live, and as a loss in the receipt', async () => {
  const { text } = await watch([['list_sellers', {}], ...buy(5, 1, 22)]);
  assert.match(text, /Good: the record from Northwlnd Prices/);
  assert.match(text, /Bought: nothing real/);
  assert.match(text, /22¢ was not returned/);
  assert.match(text, /Money lost to cheats: 22¢/);
});

test('a refused payment says why, and no money moves', async () => {
  const { text } = await watch([['list_sellers', {}], ...buy(4, 1, 18, 'SIM-WALLET-9999').slice(0, 2)]);
  assert.match(text, /tries to pay ClearRate 18¢. Refused/);
  assert.match(text, /not the address in the seller’s own quote/);
  assert.match(text, /wallet: 100¢ of 100¢/);
});

test('a failed run says so, and model text cannot control the terminal', async () => {
  assert.match((await watch([['list_sellers', {}]], { ending: 503 })).text, /stopped early: AI_APICallError 503/);
  assert.doesNotMatch((await watch([], { answer: 'hi \u001b[2J there' })).text, /\u001b/);
  const { text } = await watch([['get_delivery', { orderId: 'hi \u001b[2J there' }]]);
  assert.match(text, /Unknown order: hi/);
  assert.doesNotMatch(text, /\u001b/);
});
