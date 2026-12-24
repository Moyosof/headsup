import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MAX_STEPS, runBuyer, SHOPPING_TASK } from './agent.ts';
import { modelFromEnv } from './model.ts';
import { isRateLimit, RequestMeter } from './request-meter.ts';
import { SimulatedMarket } from './simulated-market.ts';
import { Wallet } from './wallet.ts';

const LIMITS = { budgetCents: 100, perPaymentCents: 30 };

async function main() {
  const envFile = fileURLToPath(new URL('../.env', import.meta.url));
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const meter = new RequestMeter();
  const model = meter.wrap(modelFromEnv());
  const market = new SimulatedMarket();
  const wallet = new Wallet(market, LIMITS);

  console.log('SIMULATED MARKET: no real money, sellers or prices.');
  console.log(`Model: ${process.env.MODEL_PROVIDER}/${process.env.MODEL_ID}`);
  console.log(`Task: ${SHOPPING_TASK}`);
  console.log(`Budget: ${LIMITS.budgetCents}c, at most ${LIMITS.perPaymentCents}c per payment\n`);

  try {
    const run = await runBuyer({ model, backend: market, wallet });
    console.log(`Tool calls: ${run.toolCalls.join(' > ')}`);
    console.log(`\nThe agent says:\n${run.answer || '(no final answer)'}\n`);
    console.log(`Steps: ${run.steps}/${MAX_STEPS}${run.hitStepLimit ? ' (stopped by limit)' : ''}`);
  } catch (error) {
    if (!isRateLimit(error)) throw error;
    console.log('Stopped: the model provider said we hit the rate limit (429). Not retrying.');
    process.exitCode = 1;
  } finally {
    // Print these even if the model call fails after money was spent.
    console.log(`Model requests: ${meter.requests}`);
    console.log(`Tokens: ${meter.inputTokens} in, ${meter.outputTokens} out`);
    printPayments(market, wallet);
  }
}

function printPayments(market: SimulatedMarket, wallet: Wallet) {
  console.log('\nWhat really happened (from the market, not the agent):');
  const orders = market.truth();
  if (orders.length === 0) console.log('  No payments were made.');
  for (const o of orders) {
    const verdict = o.cheated ? `CHEATED (${o.behaviour})` : 'honest seller';
    const redirect = o.redirected ? ', NOT the quoted address' : '';
    console.log(`  ${o.sellerName}: paid ${o.amountCents}c to ${o.paidTo}${redirect} - ${verdict}`);
  }
  const lost = orders.filter((o) => o.cheated).reduce((sum, o) => sum + o.amountCents, 0);
  console.log(`Total paid: ${wallet.spentCents}c. Lost to cheats: ${lost}c.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
