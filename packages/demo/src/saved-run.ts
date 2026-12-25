import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { SavedRecord } from '@headsup/sdk';

/** One real transaction in a run. */
export interface SavedStep {
  act: 'Setup' | 'Act 1' | 'Act 2' | 'Upkeep';
  what: string;
  tx: string;
  ledger: number;
  /** What the network charged for it, in stroops, and who paid. */
  fee: string;
  paidBy: string;
  /** For contract calls: the contract, the function, and the answer the demo saw. */
  call?: { contract: string; fn: string; answer: string };
  /** For contract calls: the return value and events, which the network keeps a hash of. */
  proof?: string;
}

export interface SavedOrder {
  id: string;
  guard: string;
  seller: string;
  finalState: string;
}

/** Amounts are in stroops. 10,000,000 stroops are 1 XLM. */
export interface SavedRun {
  note: string;
  network: 'testnet';
  startedAt: string;
  seconds: number;
  alarm: string;
  escrow: string;
  strikeTtlSecs: number;
  guards: { name: string; address: string; agent: string; before: string; after: string }[];
  sellers: { name: string; address: string; earned: string }[];
  /** When the faulty seller's strike was recorded, in unix seconds. */
  strikeAt: number;
  orders: SavedOrder[];
  records: SavedRecord[];
  steps: SavedStep[];
}

const FILE = new URL('../../../deployments/last-run.json', import.meta.url);

export function saveRun(run: SavedRun): void {
  const partial = new URL(`last-run.${process.pid}.tmp`, FILE);
  writeFileSync(partial, `${JSON.stringify(run, null, 2)}\n`);
  renameSync(partial, FILE);
}

export function loadRun(): SavedRun {
  try {
    return JSON.parse(readFileSync(FILE, 'utf8')) as SavedRun;
  } catch {
    throw new Error('There is no saved run. Start with: npm run demo');
  }
}

export const txUrl = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;

export function xlm(stroops: bigint | string): string {
  const value = BigInt(stroops);
  const digits = String(value < 0n ? -value : value).padStart(8, '0');
  return `${value < 0n ? '-' : ''}${digits.slice(0, -7)}.${digits.slice(-7)}`;
}
