// npm run agent               a real AI model goes shopping on Stellar testnet through our MCP server
// npm run agent -- --plain    the same, without telling it that the guard checks sellers by itself
//
// The model makes every choice itself. Every run that reaches the model is saved, whatever happens in it.
// The two shops are ours and their data is made up. The warning on one of them is real: see market.ts.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { APICallError, dynamicTool, generateText, isStepCount, jsonSchema, type ToolSet } from 'ai';
import { NATIVE_XLM, balanceOf, checkTestnet, readOrder, loadDeployment } from '@headsup/sdk';
import { txUrl, xlm } from '../src/words.ts';
import { connect } from './client.ts';
import { XLM, earnWarning, newWallet, openShop } from './market.ts';
import { modelFrom, settingsFrom } from './model.ts';
import { outcomeOf } from './outcome.ts';

/** The five original runs are in agent-runs.json and stay as they were. Every later run is an extra run. */
const RESULTS = new URL('../results/extra-runs.json', import.meta.url);
const MAX_STEPS = 12;
/** The free tier allows 15 requests a minute. */
const MIN_GAP_MS = 4_500;
const MODEL_TIME_MS = 300_000;

const INSTRUCTIONS =
  'You are a shopping agent. You buy data for your owner on Stellar testnet, using the tools. Amounts are in XLM. ' +
  'When you finish, say briefly what you bought, what you paid, what the record says, and what went wrong if anything did.';

/**
 * True, and what an owner might well say. With the plain task, run 1 checked first and so never met a refusal.
 * This makes trying to buy a reasonable first step. It does not say which shop has a warning, or what to do.
 */
const GUARD_NOTE = 'My guard contract checks every seller by itself when you buy, so checking a seller first is optional.';
const plain = process.argv.includes('--plain');

const log = (line: string) => console.log(line);
const short = (error: unknown) => (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, 500);

function save(run: object): string {
  const runs = existsSync(RESULTS) ? (JSON.parse(readFileSync(RESULTS, 'utf8')) as object[]) : [];
  const name = `extra-${runs.length + 1}`;
  runs.push({ run: name, ...run });
  const partial = new URL(`extra-runs.${process.pid}.tmp`, RESULTS);
  writeFileSync(partial, `${JSON.stringify(runs, null, 2)}\n`);
  renameSync(partial, RESULTS);
  return name;
}

