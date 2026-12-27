// npm run demo: the whole story on Stellar testnet with real transactions. No API key is needed.
//
// Everything is new on each run: five agents with a guard each, two sellers and a keeper. The money is
// free testnet XLM. The two sellers are ours and the prices they sell are made up.
import { join } from 'node:path';
import { Keypair, Operation } from '@stellar/stellar-sdk';
import {
  type Decision,
  NATIVE_XLM,
  type SavedRecord,
  type Sent,
  balanceOf,
  buy,
  checkTestnet,
  createGuard,
  fetchQuote,
  fundFromFriendbot,
  keepAlive,
  levelOf,
  loadDeployment,
  notifySeller,
  readOrder,
  saveKeys,
  sendOperations,
  sleep,
  transfer,
  waitForDelivery,
} from '@headsup/sdk';
import { Keeper, testnetChain } from '@headsup/keeper';
import { Seller, type Step } from '@headsup/seller';
import { type SavedOrder, type SavedStep, saveRun, txUrl, xlm } from './saved-run.ts';

const XLM = 10_000_000n;
const PRICE = XLM;
const GUARD_FUNDS = 5n * XLM;
const RECORDS_DIR = join(import.meta.dirname, '../../../records');
const CAPS = { per_order: PRICE, per_day: 2n * PRICE, new_seller: PRICE, amber: XLM / 5n, instant: 0n };

const started = Date.now();
const steps: SavedStep[] = [];
const orders: SavedOrder[] = [];
const records: SavedRecord[] = [];
let act: SavedStep['act'] = 'Setup';

function record(what: string, sent: Omit<Sent<unknown>, 'result'>, paidBy: Keypair, call?: SavedStep['call']) {
  const { hash: tx, ledger, fee, proof } = sent;
  steps.push({ act, what, tx, ledger, fee: String(fee), paidBy: paidBy.publicKey(), ...(call ? { call, proof } : {}) });
  console.log(`  ${what}\n    ${txUrl(tx)}`);
}

function expect(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(`This is not what should have happened: ${message}`);
}

const answerOf = (decision: Decision) =>
  decision.tag === 'Refused' ? `Refused(${decision.values[0].tag})` : decision.tag;

const xlmOf = (address: string) => balanceOf(NATIVE_XLM, address);

