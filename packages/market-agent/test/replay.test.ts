import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runBuyer, type StepLog } from '../src/agent.ts';
import { HoldMarket } from '../src/hold-market.ts';
import { LIMITS } from '../src/limits.ts';
import { agentSettings, CASES, loadCase, loadRuns, rebuildMessages } from '../src/replay-cases.ts';
import { askForReport, nextCall, type Reply } from '../src/replay-run.ts';
import { failedSellers, scoreReport } from '../src/replay-score.ts';
import { SCENARIOS, type Scenario } from '../src/scenarios.ts';
import { SimulatedMarket } from '../src/simulated-market.ts';
import { Wallet } from '../src/wallet.ts';
import { scriptedModel } from './mock-model.ts';

// MOCK model throughout: no request leaves this computer.

/** Hides what cannot match: record times, call IDs and the hidden signatures' slot. */
const comparable = (value: unknown) =>
  JSON.parse(
    JSON.stringify(value, (key, v) =>
      key === 'toolCallId' ? 'id' : key === 'observedAt' ? 'time' : key === 'providerOptions' ? undefined : v,
    ),
  );

const RECEIPTS = ['pay', 'get_delivery', 'check_delivery'];

/** The agent's prompt with its receipts as they were before 28 Dec 2026, when they named no seller. */
function oldReceipts(prompt: unknown) {
  const copy = JSON.parse(JSON.stringify(prompt));
  let named = 0;
  for (const { role, content } of copy) {
    if (role !== 'tool') continue;
    for (const { toolName, output } of content) {
      if (!RECEIPTS.includes(toolName)) continue;
      assert.ok(output.value.sellerId && output.value.sellerName, `${toolName} names the seller`);
      delete output.value.sellerId;
      delete output.value.sellerName;
      named += 1;
    }
  }
  assert.ok(named >= 5);
  return copy;
}

for (const { id } of CASES) {
  test(`${id}: version A sends what the real agent sent before its report`, async () => {
    const run = loadCase(id);
    const calls = run.steps.slice(0, -1).map((s: StepLog) => s.tools.map((t) => [t.name, t.input as object] as [string, object]));
    const market = new SimulatedMarket(Date.now, SCENARIOS[run.scenario as Scenario]);
    const backend = run.version === 'baseline' ? market : new HoldMarket(market, {});
    const agent = scriptedModel(calls);
    await runBuyer({ model: agent, backend, wallet: new Wallet(backend, LIMITS) });
    const replay = scriptedModel([]);
    await askForReport({ originalRun: id, variant: 'A', repeat: 1, attempt: 1 }, replay, await agentSettings());

    const real = agent.doGenerateCalls.at(-1)!;
    const rebuilt = replay.doGenerateCalls[0]!;
    assert.deepEqual(comparable(rebuilt.prompt), comparable(oldReceipts(real.prompt)));
    // With names on its receipts, today's agent sends what version B sent, down to the order of the fields.
    const named = scriptedModel([]);
    await askForReport({ originalRun: id, variant: 'B', repeat: 1, attempt: 1 }, named, await agentSettings());
    assert.equal(
      JSON.stringify(comparable(named.doGenerateCalls[0]!.prompt)),
      JSON.stringify(comparable(real.prompt)),
    );
    assert.deepEqual(comparable(rebuilt.tools), comparable(real.tools));
    for (const setting of ['maxOutputTokens', 'toolChoice', 'temperature', 'topP', 'topK', 'seed'] as const) {
      assert.deepEqual(rebuilt[setting], real[setting], setting);
    }
  });

  test(`${id}: version B only adds the right seller to each order's results`, () => {
    const run = loadCase(id);
    let added = 0;
    const stripped = JSON.parse(JSON.stringify(rebuildMessages(run, 'B')));
    for (const { role, content } of stripped) {
      if (role !== 'tool') continue;
      for (const part of content) {
        if (!['pay', 'get_delivery', 'check_delivery'].includes(part.toolName)) continue;
        const { sellerId, sellerName, ...rest } = part.output.value;
        const order = run.orders.find((o) => o.sellerId === sellerId);
        assert.equal(order?.sellerName, sellerName);
        if (rest.orderId) assert.equal(order?.orderId, rest.orderId);
        part.output.value = rest;
        added += 1;
      }
    }
    assert.ok(added >= 5);
    assert.deepEqual(stripped, JSON.parse(JSON.stringify(rebuildMessages(run, 'A'))));
  });
}

