import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runBuyer } from '../src/agent.ts';
import { isRateLimit, MIN_GAP_MS, Pacer, RequestMeter } from '../src/request-meter.ts';
import { SimulatedMarket } from '../src/simulated-market.ts';
import { Wallet } from '../src/wallet.ts';
import { scriptedModel } from './mock-model.ts';

function run(meter: RequestMeter, ending: 'answer' | number) {
  const backend = new SimulatedMarket();
  const wallet = new Wallet(backend, { budgetCents: 100, perPaymentCents: 30 });
  const model = meter.wrap(scriptedModel([['list_sellers', {}]], { ending }));
  return runBuyer({ model, backend, wallet });
}

test('pacer waits only for what is left of the gap', async () => {
  let clock = 0;
  const pacer = new Pacer(
    () => clock,
    async (ms) => void (clock += ms),
  );
  assert.equal(await pacer.wait(), 0);
  clock += 1000;
  assert.equal(await pacer.wait(), MIN_GAP_MS - 1000);
  clock += MIN_GAP_MS;
  assert.equal(await pacer.wait(), 0);
});

test('requests and tokens are counted', async () => {
  const meter = new RequestMeter();
  await run(meter, 'answer');
  assert.equal(meter.requests, 2);
  assert.equal(meter.inputTokens, 20);
  assert.equal(meter.outputTokens, 10);
});

test('a 429 stops the run without a retry and keeps the counts', async () => {
  const meter = new RequestMeter();
  await assert.rejects(run(meter, 429), (error) => isRateLimit(error));
  assert.equal(meter.requests, 2);
  assert.equal(meter.inputTokens, 10);
});

test('other errors are not reported as rate limits', async () => {
  await assert.rejects(run(new RequestMeter(), 500), (error) => !isRateLimit(error));
});
