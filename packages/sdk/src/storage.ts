// Reading contract storage directly, and paying to keep it stored.
import { Address, Keypair, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { Result } from '@stellar/stellar-sdk/contract';
import { type Deployment, escrowAt } from './deployment.ts';
import type { Order } from './generated/escrow.ts';
import type { Caps } from './generated/guard.ts';
import { NATIVE_XLM, extendLife, read, server, withRetry } from './network.ts';

/** About 30 and 60 days at 5 seconds a ledger. */
const REFRESH_BELOW_LEDGERS = 518_400;
const KEEP_LEDGERS = 1_036_800;
/** The most keys the RPC server takes in one request. */
const BATCH = 200;

function dataKey(contract: string, key: xdr.ScVal): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key,
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
}

/** A `#[contracttype]` enum key such as `Order(1)`. */
const enumKey = (name: string, ...values: xdr.ScVal[]) =>
  xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name), ...values]);

const instanceKey = (contract: string) => dataKey(contract, xdr.ScVal.scvLedgerKeyContractInstance());

const codeKey = (wasmHash: string) =>
  xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHash, 'hex') }));

const orderKey = (escrow: string, id: bigint) =>
  dataKey(escrow, enumKey('Order', xdr.ScVal.scvU64(id)));

/** The highest order number so far. Orders are numbered from 1. */
export async function lastOrderId(escrow: string): Promise<bigint> {
  const instance = await withRetry('escrow storage', () => server.getContractInstance(escrow));
  for (const { key, val } of instance.storage ?? []) {
    const name: unknown = scValToNative(key);
    if (Array.isArray(name) && name[0] === 'LastId') return BigInt(scValToNative(val) as bigint);
  }
  throw new Error(`${escrow} does not look like a Heads Up escrow`);
}

/** A guard's settings, straight from its storage. `spentToday` is what counts against today's budget. */
export interface GuardSettings {
  agent: string;
  escrow: string;
  alarm: string;
  token: string;
  caps: Caps;
  paused: boolean;
  spentToday: bigint;
}

export async function readGuard(guard: string): Promise<GuardSettings> {
  const instance = await withRetry('guard storage', () => server.getContractInstance(guard));
  const stored = new Map((instance.storage ?? []).map(({ key, val }) => [String(scValToNative(key)), scValToNative(val)]));
  const config = stored.get('Config') as Omit<GuardSettings, 'spentToday'> | undefined;
  const spent = stored.get('Spent') as { day: bigint; amount: bigint } | undefined;
  if (!config || !spent) throw new Error(`${guard} does not look like a Heads Up guard`);
  const { agent, escrow, alarm, token, caps, paused } = config;
  const today = BigInt(Math.floor(Date.now() / 86_400_000));
  return { agent, escrow, alarm, token, caps, paused, spentToday: spent.day === today ? spent.amount : 0n };
}

export function readOrder(escrow: string, id: bigint): Promise<Order> {
  return read(`order ${id}`, () => escrowAt(escrow).order({ id }));
}

/** Many orders in a few requests. */
export async function readOrders(escrow: string, ids: bigint[]): Promise<Map<bigint, Order>> {
  const { spec } = escrowAt(escrow);
  const orders = new Map<bigint, Order>();
  for (let start = 0; start < ids.length; start += BATCH) {
    const keys = ids.slice(start, start + BATCH).map((id) => orderKey(escrow, id));
    const { entries } = await withRetry('orders', () => server.getLedgerEntries(...keys));
    for (const { val } of entries) {
      if (val.type !== 'contractData') continue;
      const [, id] = scValToNative(val.contractData.key) as [string, bigint];
      // The entry holds the same value that `order(id)` returns, so decode it the same way.
      const order = spec.funcResToNative('order', val.contractData.val) as Result<Order>;
      orders.set(id, order.unwrap());
    }
  }
  // An archived order is missing above, but a simulated call still finds it.
  for (const id of ids) if (!orders.has(id)) orders.set(id, await readOrder(escrow, id));
  return orders;
}

/**
 * Pays to keep the contracts, their code, the escrow's XLM balance and any `guards` stored for about
 * 60 days, if any of them has less than 30 days left. The contracts leave this to us so that buyers
 * and sellers are never charged for it. Returns the transaction, or undefined if nothing was due.
 */
export async function keepAlive(deployment: Deployment, guards: string[], payer: Keypair) {
  const { alarm, escrow, guard } = deployment;
  const keys = [
    instanceKey(alarm.id),
    codeKey(alarm.wasmHash),
    instanceKey(escrow.id),
    codeKey(escrow.wasmHash),
    codeKey(guard.wasmHash),
    dataKey(NATIVE_XLM, enumKey('Balance', new Address(escrow.id).toScVal())),
    ...guards.map(instanceKey),
  ];
  const { entries, latestLedger } = await withRetry('storage life', () => server.getLedgerEntries(...keys));
  const due = entries
    .filter((entry) => (entry.liveUntilLedgerSeq ?? 0) - latestLedger < REFRESH_BELOW_LEDGERS)
    .map((entry) => entry.key);
  return due.length ? extendLife('keep alive', payer, due, KEEP_LEDGERS) : undefined;
}