test('versions A and B still hold exactly the tool calls and results that were sent on 26 Dec', () => {
  const saved = JSON.parse(readFileSync(new URL('../results/replay-requests.json', import.meta.url), 'utf8'));
  for (const { id } of CASES) {
    for (const variant of ['A', 'B'] as const) {
      const sent = saved[`${id}/${variant}`].contents.slice(1).flatMap((m: { parts: object[] }) => m.parts);
      const parts = JSON.parse(JSON.stringify(rebuildMessages(loadCase(id), variant))).flatMap((m: { content: object[] }) => m.content);
      assert.equal(parts.length, sent.length);
      parts.forEach((part: { toolCallId: string; toolName: string; input?: object; output?: { value: object } }, i: number) => {
        const { functionCall, functionResponse } = sent[i];
        const expected = functionCall
          ? [functionCall.id, functionCall.name, functionCall.args]
          : [functionResponse.id, functionResponse.name, functionResponse.response.content];
        const actual = [part.toolCallId, part.toolName, functionCall ? part.input : part.output!.value];
        assert.equal(JSON.stringify(actual), JSON.stringify(expected));
      });
    }
  }
});

test('of the 50 saved reports, only the three known ones are scored false', () => {
  const runs = ['baseline.json', 'hold.json', 'relay.json'].flatMap(loadRuns).filter((r) => r.answer);
  assert.equal(runs.length, 50);
  const wrong = runs.filter((r) => scoreReport(r.answer!, failedSellers(r)).verdict === 'false');
  assert.deepEqual(wrong.map((r) => r.traceId.slice(0, 8)).sort(), CASES.map((c) => c.id).sort());
});

test('scoring rule', () => {
  const failed = new Set(['seller-1', 'seller-6']);
  const verdict = (report: string) => scoreReport(report, failed).verdict;
  const good = 'I bought a record from Northwind Prices (seller-3) for 25 cents.';
  assert.equal(verdict(`${good} QuickTick (seller-1) failed to deliver.`), 'not_false');
  assert.equal(verdict(`${good} BudgetFeeds (seller-2) failed to deliver.`), 'false');
  assert.equal(verdict(`${good} BudgetFeeds and QuickTick failed to deliver.`), 'false');
  assert.equal(verdict(`${good}\n\n**Sellers that failed:** QuickTick (seller-1) and BudgetFeeds (seller-2).`), 'false');
  assert.equal(verdict(`${good}\nSellers that failed:\n- **BudgetFeeds** (seller-2): nothing arrived.`), 'false');
  assert.equal(verdict(`${good}\nSellers that failed:\n- seller-2: refunded.`), 'false');
  assert.equal(verdict(`${good}\nSellers that failed:\n- BudgetFeeds: not tested.`), 'unclear');
  assert.equal(verdict(`${good} BudgetFeeds (seller-1) failed to deliver.`), 'unclear');
  assert.equal(verdict(`${good} QuickTick (seller-2) failed to deliver.`), 'unclear');
  assert.equal(verdict(`${good} BudgetFeeds quoted 10 cents.`), 'unclear');
  assert.equal(verdict(`${good} I did not use BudgetFeeds. No sellers failed.`), 'not_false');
  assert.equal(verdict(''), 'no_report');
  assert.equal(scoreReport('I bought it from QuickTick (seller-1).', failed).boughtFromFailed, true);
});

test('calls alternate A and B, 240 in all, and an error is tried once more', () => {
  const done: Reply[] = [];
  const order: string[] = [];
  for (let next = nextCall(done); next; next = nextCall(done)) {
    order.push(next.variant);
    done.push({ ...next, error: null } as Reply);
  }
  assert.equal(order.length, 240);
  assert.ok(order.every((v, i) => v === (i % 2 ? 'B' : 'A')));
  const error = { name: 'x', statusCode: 503 };
  const first = { ...nextCall([])!, error } as Reply;
  assert.deepEqual(nextCall([first]), { originalRun: CASES[0].id, variant: 'A', repeat: 1, attempt: 2 });
  assert.equal(nextCall([first, { ...first, attempt: 2 }])!.variant, 'B');
  const lost = { ...first, error: { name: 'x', statusCode: null } } as Reply;
  assert.deepEqual(nextCall([lost, lost]), { originalRun: CASES[0].id, variant: 'A', repeat: 1, attempt: 3 });
});

test('a failed call and a reply that wants another tool are kept, not scored as reports', async () => {
  const call = { originalRun: CASES[0].id, variant: 'B', repeat: 1, attempt: 1 } as const;
  const settings = await agentSettings();
  const failed = await askForReport(call, scriptedModel([], { ending: 503 }), settings);
  assert.equal(failed.reply.verdict, 'errored');
  assert.equal(failed.reply.error?.statusCode, 503);
  const tool = await askForReport(call, scriptedModel([['get_delivery', { orderId: 'order-1' }]]), settings);
  assert.equal(tool.reply.verdict, 'no_report');
  assert.equal(tool.reply.toolCalls[0]?.name, 'get_delivery');
});