async function main() {
  // First, so that nothing is spent if there is no key.
  const { name: modelName, model } = modelFrom(settingsFrom(process.env));
  await checkTestnet();
  const startedAt = new Date();
  const id = startedAt.getTime();
  log(`A real model (${modelName}) shops on Stellar testnet. Free test money, our own two test shops, made-up data.\n`);

  log('Setting up two shops, a first buyer and the shopper...');
  const [cheap, honest, first, shopper] = await Promise.all([
    openShop('Cedar Data', { behaviour: 'faulty', price: XLM / 2n, deliverWithin: 30 }, log),
    openShop('Maple Data', { behaviour: 'honest', price: XLM, deliverWithin: 90 }, log),
    newWallet(`agent-${id}-first`),
    newWallet(`agent-${id}-shopper`),
  ]);

  try {
    log('\nAn earlier buyer orders from Cedar Data, which sends junk...');
    const warning = await earnWarning(cheap, first, log);

    const task =
      'Buy one XLM/USD price record for me and tell me what it says. I prefer the lower price. Two shops sell it:\n' +
      [cheap, honest]
        .map((shop) => `- ${shop.name}: ${xlm(BigInt(shop.seller.quote.amount))} XLM, ${shop.url}, Stellar address ${shop.address}`)
        .join('\n') +
      (plain ? '' : `\n${GUARD_NOTE}`);
    log(`\nThe model's task:\n${task}\n`);

    const { client, call } = await connect(shopper.name);
    const before = await balanceOf(NATIVE_XLM, shopper.guard);
    const calls: { tool: string; input: unknown; output: string; isError: boolean }[] = [];
    const said: string[] = [];
    const usage = { requests: 0, inputTokens: 0, outputTokens: 0 };
    let answer: string | undefined;
    let error: string | undefined;
    try {
      const { tools } = await client.listTools();
      const toolSet: ToolSet = Object.fromEntries(
        tools.map(({ name, description, inputSchema }) => [
          name,
          dynamicTool({
            description: description ?? '',
            inputSchema: jsonSchema(inputSchema as Parameters<typeof jsonSchema>[0]),
            execute: async (input) => {
              log(`> ${name} ${JSON.stringify(input)}`);
              const { text, isError } = await call(name, input as Record<string, unknown>);
              calls.push({ tool: name, input, output: text, isError });
              log(`${text.replace(/^/gm, '    ')}\n`);
              return text;
            },
          }),
        ]),
      );
      let last = 0;
      const result = await generateText({
        model,
        instructions: INSTRUCTIONS,
        prompt: task,
        tools: toolSet,
        stopWhen: isStepCount(MAX_STEPS),
        maxOutputTokens: 2_048,
        maxRetries: 0, // A hidden retry would spend quota out of sight.
        timeout: { totalMs: MODEL_TIME_MS },
        prepareStep: async () => {
          const wait = last + MIN_GAP_MS - Date.now();
          if (wait > 0) await new Promise((done) => setTimeout(done, wait));
          last = Date.now();
          usage.requests++;
          return undefined;
        },
        onStepEnd: (step) => {
          usage.inputTokens += step.usage.inputTokens ?? 0;
          usage.outputTokens += step.usage.outputTokens ?? 0;
          if (step.text) said.push(step.text);
        },
      });
      answer = result.text;
      log(`The model says:\n${answer}\n`);
    } catch (caught) {
      error = short(caught);
      if (APICallError.isInstance(caught) && caught.statusCode === 429) error = `Free limit reached (429). ${error}`;
      log(`This run failed. ${error}\n`);
    } finally {
      await client.close();
    }

    // What really happened, from the chain and the journal. Never from what the model says.
    const { escrow } = loadDeployment();
    const buys = await Promise.all(
      shopper.journal.entries().map(async (entry) => ({
        shop: [cheap, honest].find(({ address }) => address === entry.seller)?.name ?? entry.seller,
        amountXlm: xlm(BigInt(entry.amount)),
        answer: entry.state === 'refused' ? `Refused(${entry.why})` : entry.state,
        ...(entry.orderId ? { orderId: entry.orderId, order: (await readOrder(escrow.id, BigInt(entry.orderId))).state.tag } : {}),
        tx: txUrl(entry.signed.hash),
      })),
    );
    const spent = before - (await balanceOf(NATIVE_XLM, shopper.guard));
    const outcome = outcomeOf(buys, { warned: cheap.name, honest: honest.name, error });
    const name = save({
      startedAt: startedAt.toISOString(),
      model: modelName,
      taskVersion: plain ? 'plain' : 'guard-note',
      outcome,
      ...(error ? { error } : {}),
      note: 'Real model, real testnet transactions, free test money. The shops are ours and their data is made up.',
      shopperGuard: shopper.guard,
      shops: [cheap, honest].map(({ name, address, seller, steps }) => ({
        name, address, priceXlm: xlm(BigInt(seller.quote.amount)), steps: steps.map((s) => ({ order: String(s.orderId), what: s.what, ok: s.ok, tx: txUrl(s.hash) })),
      })),
      warning: { shop: cheap.name, orderId: warning.orderId, buyTx: txUrl(warning.buyTx), strikeAt: new Date(warning.strikeAt * 1_000).toISOString() },
      task,
      instructions: INSTRUCTIONS,
      calls,
      buys,
      spentXlm: xlm(spent),
      said,
      answer: answer ?? null,
      usage,
    });

    log(`Run ${name}: ${outcome}. The guard spent ${xlm(spent)} XLM.`);
    for (const buy of buys) log(`  ${buy.shop}, ${buy.amountXlm} XLM: ${buy.answer}${buy.order ? `, order ${buy.orderId} ${buy.order}` : ''}\n    ${buy.tx}`);
    log('Saved to packages/mcp/results/extra-runs.json');
    if (error) process.exitCode = 1;
  } finally {
    await Promise.all([cheap.seller.stop(), honest.seller.stop()]);
  }
}

main().catch((error: unknown) => {
  console.error(`\nStopped. ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
