import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type SavedRecord, saveRecord } from '../src/records.ts';

test('the buyer and a keeper can save the same record at once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'headsup-'));
  try {
    const record: SavedRecord = {
      escrow: 'C1', orderId: '7', how: 'delivered', record: { price: { Int: '42' } }, tx: 'ab', ledger: 5,
    };
    await Promise.all(Array.from({ length: 20 }, () => saveRecord(join(dir, 'new'), record)));
    assert.deepEqual(await readdir(join(dir, 'new')), ['C1-7.json']);
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'new', 'C1-7.json'), 'utf8')), record);
  } finally {
    await rm(dir, { recursive: true });
  }
});
