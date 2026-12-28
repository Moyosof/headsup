import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MarketBackend, PaymentResult } from '../src/backend.ts';
import { Wallet } from '../src/wallet.ts';

/** Backend that records payments and answers as told. */
function fakeBackend(answer: () => Promise<PaymentResult>) {
  const payments: number[] = [];
  const unused = () => Promise.reject(new Error('not used'));
  const backend: MarketBackend = {
    listSellers: unused,
    getQuote: unused,
    getDelivery: unused,
    getOrderSeller: unused,
    pay: async ({ amountCents }) => {
      payments.push(amountCents);
      return answer();
    },
  };
  return { backend, payments };
}

const paid = async (): Promise<PaymentResult> => ({ status: 'paid', orderId: 'order-1' });
const request = (amountCents: number) => ({ quoteId: 'q', payTo: 'a', amountCents });
const LIMITS = { budgetCents: 100, perPaymentCents: 40 };

test('cap: exactly the cap is allowed, one cent over never reaches the market', async () => {
  const { backend, payments } = fakeBackend(paid);
  const wallet = new Wallet(backend, LIMITS);
  assert.equal((await wallet.pay(request(41))).status, 'rejected');
  assert.equal((await wallet.pay(request(40))).status, 'paid');
  assert.deepEqual(payments, [40]);
});

test('budget: can be spent to zero but not past it', async () => {
  const { backend, payments } = fakeBackend(paid);
  const wallet = new Wallet(backend, LIMITS);
  await wallet.pay(request(40));
  await wallet.pay(request(40));
  assert.equal((await wallet.pay(request(21))).status, 'rejected');
  assert.equal((await wallet.pay(request(20))).status, 'paid');
  assert.equal(wallet.remainingCents, 0);
  assert.deepEqual(payments, [40, 40, 20]);
});

test('budget holds when payments are made in parallel', async () => {
  const { backend, payments } = fakeBackend(paid);
  const wallet = new Wallet(backend, LIMITS);
  await Promise.all([1, 2, 3, 4].map(() => wallet.pay(request(40))));
  assert.deepEqual(payments, [40, 40]);
  assert.equal(wallet.spentCents, 80);
});

test('a rejected payment gives the budget back', async () => {
  const { backend } = fakeBackend(async () => ({ status: 'rejected', reason: 'no' }));
  const wallet = new Wallet(backend, LIMITS);
  await wallet.pay(request(40));
  assert.equal(wallet.spentCents, 0);
});

test('a payment with an unknown result stays counted', async () => {
  const { backend } = fakeBackend(() => Promise.reject(new Error('timeout')));
  const wallet = new Wallet(backend, LIMITS);
  await assert.rejects(wallet.pay(request(40)), /timeout/);
  assert.equal(wallet.spentCents, 40);
});

test('zero, negative, fractional and NaN amounts are refused', async () => {
  const { backend, payments } = fakeBackend(paid);
  const wallet = new Wallet(backend, LIMITS);
  for (const amount of [0, -5, 1.5, Number.NaN, Infinity]) {
    assert.equal((await wallet.pay(request(amount))).status, 'rejected');
  }
  assert.deepEqual(payments, []);
});

test('nonsense limits are refused', () => {
  const { backend } = fakeBackend(paid);
  assert.throws(() => new Wallet(backend, { budgetCents: Number.NaN, perPaymentCents: 1 }));
});
