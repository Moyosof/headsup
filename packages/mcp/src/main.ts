// The MCP server, over stdin and stdout. Only protocol messages may go to stdout.
// Set it up first with: npm run mcp:setup
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadDeployment } from '@headsup/sdk';
import { testnetChain } from './chain.ts';
import { Journal } from './journal.ts';
import { createServer } from './server.ts';
import { Tools } from './tools.ts';
import { journalFile, loadWallet } from './wallet.ts';

try {
  const name = process.env.HEADSUP_WALLET || 'default';
  const wallet = loadWallet(name);
  if (!wallet) throw new Error(`There is no wallet called "${name}" yet. In the headsup folder, run: npm run mcp:setup`);
  const tools = new Tools({
    guard: wallet.guard,
    strikeTtlSecs: loadDeployment().alarm.strikeTtlSecs,
    chain: testnetChain(wallet),
    journal: new Journal(journalFile(name)),
  });
  await createServer(tools).connect(new StdioServerTransport());
  console.error(`Heads Up MCP server is ready. Testnet only. Guard: ${wallet.guard}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
