// A wallet for one agent: its own key, and a guard contract that holds the money. The owner's key is kept
// in a separate file that the MCP server never opens, so the server cannot raise a limit.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Keypair, Operation } from '@stellar/stellar-sdk';
import {
  type Caps, KEYS_DIR, NATIVE_XLM, createGuard, fundFromFriendbot, loadDeployment, loadOrCreateKey, sendOperations, server,
  transfer,
} from '@headsup/sdk';

export interface Wallet {
  guard: string;
  agent: Keypair;
}

export const walletFile = (name: string) => join(KEYS_DIR, `wallet-${checked(name)}.json`);
export const journalFile = (name: string) => join(KEYS_DIR, `journal-${checked(name)}.json`);

function checked(name: string): string {
  if (!/^[\w-]{1,64}$/.test(name)) throw new Error('A wallet name may only use letters, digits, - and _.');
  return name;
}

export function loadWallet(name: string): Wallet | undefined {
  let saved: { guard: string; agent: string };
  try {
    saved = JSON.parse(readFileSync(walletFile(name), 'utf8')) as typeof saved;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  const { key, created } = loadOrCreateKey(`wallet-${name}-agent`);
  if (created || key.publicKey() !== saved.agent) throw new Error(`The agent's key for wallet "${name}" is missing.`);
  return { guard: saved.guard, agent: key };
}

/** Creates the keys and the guard, and fills them with free testnet XLM. */
export async function createWallet(name: string, caps: Caps, guardFunds: bigint) {
  if (loadWallet(name)) throw new Error(`Wallet "${name}" already exists: ${walletFile(name)}`);
  const { alarm, escrow, guard } = loadDeployment();
  const { key: owner } = loadOrCreateKey(`wallet-${name}-owner`);
  const { key: agent } = loadOrCreateKey(`wallet-${name}-agent`);
  await fundFromFriendbot(owner.publicKey());
  // The agent's own account only pays network fees.
  const exists = await server.getAccount(agent.publicKey()).then(() => true, () => false);
  if (!exists) {
    await sendOperations('fund the agent', owner, [
      Operation.createAccount({ destination: agent.publicKey(), startingBalance: '100' }),
    ]);
  }
  const settings = { agent: agent.publicKey(), alarm: alarm.id, escrow: escrow.id, token: NATIVE_XLM, caps };
  const created = await createGuard(guard.wasmHash, owner, settings);
  await transfer(NATIVE_XLM, owner, created.result, guardFunds);
  const saved = { guard: created.result, agent: agent.publicKey(), owner: owner.publicKey() };
  writeFileSync(walletFile(name), `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  return { guard: created.result, agent, owner, hash: created.hash };
}
