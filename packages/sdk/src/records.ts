// Delivered records are published in events and not kept in contract storage. RPC servers drop events
// after a few days, so whoever wants a record must save it promptly.
import { randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { server, sleep, withRetry } from './network.ts';

const PAGE = 100;

/** Fields as plain JSON, such as `{ price: { Int: '42' } }`. */
export type PlainRecord = Record<string, { Int: string } | { Text: string } | { Blob: string }>;

export interface SavedRecord {
  escrow: string;
  orderId: string;
  /** `cured` means it arrived late and for free. */
  how: 'delivered' | 'cured';
  record: PlainRecord;
  tx: string;
  ledger: number;
}

export function plainRecord(record: Record<string, [string, unknown]>): PlainRecord {
  return Object.fromEntries(
    Object.entries(record).map(([name, [kind, value]]) => [
      name,
      { [kind]: kind === 'Blob' ? Buffer.from(value as Uint8Array).toString('hex') : String(value) },
    ]),
  ) as PlainRecord;
}

/** Records published since `fromLedger`, for one order or for all of them. */
export async function findRecords(escrow: string, fromLedger: number, orderId?: bigint): Promise<SavedRecord[]> {
  const id = orderId === undefined ? '*' : nativeToScVal(orderId, { type: 'u64' }).toXdr('base64');
  const topics = ['delivered', 'cured'].map((name) => [xdr.ScVal.scvSymbol(name).toXdr('base64'), id]);
  const filters = [{ type: 'contract' as const, contractIds: [escrow], topics }];
  const found: SavedRecord[] = [];
  let page = await withRetry('records', () => server.getEvents({ startLedger: fromLedger, filters, limit: PAGE }));
  for (;;) {
    for (const event of page.events) {
      const [how, id] = event.topic.map((topic) => scValToNative(topic)) as [SavedRecord['how'], bigint];
      const { record } = scValToNative(event.value) as { record: Record<string, [string, unknown]> };
      found.push({ escrow, orderId: String(id), how, record: plainRecord(record), tx: event.txHash, ledger: event.ledger });
    }
    // The server looks through a limited number of ledgers at a time, so a short page is not always
    // the last one. The top half of a cursor's first number is the ledger it has reached.
    const { cursor, latestLedger } = page;
    const reached = Number(BigInt(cursor.split('-')[0] ?? 0) >> 32n);
    if (page.events.length < PAGE && reached >= latestLedger) return found;
    page = await withRetry('records', () => server.getEvents({ cursor, filters, limit: PAGE }));
    if (page.cursor === cursor) return found;
  }
}

/** The record of one finished order. Events can lag a moment behind the order itself. */
export async function findRecord(escrow: string, orderId: bigint, fromLedger: number): Promise<SavedRecord> {
  for (let look = 0; look < 10; look++) {
    const [found] = await findRecords(escrow, fromLedger, orderId);
    if (found) return found;
    await sleep(1_500);
  }
  throw new Error(`order ${orderId}: its record is no longer in the RPC server's events`);
}

/** Writes a record to `<dir>/<escrow>-<order>.json`. Never leaves a half-written file. */
export async function saveRecord(dir: string, record: SavedRecord): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${record.escrow}-${record.orderId}.json`);
  // The buyer and a keeper may save the same record at the same moment.
  const partial = `${file}.${randomUUID()}.tmp`;
  await writeFile(partial, `${JSON.stringify(record, null, 2)}\n`);
  await rename(partial, file);
  return file;
}