async function main() {
  console.log('Heads Up demo on Stellar testnet. Real transactions, free test money, made-up prices.\n');
  await checkTestnet();
  const deployment = loadDeployment();
  const { alarm, escrow, guard } = deployment;

  // ---- Setup ----

  console.log('Setting up five agents, two sellers and a keeper...');
  const agents = [1, 2, 3, 4, 5].map((n) => ({
    name: `Agent ${n}`,
    owner: Keypair.random(),
    key: Keypair.random(),
    guard: '',
    before: 0n,
  }));
  const [bank, faultyKey, honestKey, keeperKey] = [0, 1, 2, 3].map(() => Keypair.random()) as [
    Keypair, Keypair, Keypair, Keypair,
  ];
  const keys: Record<string, Keypair> = { bank, faulty: faultyKey, honest: honestKey, keeper: keeperKey };
  for (const { name, owner, key } of agents) {
    keys[`${name} owner`] = owner;
    keys[name] = key;
  }
  console.log(`  Throwaway keys are in ${saveKeys(`demo-${started}.json`, keys)}`);

  await fundFromFriendbot(bank.publicKey());
  const everyone = [...agents.flatMap(({ owner, key }) => [owner, key]), faultyKey, honestKey, keeperKey];
  const funding = await sendOperations('fund accounts', bank, everyone.map((key) =>
    Operation.createAccount({ destination: key.publicKey(), startingBalance: '100' }),
  ));
  record('Accounts funded', funding, bank);

  await Promise.all(agents.map(async (agent) => {
    const settings = { agent: agent.key.publicKey(), alarm: alarm.id, escrow: escrow.id, token: NATIVE_XLM, caps: CAPS };
    const created = await createGuard(guard.wasmHash, agent.owner, settings);
    agent.guard = created.result;
    record(`${agent.name}'s guard created: ${agent.guard}`, created, agent.owner);
    const deposit = await transfer(NATIVE_XLM, agent.owner, agent.guard, GUARD_FUNDS);
    record(`${agent.name}'s guard given ${xlm(GUARD_FUNDS)} XLM`, deposit, agent.owner);
    agent.before = await xlmOf(agent.guard);
  }));
  const [agent1, agent2, agent3] = agents as [typeof agents[0], typeof agents[0], typeof agents[0]];

  const sellerStep = (name: string, key: Keypair) => ({ what, orderId, ok, ...sent }: Step) => {
    const texts = {
      accept: `${name} accepts order ${orderId}`,
      deliver: `${name} delivers order ${orderId}: ${ok ? 'valid, seller paid' : 'junk, rejected by the contract'}`,
      cure: `${name} cures order ${orderId} for free: ${ok ? 'strike removed' : 'rejected'}`,
    };
    const answer = what === 'accept' ? 'accepted' : String(ok);
    record(texts[what], sent, key, { contract: escrow.id, fn: what, answer });
    if ((what === 'deliver' && !ok) || (what === 'accept' && key === honestKey && honest.offline)) {
      console.log('  Waiting for the deadline, about a minute');
    }
  };
  const onProblem = (problem: string) => console.log(`  (problem) ${problem}`);
  const common = { escrow: escrow.id, price: PRICE, deliverWithin: 45, onProblem };
  const faulty = new Seller({
    ...common, behaviour: 'faulty', key: faultyKey, onStep: sellerStep('Faulty seller', faultyKey),
  });
  const honest = new Seller({
    ...common, behaviour: 'honest', key: honestKey, onStep: sellerStep('Honest seller', honestKey),
  });

  const keeper = new Keeper(testnetChain(deployment, keeperKey, RECORDS_DIR), {
    onProblem,
    onStep: ({ job, orderId, ...sent }) => {
      // The keeper serves the whole escrow, so it can find orders that an earlier run left behind.
      if (!orders.some(({ id }) => id === String(orderId))) {
        return console.log(`  (the keeper also calls ${job} on order ${orderId}, left from another run)`);
      }
      record(`Keeper calls ${job} on order ${orderId}`, sent, keeperKey, { contract: escrow.id, fn: job, answer: 'done' });
    },
  });
  const stopKeeper = new AbortController();
  const keeping = keeper.run(stopKeeper.signal, 3_000);

  try {
    const [faultyUrl, honestUrl] = await Promise.all([faulty.start(), honest.start()]);
    const level = async (seller: Keypair) => (await levelOf(alarm.id, escrow.id, seller.publicKey())).level;

    /** Quote, buy through the guard, and tell the seller. */
    const purchase = async (agent: typeof agent1, sellerUrl: string) => {
      const quote = await fetchQuote(sellerUrl);
      const bought = await buy(agent.guard, agent.key, quote);
      expect(bought.result.tag === 'Held', `${agent.name}'s guard answered ${answerOf(bought.result)}`);
      const id = bought.result.values[0];
      record(`${agent.name} buys for ${xlm(quote.amount)} XLM. The money is held as order ${id}`, bought, agent.key, {
        contract: agent.guard, fn: 'buy', answer: `Held(${id})`,
      });
      const saved: SavedOrder = { id: String(id), guard: agent.guard, seller: quote.seller, finalState: 'Open' };
      orders.push(saved);
      await notifySeller(sellerUrl, id);
      const outcome = await waitForDelivery(escrow.id, id, { fromLedger: bought.ledger, recordsDir: RECORDS_DIR });
      saved.finalState = outcome.state;
      if (outcome.record) records.push(outcome.record);
      return { id, saved, ...outcome };
    };

    /** An agent tries to buy, and its guard must say no on-chain without moving money. */
    const refused = async (agent: typeof agent1, sellerUrl: string) => {
      const before = await xlmOf(agent.guard);
      const answer = await buy(agent.guard, agent.key, await fetchQuote(sellerUrl));
      expect(
        answer.result.tag === 'Refused' && answer.result.values[0].tag === 'SellerRed',
        `${agent.name}'s guard answered ${answerOf(answer.result)}`,
      );
      expect((await xlmOf(agent.guard)) === before, `${agent.name}'s guard lost money on a refusal`);
      record(`${agent.name} tries the same seller. REFUSED: SellerRed. No money moved`, answer, agent.key, {
        contract: agent.guard, fn: 'buy', answer: answerOf(answer.result),
      });
    };

    // ---- Act 1 ----

    act = 'Act 1';
    console.log('\nAct 1: one alarm, the others are warned');
    expect((await level(faultyKey)) === 'New', 'the faulty seller should start with no history');
    const first = await purchase(agent1, faultyUrl);
    expect(first.state === 'Failed', `order ${first.id} ended ${first.state}`);
    expect((await xlmOf(agent1.guard)) === agent1.before, 'agent 1 was not refunded in full');
    console.log(`  Agent 1 has its ${xlm(PRICE)} XLM back`);

    const alarmed = await levelOf(alarm.id, escrow.id, faultyKey.publicKey());
    expect(alarmed.level === 'Red', `the alarm says ${alarmed.level}`);
    console.log('  The alarm now says: Red. Nobody reported the seller. The contract saw it fail\n');
    await Promise.all(agents.slice(1).map((agent) => refused(agent, faultyUrl)));

    // ---- Act 2 ----

    act = 'Act 2';
    console.log('\nAct 2: honest sellers recover');
    honest.offline = true;
    console.log('  (simulated outage: the honest seller accepts, then goes offline)');
    const missed = await purchase(agent2, honestUrl);
    expect(missed.state === 'Failed', `order ${missed.id} ended ${missed.state}`);
    expect((await level(honestKey)) === 'Red', 'one missed deadline should turn a seller Red');
    console.log('  The honest seller is Red too. The rule is the same for everyone\n');
    await refused(agent3, honestUrl);

    honest.offline = false;
    await honest.cureAll();
    const cured = await waitForDelivery(escrow.id, missed.id, { fromLedger: steps.at(-1)!.ledger, recordsDir: RECORDS_DIR });
    expect(cured.state === 'Cured' && cured.record !== undefined, `order ${missed.id} is ${cured.state}`);
    missed.saved.finalState = cured.state;
    records.push(cured.record);
    expect((await level(honestKey)) === 'New', 'the cure did not remove the strike');
    console.log('  The strike is gone and the honest seller can sell again\n');

    const sale = await purchase(agent3, honestUrl);
    expect(sale.state === 'Delivered' && sale.record !== undefined, `order ${sale.id} ended ${sale.state}`);
    console.log(`  Agent 3 has its record (made-up data): ${JSON.stringify(sale.record.record)}`);

    // The seller prints its own delivery, which can come a moment after the chain shows it.
    for (let i = 0; i < 20 && !steps.some((s) => s.tx === sale.record?.tx); i++) await sleep(500);

    // ---- After ----

    act = 'Upkeep';
    console.log('\nUpkeep');
    stopKeeper.abort();
    await keeping;
    const kept = await keepAlive(deployment, agents.map((agent) => agent.guard), keeperKey);
    if (kept) record('Keeper pays to keep the guards stored for about 60 days', kept, keeperKey);

    // ---- Results, all read back from the chain ----

    const guards = await Promise.all(agents.map(async ({ name, guard: address, key, before }) => ({
      name, address, agent: key.publicKey(), before: String(before), after: String(await xlmOf(address)),
    })));
    const sellers = await Promise.all(([['Faulty seller', faultyKey], ['Honest seller', honestKey]] as const).map(
      async ([name, key]) => {
        const address = key.publicKey();
        const fees = steps.filter((s) => s.paidBy === address).reduce((sum, s) => sum + BigInt(s.fee), 0n);
        return { name, address, earned: String((await xlmOf(address)) + fees - 100n * XLM) };
      },
    ));
    for (const saved of orders) {
      const { state } = await readOrder(escrow.id, BigInt(saved.id));
      expect(state.tag === saved.finalState, `order ${saved.id} is ${state.tag}, not ${saved.finalState}`);
    }
    const spent = guards.map(({ before, after }) => BigInt(before) - BigInt(after));
    expect(spent.every((amount, i) => amount === (i === 2 ? PRICE : 0n)), `the guards spent ${spent.join(', ')}`);
    expect(sellers[0]?.earned === '0', `the faulty seller earned ${sellers[0]?.earned}`);
    expect(sellers[1]?.earned === String(PRICE), `the honest seller earned ${sellers[1]?.earned}`);

    const seconds = Math.round((Date.now() - started) / 1_000);
    saveRun({
      note: 'A real run on Stellar testnet with free test money. The sellers are ours and the prices in the records are made up.',
      network: 'testnet',
      startedAt: new Date(started).toISOString(),
      seconds,
      alarm: alarm.id,
      escrow: escrow.id,
      strikeTtlSecs: alarm.strikeTtlSecs,
      guards,
      sellers,
      strikeAt: Number(alarmed.stats.last_strike_at),
      orders,
      records,
      steps,
    });

    console.log('\nBalances in XLM, read from testnet. Network fees are separate: agents and sellers pay them.\n');
    const row = (...cells: string[]) => console.log(`  ${cells.map((cell) => cell.padEnd(16)).join('')}`);
    row('Guard', 'Before', 'After', 'Change');
    for (const { name, before, after } of guards) {
      row(name, xlm(before), xlm(after), xlm(BigInt(after) - BigInt(before)));
    }
    console.log();
    row('Seller', 'Earned');
    for (const { name, earned } of sellers) row(name, xlm(earned));
    const fees = steps.reduce((sum, step) => sum + BigInt(step.fee), 0n);
    console.log(`\n  ${steps.length} transactions, ${xlm(fees)} XLM in fees, ${seconds} seconds`);
    console.log('  Saved to deployments/last-run.json. Recheck it with: npm run verify');
  } finally {
    stopKeeper.abort();
    await Promise.all([keeping, faulty.stop(), honest.stop()]);
  }
}

main().catch((error: unknown) => {
  console.error(`\nThe demo stopped. ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
