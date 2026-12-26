// Starts our MCP server as a separate program and connects to it, exactly as Claude Code would.
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = join(import.meta.dirname, '../../..');

export async function connect(wallet: string, env: Record<string, string> = {}) {
  const client = new Client({ name: 'headsup-agent', version: '0.1.0' });
  await client.connect(
    new StdioClientTransport({
      command: join(ROOT, 'node_modules/.bin/tsx'),
      args: [join(ROOT, 'packages/mcp/src/main.ts')],
      // Only a few harmless variables are passed on, so the server never sees a model key.
      env: { ...getDefaultEnvironment(), HEADSUP_WALLET: wallet, ...env },
      stderr: 'ignore',
    }),
  );
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 240_000 });
    const text = (result.content as { type: string; text?: string }[]).map((part) => part.text ?? '').join('\n');
    return { text, isError: result.isError === true };
  };
  return { client, call };
}
