// npm run mcp:setup                                  a wallet with a limit of 1 XLM per order and 5 a day
// npm run mcp:setup -- --per-order 2 --per-day 10    other limits
// It also builds the server. Run it again after changing the code; it keeps an existing wallet.
import { parseArgs } from 'node:util';
import { checkTestnet } from '@headsup/sdk';
import { buildServer } from './build.ts';
import { createWallet, loadWallet, walletFile } from './wallet.ts';
import { parseXlm } from './words.ts';

try {
  const { values } = parseArgs({
    options: {
      name: { type: 'string', default: 'default' },
      'per-order': { type: 'string', default: '1' },
      'per-day': { type: 'string', default: '5' },
    },
  });
  const { name } = values;
  let guard = loadWallet(name)?.guard;
  if (guard) {
    console.log(`Wallet "${name}" already exists. Its guard is ${guard}`);
  } else {
    const [perOrder, perDay] = [parseXlm(values['per-order']), parseXlm(values['per-day'])];
    await checkTestnet();
    console.log('Creating a guard contract on Stellar testnet, with free test money. This takes about half a minute...');
    const caps = { per_order: perOrder, per_day: perDay, new_seller: perOrder, amber: 0n, instant: 0n };
    ({ guard } = await createWallet(name, caps, perDay * 2n));
    console.log(`Guard: ${guard}\nLimits: ${values['per-order']} XLM per order, ${values['per-day']} XLM a day`);
    console.log(`The keys are outside the repo, next to ${walletFile(name)}`);
  }
  const server = await buildServer();
  const wallet = name === 'default' ? '' : ` --env HEADSUP_WALLET=${name}`;
  console.log('\nConnect it to Claude Code with:\n');
  console.log(`  claude mcp add headsup${wallet} -- "${process.execPath}" "${server}"\n`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
