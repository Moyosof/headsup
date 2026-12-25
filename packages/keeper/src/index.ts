// No contract runs by itself, so something has to call `expire` when a deadline passes. The keeper does
// that. It also resends reports the alarm missed, retries payouts that got stuck, saves delivered
// records before the network forgets them, and pays to keep the contracts stored. It has no special
// rights: anyone can do the same.
import type { Keypair } from '@stellar/stellar-sdk';
import {
  type Deployment,
  type Order,
  type Sent,
  callOptions,
  escrowAt,
  findRecords,
  lastOrderId,
  ledgerNow,
  readOrders,
  saveRecord,
  send,
} from '@headsup/sdk';

export type Job = 'expire' | 'report' | 'claim';

/** What an order needs from us at ledger time `now`, if anything. */
export function jobFor(order: Order, now: number): Job | undefined {
  const state = order.state.tag;
  if (state === 'Open' && BigInt(now) > order.accept_by) return 'expire';
  if (state === 'Accepted' && BigInt(now) > order.due) return 'expire';
  if (order.unreported) return 'report';
  if (order.owed_to !== undefined && order.owed_to !== null) return 'claim';
  return undefined;
}

/** True once an order can never need the keeper again. A cure is the seller's business. */
export function isSettled(order: Order): boolean {
  const waiting = order.state.tag === 'Open' || order.state.tag === 'Accepted';
  return !waiting && jobFor(order, 0) === undefined;
}

/** The chain as the keeper sees it, so that tests can stand in for it. */
export interface Chain {
  now(): Promise<{ sequence: number; time: number }>;
  lastOrderId(): Promise<bigint>;
  orders(ids: bigint[]): Promise<Map<bigint, Order>>;
  run(job: Job, id: bigint): Promise<Pick<Sent<unknown>, 'hash' | 'ledger' | 'fee' | 'proof'>>;
  saveRecords(fromLedger: number): Promise<number>;
}

export interface KeeperStep {
  job: Job;
  orderId: bigint;
  hash: string;
  ledger: number;
  fee: bigint;
  proof?: string;
}

export interface KeeperOptions {
  onStep?: (step: KeeperStep) => void;
  onProblem?: (problem: string) => void;
}

/** How long to leave an order alone after a job on it failed. */
const PAUSE_AFTER_FAILURE_SECS = 60;

/** A new keeper looks for records from about the last 12 hours. RPC servers keep at least a day. */
const FIRST_LOOK_BACK_LEDGERS = 8_640;

export class Keeper {
  #chain: Chain;
  #options: KeeperOptions;
  #next = 1n;
  #open = new Set<bigint>();
  #pausedUntil = new Map<bigint, number>();
  #recordsFrom: number | undefined;

  constructor(chain: Chain, options: KeeperOptions = {}) {
    this.#chain = chain;
    this.#options = options;
  }

  /** Looks at every unfinished order once and does what is due. */
  async tick(): Promise<void> {
    const now = await this.#chain.now();
    const last = await this.#chain.lastOrderId();
    for (; this.#next <= last; this.#next++) this.#open.add(this.#next);

    const orders = await this.#chain.orders([...this.#open]);
    for (const [id, order] of orders) {
      if (isSettled(order)) this.#open.delete(id);
      else if ((this.#pausedUntil.get(id) ?? 0) <= now.time) await this.#look(id, order, now.time);
    }

    await this.#attempt('saving records', async () => {
      await this.#chain.saveRecords(this.#recordsFrom ?? Math.max(1, now.sequence - FIRST_LOOK_BACK_LEDGERS));
      // Look a few ledgers back next time, because events can appear late.
      this.#recordsFrom = now.sequence - 5;
    });
  }

  /** Runs until `signal` is aborted. A failed round is reported and tried again. */
  async run(signal: AbortSignal, everyMs = 4_000): Promise<void> {
    while (!signal.aborted) {
      await this.#attempt('this round', () => this.tick());
      await new Promise<void>((done) => {
        const timer = setTimeout(finish, everyMs);
        function finish() {
          clearTimeout(timer);
          signal.removeEventListener('abort', finish);
          done();
        }
        signal.addEventListener('abort', finish);
      });
    }
  }

  /** One order can need two jobs in a row: `expire`, then `report` if the alarm did not hear of it. */
  async #look(id: bigint, order: Order, now: number): Promise<void> {
    const failed = new Set<Job>();
    for (let current: Order | undefined = order; current; ) {
      const job = nextJob(current, now, failed);
      if (!job) return;
      const done = await this.#attempt(`${job} order ${id}`, async () => {
        const { hash, ledger, fee, proof } = await this.#chain.run(job, id);
        this.#options.onStep?.({ job, orderId: id, hash, ledger, fee, proof });
      });
      if (!done) {
        // A payout that keeps failing must not stop a report, so try the other job before resting.
        failed.add(job);
        this.#pausedUntil.set(id, now + PAUSE_AFTER_FAILURE_SECS);
        continue;
      }
      current = (await this.#chain.orders([id])).get(id);
    }
  }

  async #attempt(what: string, work: () => Promise<void>): Promise<boolean> {
    try {
      await work();
      return true;
    } catch (error) {
      this.#options.onProblem?.(`${what}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }
}

function nextJob(order: Order, now: number, failed: Set<Job>): Job | undefined {
  const job = jobFor(order, now);
  if (!job || !failed.has(job)) return job;
  // `report` comes before `claim`, so this only happens when `report` failed and money is also owed.
  return job === 'report' && order.owed_to && !failed.has('claim') ? 'claim' : undefined;
}

/** The real thing. `recordsDir` is where delivered records are saved. */
export function testnetChain(deployment: Deployment, key: Keypair, recordsDir: string): Chain {
  const escrow = deployment.escrow.id;
  const client = escrowAt(escrow, key.publicKey());
  return {
    now: ledgerNow,
    lastOrderId: () => lastOrderId(escrow),
    orders: (ids) => readOrders(escrow, ids),
    run: (job, id) => send(job, key, () => client[job]({ id }, callOptions)),
    async saveRecords(fromLedger) {
      const records = await findRecords(escrow, fromLedger);
      for (const record of records) await saveRecord(recordsDir, record);
      return records.length;
    },
  };
}
