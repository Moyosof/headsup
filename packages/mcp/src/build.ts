// Turns the server into one JavaScript file. Compiling the TypeScript at every start took up to 30 seconds on
// a small laptop, and Claude Code gives up on a server after about that long.
import { join } from 'node:path';
import { build } from 'esbuild';

export const SERVER = join(import.meta.dirname, '../dist/server.mjs');

export async function buildServer(): Promise<string> {
  await build({
    entryPoints: [join(import.meta.dirname, 'main.ts')],
    outfile: SERVER, // As deep as src/, so that paths to deployments/ and records/ stay right.
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['@stellar/stellar-sdk', '@modelcontextprotocol/sdk', 'zod'],
    logLevel: 'warning',
  });
  return SERVER;
}
