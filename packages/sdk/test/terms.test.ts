import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseQuote } from '../src/http.ts';
import type { Order } from '../src/generated/escrow.ts';
import { type Quote, int, rulesOf, sorted, verifyTerms } from '../src/terms.ts';

const quote: Quote = {
  seller: `G${'A'.repeat(55)}`,
  token: `C${'A'.repeat(55)}`,
  amount: '1000000',
  rules: [
    { name: 'price', kind: 'Int', min: '1', max: '1000000' },
    { name: 'at', kind: 'Time', min: '0', max: '300' },
  ],
  acceptWithin: 120,
  deliverWithin: 45,
};
const NOW = 1_000;

const order = (changes: Partial<Order> = {}): Order => ({
  buyer: 'buyer',
  seller: quote.seller,
  token: quote.token,
  amount: 1_000_000n,
  rules: rulesOf(quote),
  accept_by: BigInt(NOW),
  deliver_within: 45n,
  due: 0n,
  state: { tag: 'Open', values: undefined },
  bad_attempts: 0,
  owed_to: undefined,
  unreported: false,
  ...changes,
});

test('an order that matches the quote is safe to accept, up to the last second', () => {
  assert.deepEqual(verifyTerms(order(), quote, NOW), []);
  assert.equal(verifyTerms(order(), quote, NOW + 1).length, 1);
});

const tightened = rulesOf(quote);
tightened[0]!.max = 5n;
const renamed = rulesOf(quote);
renamed[1]!.name = 'when';
const retyped = rulesOf(quote);
retyped[0]!.kind = { tag: 'Text', values: undefined };

const traps: [string, Partial<Order>][] = [
  ['another token', { token: `C${'B'.repeat(55)}` }],
  ['another seller', { seller: `G${'B'.repeat(55)}` }],
  ['a lower price', { amount: 999_999n }],
  ['less time', { deliver_within: 10n }],
  ['a tighter rule', { rules: tightened }],
  ['a renamed field', { rules: renamed }],
  ['another kind of field', { rules: retyped }],
  ['a missing rule', { rules: rulesOf(quote).slice(1) }],
  ['an extra rule', { rules: [...rulesOf(quote), rulesOf(quote)[0]!] }],
  ['an order already accepted', { state: { tag: 'Accepted', values: undefined } }],
];
for (const [name, change] of traps) {
  test(`the seller refuses ${name}`, () => {
    assert.notEqual(verifyTerms(order(change), quote, NOW).length, 0);
  });
}

test('record fields are sorted, because contracts reject them otherwise', () => {
  const record = new Map([['price', int(1)], ['at', int(2)], ['Zone', int(3)]]);
  assert.deepEqual([...sorted(record).keys()], ['Zone', 'at', 'price']);
  assert.deepEqual(sorted(record), record);
});

test('a quote from a stranger is checked before use', () => {
  assert.deepEqual(parseQuote(structuredClone(quote)), quote);
  const broken: unknown[] = [
    null,
    'text',
    {},
    { ...quote, seller: 'me' },
    { ...quote, token: quote.seller },
    { ...quote, amount: 5 },
    { ...quote, amount: '1e9' },
    { ...quote, deliverWithin: 1.5 },
    { ...quote, rules: [{ ...quote.rules[0], kind: 'Any' }] },
    { ...quote, rules: [null] },
  ];
  for (const value of broken) assert.throws(() => parseQuote(value), JSON.stringify(value));
});
