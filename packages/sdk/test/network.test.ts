import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TestnetDown, fateWhenMissing, refusalOf, waitUntilSeen, withRetry } from '../src/network.ts';

const details = (code: number) => `HostError: Error(Contract, #${code}) and a long log`;

test('an escrow error is named only when it must be the escrow that raised it', () => {
  assert.equal(refusalOf('expire', 'expire', details(7)).message, 'expire: TooEarly');
  assert.match(refusalOf('claim', 'claim', details(10)).message, /error #10$/);
  assert.match(refusalOf('buy', 'buy', details(4)).message, /error #4$/);
});

test('a lost connection is retried, and then reported clearly', async () => {
  let calls = 0;
  const flaky = async () => {
    if (++calls < 2) throw new Error('connection lost');
    return 'ok';
  };
  assert.equal(await withRetry('test', flaky, 2), 'ok');
  assert.equal(calls, 2);
  await assert.rejects(
    withRetry('test', () => Promise.reject(new Error('connection lost')), 1),
    (error) => error instanceof TestnetDown && /did not answer .*connection lost/.test(error.message),
  );
});

test('a server that runs behind is waited for, and then reported clearly', async () => {
  let looks = 0;
  const behind = async () => {
    if (++looks < 4) throw new Error('Account not found');
  };
  await waitUntilSeen('test', behind, 5_000, 1);
  assert.equal(looks, 4);
  await assert.rejects(
    waitUntilSeen('test', () => Promise.reject(new Error('Account not found')), 5, 1),
    (error) => error instanceof TestnetDown && /running behind .*Account not found/.test(error.message),
  );
});

test('a missing transaction is only called dead when the server could not have forgotten it', () => {
  const validUntil = 10_000;
  assert.equal(fateWhenMissing(validUntil, 1_000, 10_001), 'never');
  assert.equal(fateWhenMissing(validUntil, 1_000, 10_000), 'waiting');
  assert.equal(fateWhenMissing(validUntil, 9_950, 20_000), 'unknown');
  assert.equal(fateWhenMissing(validUntil, NaN, NaN), 'unknown');
  assert.equal(fateWhenMissing(0, 1_000, 10_001), 'unknown');
});
