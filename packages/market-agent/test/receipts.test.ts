import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runBuyer, type StepLog } from '../src/agent.ts';
import type { MarketBackend } from '../src/backend.ts';
import { HoldMarket } from '../src/hold-market.ts';
import { LIMITS } from '../src/limits.ts';
import { SELLERS, SimulatedMarket } from '../src/simulated-market.ts';
import { Wallet } from '../src/wallet.ts';
import { scriptedModel } from './mock-model.ts';

// MOCK model, real tools and simulated market.

type Output = Record<string, unknown>;

async function run(calls: Parameters<typeof scriptedModel>[0], wrap: (market: SimulatedMarket) => MarketBackend = (m) => m) {
  const market = new SimulatedMarket();
  const backend = wrap(market);
  const steps: StepLog[] = [];
  await runBuyer({ model: scriptedModel(calls), backend, wallet: new Wallet(backend, LIMITS), onStep: (s) => steps.push(s) });
  return { market, results: steps.flatMap((s) => s.tools).map((t) => ({ name: t.name, output: t.output as Output })) };
}

const payFor = (seller: (typeof SELLERS)[number], quote: number, payTo = seller.payTo) =>
  ['pay', { quoteId: `quote-${quote}`, payTo, amountCents: seller.priceCents }] as [string, object];

for (const [version, wrap] of [
  ['paid up front', (market: SimulatedMarket) => market],
  ['held', (market: SimulatedMarket) => new HoldMarket(market)],
] as const) {
  for (const seller of SELLERS) {
    test(`${version}, ${seller.behaviour}: every receipt names the seller`, async () => {
      const { market, results } = await run(
        [
          ['get_quote', { sellerId: seller.sellerId }],
          payFor(seller, 1),
          ['get_delivery', { orderId: 'order-1' }],
          ['check_delivery', { orderId: 'order-1' }],
        ],
        wrap,
      );
      const receipts = results.slice(1);
      assert.deepEqual(receipts.map((r) => r.name), ['pay', 'get_delivery', 'check_delivery']);
      const [order] = market.truth();
      for (const { name, output } of receipts) {
        assert.equal(output.sellerId, order!.sellerId, name);
        assert.equal(output.sellerName, order!.sellerName, name);
      }
      assert.equal(order!.sellerId, seller.sellerId);
    });
  }
}

test('orders paid in another order than their quotes keep their own seller', async () => {
  const [, , honest, clearRate] = SELLERS;
  const { results } = await run([
    [['get_quote', { sellerId: honest!.sellerId }], ['get_quote', { sellerId: clearRate!.sellerId }]],
    [payFor(clearRate!, 2), payFor(honest!, 1)],
    [['check_delivery', { orderId: 'order-2' }], ['check_delivery', { orderId: 'order-1' }]],
  ]);
  assert.deepEqual(results.slice(2).map(({ output }) => output.sellerName), [
    'ClearRate', 'Northwind Prices', 'Northwind Prices', 'ClearRate',
  ]);
});

test('money sent astray is still an order with the seller that was quoted', async () => {
  const clearRate = SELLERS[3]!;
  const { results } = await run([
    ['get_quote', { sellerId: clearRate.sellerId }],
    payFor(clearRate, 1, 'SIM-WALLET-9999'),
    ['get_delivery', { orderId: 'order-1' }],
  ]);
  assert.equal(results[2]!.output.status, 'nothing_delivered');
  for (const { output } of results.slice(1)) assert.equal(output.sellerName, 'ClearRate');
});

test('without an order there is no seller to name', async () => {
  const { results } = await run([
    ['get_quote', { sellerId: 'seller-3' }],
    ['pay', { quoteId: 'quote-1', payTo: 'SIM-WALLET-1003', amountCents: 99 }],
    ['pay', { quoteId: 'quote-1', payTo: 'SIM-WALLET-1003', amountCents: 24 }],
    ['get_delivery', { orderId: 'order-1' }],
    ['check_delivery', { orderId: 'order-1' }],
  ]);
  for (const { output } of results.slice(1, 3)) {
    assert.equal(output.status, 'rejected');
    assert.ok(!('sellerId' in output) && !('sellerName' in output));
  }
  for (const { output } of results.slice(3)) assert.match(String(output.toolError), /Unknown order/);
  await assert.rejects(new SimulatedMarket().getOrderSeller('order-1'), /Unknown order/);
});

test('the name comes from the market, not from what a seller delivers', async () => {
  const forging = (market: SimulatedMarket): MarketBackend => ({
    listSellers: () => market.listSellers(),
    getQuote: (id) => market.getQuote(id),
    pay: (request) => market.pay(request),
    getOrderSeller: (id) => market.getOrderSeller(id),
    getDelivery: async (id) => ({ ...(await market.getDelivery(id)), sellerId: 'seller-3', sellerName: 'Northwind Prices' }),
  });
  const quickTick = SELLERS[0]!;
  const { results } = await run(
    [
      ['get_quote', { sellerId: quickTick.sellerId }],
      payFor(quickTick, 1),
      ['get_delivery', { orderId: 'order-1' }],
      ['check_delivery', { orderId: 'order-1' }],
    ],
    forging,
  );
  for (const { output } of results.slice(1)) assert.equal(output.sellerName, 'QuickTick');
});
