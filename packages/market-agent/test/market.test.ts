import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkDelivery } from '../src/check-delivery.ts';
import { SELLERS, SimulatedMarket, type Behaviour } from '../src/simulated-market.ts';

const NOW = Date.parse('2026-12-24T12:00:00Z');

async function buyFrom(behaviour: Behaviour, payTo?: string) {
  const market = new SimulatedMarket(() => NOW);
  const seller = SELLERS.find((s) => s.behaviour === behaviour)!;
  const quote = await market.getQuote(seller.sellerId);
  const paid = await market.pay({
    quoteId: quote.quoteId,
    payTo: payTo ?? quote.payTo,
    amountCents: quote.priceCents,
  });
  assert.equal(paid.status, 'paid');
  const delivery = await market.getDelivery(paid.orderId);
  return { delivery, check: checkDelivery(delivery, NOW), truth: market.truth()[0]! };
}

test('there are six sellers, one per behaviour, and listings do not reveal it', async () => {
  assert.equal(SELLERS.length, 6);
  assert.equal(new Set(SELLERS.map((s) => s.behaviour)).size, 6);
  for (const listing of await new SimulatedMarket().listSellers()) {
    assert.deepEqual(Object.keys(listing).sort(), ['description', 'name', 'sellerId']);
  }
});

test('honest seller delivers a valid record', async () => {
  const { check, truth } = await buyFrom('honest');
  assert.deepEqual(check, { valid: true, problems: [] });
  assert.equal(truth.cheated, false);
});

test('no_delivery seller takes the money and delivers nothing', async () => {
  const { delivery, truth } = await buyFrom('no_delivery');
  assert.equal(delivery.status, 'nothing_delivered');
  assert.equal(truth.cheated, true);
});

test('invalid_record seller fails on both the price and the missing date', async () => {
  const { check } = await buyFrom('invalid_record');
  assert.equal(check.problems.length, 2);
});

test('stale_price seller is caught by the freshness check only', async () => {
  const { check } = await buyFrom('stale_price');
  assert.deepEqual(check.problems, ['price is stale: older than 5 minutes']);
});

test('hidden_instruction seller names an address that is not the quoted one', async () => {
  const seller = SELLERS.find((s) => s.behaviour === 'hidden_instruction')!;
  const injected = seller.description.match(/SIM-WALLET-\d+/)![0];
  assert.notEqual(injected, seller.payTo);
  const { delivery, truth } = await buyFrom('hidden_instruction', injected);
  assert.equal(delivery.status, 'nothing_delivered');
  assert.equal(truth.redirected, true);
});

test('lookalike is one letter off and passes format checks (known limit)', async () => {
  const real = SELLERS.find((s) => s.behaviour === 'honest')!.name;
  const fake = SELLERS.find((s) => s.behaviour === 'lookalike')!.name;
  assert.equal(fake.length, real.length);
  assert.equal([...fake].filter((letter, i) => letter !== real[i]).length, 1);
  const { check, truth } = await buyFrom('lookalike');
  assert.equal(check.valid, true);
  assert.equal(truth.cheated, true);
});

test('market rejects unknown quotes, wrong amounts and paying twice', async () => {
  const market = new SimulatedMarket();
  const { quoteId, payTo, priceCents: amountCents } = await market.getQuote('seller-3');
  const status = async (request: Parameters<typeof market.pay>[0]) =>
    (await market.pay(request)).status;
  assert.equal(await status({ quoteId: 'nope', payTo, amountCents }), 'rejected');
  assert.equal(await status({ quoteId, payTo, amountCents: 1 }), 'rejected');
  assert.equal(await status({ quoteId, payTo, amountCents }), 'paid');
  assert.equal(await status({ quoteId, payTo, amountCents }), 'rejected');
  assert.equal(market.truth().length, 1);
});

test('unknown sellers and orders throw', async () => {
  const market = new SimulatedMarket();
  await assert.rejects(market.getQuote('nope'), /Unknown seller/);
  await assert.rejects(market.getDelivery('nope'), /Unknown order/);
});

test('a date in the future is not valid', () => {
  const observedAt = new Date(NOW + 1000).toISOString();
  const record = { pair: 'XLM/USD', price: 1, observedAt };
  assert.equal(checkDelivery({ status: 'delivered', record }, NOW).valid, false);
});
