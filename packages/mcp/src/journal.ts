// Remembers every purchase on disk, so that the same buy sent twice cannot pay twice, even if the
// connection drops or this program is restarted in between. It holds no secrets.
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Signed, Why } from '@headsup/sdk';

export interface Entry {
  sellerUrl: string;
  seller: string;
  /** In stroops. */
  amount: string;
  purchaseId: string;
  /** Saved before the transaction is sent. */
  signed: Signed;
  /** `sent` means we do not know yet what became of it. */
  state: 'sent' | 'held' | 'refused' | 'nothing';
  orderId?: string;
  ledger?: number;
  why?: Why['tag'];
}

const WAIT_FOR_LOCK_MS = 150_000;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export class Journal {
  #file: string;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(file: string) {
    this.#file = file;
  }

  /** Oldest first. A damaged file is an error: guessing could pay twice. */
  entries(): Entry[] {
    let text: string;
    try {
      text = readFileSync(this.#file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    try {
      const entries: unknown = JSON.parse(text);
      if (Array.isArray(entries)) return entries as Entry[];
    } catch {
      // Falls through to the error below.
    }
    throw new Error(`The purchase journal ${this.#file} is damaged. Nothing was sent. Move it away only if you are sure no purchase is under way.`);
  }

  /** The latest entry for this exact buy. */
  find(buy: Pick<Entry, 'sellerUrl' | 'seller' | 'amount' | 'purchaseId'>): Entry | undefined {
    return this.entries().findLast(
      (entry) =>
        entry.sellerUrl === buy.sellerUrl &&
        entry.seller === buy.seller &&
        entry.amount === buy.amount &&
        entry.purchaseId === buy.purchaseId,
    );
  }

  /** Adds an entry, or replaces the one for the same transaction. On disk before this returns. */
  save(entry: Entry): void {
    const others = this.entries();
    const at = others.findIndex(({ signed }) => signed.hash === entry.signed.hash);
    if (at < 0) others.push(entry);
    else others[at] = entry;
    const partial = `${this.#file}.${process.pid}.tmp`;
    const handle = openSync(partial, 'w', 0o600);
    try {
      writeFileSync(handle, `${JSON.stringify(others, null, 2)}\n`);
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    renameSync(partial, this.#file);
  }

  /**
   * Runs one piece of work at a time, across every server that uses this wallet. One account can only
   * send one transaction at a time, and two servers must not both think a buy is new.
   */
  exclusively<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.#queue.then(async () => {
      const lock = `${this.#file}.lock`;
      await takeLock(lock);
      try {
        return await work();
      } finally {
        rmSync(lock, { force: true });
      }
    });
    this.#queue = turn.catch(() => {});
    return turn;
  }
}

async function takeLock(lock: string): Promise<void> {
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
  const giveUpAt = Date.now() + WAIT_FOR_LOCK_MS;
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (ownerIsGone(lock)) {
      // Moving it away works for only one of several waiting servers.
      const old = `${lock}.${process.pid}.old`;
      try {
        renameSync(lock, old);
        rmSync(old, { force: true });
      } catch {
        // Another server was faster.
      }
      continue;
    }
    if (Date.now() > giveUpAt) {
      throw new Error(`Another Heads Up server is busy with this wallet. Nothing was sent. If none is running, delete ${lock}`);
    }
    await sleep(200);
  }
}

function ownerIsGone(lock: string): boolean {
  try {
    const pid = Number(readFileSync(lock, 'utf8'));
    if (!pid) return false; // Being written right now.
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}
