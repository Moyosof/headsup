import { readFileSync } from 'node:fs';
import { Client as Alarm } from './generated/alarm.ts';
import { Client as Escrow } from './generated/escrow.ts';
import { Client as Guard } from './generated/guard.ts';
import { clientOptions } from './network.ts';

/** The parts of deployments/testnet.json that the packages use. */
export interface Deployment {
  network: 'testnet';
  alarm: { id: string; wasmHash: string; strikeTtlSecs: number };
  escrow: { id: string; wasmHash: string };
  guard: { wasmHash: string };
}

const FILE = new URL('../../../deployments/testnet.json', import.meta.url);

export function loadDeployment(): Deployment {
  const saved = JSON.parse(readFileSync(FILE, 'utf8')) as Partial<Deployment>;
  if (saved.network !== 'testnet' || !saved.alarm?.id || !saved.escrow?.id || !saved.guard?.wasmHash) {
    throw new Error('deployments/testnet.json is incomplete. Run scripts/deploy.sh.');
  }
  return saved as Deployment;
}

/** Clients for the contracts. `source` is the account that will sign. Reading needs none. */
export const alarmAt = (id: string, source?: string) => new Alarm(clientOptions(id, source));
export const escrowAt = (id: string, source?: string) => new Escrow(clientOptions(id, source));
export const guardAt = (id: string, source?: string) => new Guard(clientOptions(id, source));
