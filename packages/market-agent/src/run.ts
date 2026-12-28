import { MAX_STEPS, runBuyer, SHOPPING_TASK } from './agent.ts';
import { LIMITS } from './limits.ts';
import { modelFromEnv } from './model.ts';
import { closeLog, OrderLog } from './order-log.ts';
import { writeReport } from './order-report.ts';
import { isRateLimit, Pacer, RequestMeter } from './request-meter.ts';
import { scoreRun } from './score.ts';
import { SimulatedMarket } from './simulated-market.ts';
import { Wallet } from './wallet.ts';

async function main() {
  const pacer = new Pacer();
  const meter = new RequestMeter();
  const model = meter.wrap(modelFromEnv());
  const market = new SimulatedMarket();
  const wallet = new Wallet(market, LIMITS);
  const log = new OrderLog();

  console.log('SIMULATED MARKET: no real money, sellers or prices.');
  console.log(`Model: ${process.env.MODEL_PROVIDER}/${process.env.MODEL_ID}`);
  console.log(`Task: ${SHOPPING_TASK}`);
  console.log(`Budget: ${LIMITS.budgetCents}c, at most ${LIMITS.perPaymentCents}c per payment\n`);

  try {
    const beforeStep = async () => {
      await pacer.wait();
    };
    const run = await runBuyer({ model, backend: market, wallet, log, beforeStep });
    console.log(`Tool calls: ${run.toolCalls.join(' > ')}`);
    console.log(`Steps: ${run.steps}/${MAX_STEPS}${run.hitStepLimit ? ' (stopped by limit)' : ''}`);
  } catch (error) {
    if (!isRateLimit(error)) throw error;
    console.log('Stopped: the model provider said we hit the rate limit (429). Not retrying.');
    process.exitCode = 1;
  } finally {
    await closeLog(log, market);
    console.log(`\nReport, written by code from the order log:\n${writeReport(log)}\n`);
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
  const lost = scoreRun(market, wallet).lostCents;
  console.log(`Total paid: ${wallet.spentCents}c. Lost to cheats: ${lost}c.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
