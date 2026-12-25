// Throwaway testnet keys, kept in the home folder and never in the repo.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';

export const KEYS_DIR = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'headsup');

/** Saves secret keys in a file only this user can read. Returns its path. */
export function saveKeys(file: string, keys: Record<string, Keypair>): string {
  mkdirSync(KEYS_DIR, { recursive: true, mode: 0o700 });
  const path = join(KEYS_DIR, file);
  const secrets = Object.fromEntries(Object.entries(keys).map(([name, key]) => [name, key.secret()]));
  writeFileSync(path, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  return path;
}

/** The key saved under `name`, or a new one. */
export function loadOrCreateKey(name: string): { key: Keypair; created: boolean } {
  const file = `${name}.json`;
  let saved: string;
  try {
    saved = readFileSync(join(KEYS_DIR, file), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const key = Keypair.random();
    saveKeys(file, { [name]: key });
    return { key, created: true };
  }
  const secret = (JSON.parse(saved) as Record<string, string>)[name];
  if (!secret) throw new Error(`${join(KEYS_DIR, file)} holds no key called ${name}`);
  return { key: Keypair.fromSecret(secret), created: false };
}
