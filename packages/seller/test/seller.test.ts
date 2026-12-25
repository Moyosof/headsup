import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { fetchQuote } from '@headsup/sdk';
import { Seller } from '../src/index.ts';

const key = Keypair.random();
const seller = new Seller({ behaviour: 'honest', key, escrow: 'unused', price: 1_000_000n, deliverWithin: 45 });
let url = '';
before(async () => {
  url = await seller.start();
});
after(() => seller.stop());

test('the quote is a 402 answer that names this seller and its price', async () => {
  const response = await fetch(`${url}/quote`);
  assert.equal(response.status, 402);
  const quote = await fetchQuote(url);
  assert.equal(quote.seller, key.publicKey());
  assert.equal(quote.amount, '1000000');
});

test('the seller listens on this computer only', () => {
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
});

for (const body of ['', '{}', '{"orderId":1}', '{"orderId":"-1"}', '{"orderId":"1","x":1}', 'x'.repeat(5_000)]) {
  test(`a bad order message is refused: ${body.slice(0, 25) || '(empty)'}`, async () => {
    const response = await fetch(`${url}/orders`, { method: 'POST', body });
    assert.equal(response.status, 400);
  });
}

test('anything else is not found', async () => {
  assert.equal((await fetch(`${url}/`)).status, 404);
});
