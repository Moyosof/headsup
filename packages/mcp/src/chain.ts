// Everything the tools need from outside, so that tests can stand in for it.
import { join } from 'node:path';
import {
  NATIVE_XLM,
  type Decision,
  type GuardSettings,
  type Level,
  type OnSigned,
  type Order,
  type Quote,
  type SavedRecord,
  type Sent,
  type Signed,
  type Stats,
  balanceOf,
  buy,
  callOptions,
  escrowAt,
  fateOfBuy,
  fetchQuote,
  findRecord,
  ledgerNow,
  levelOf,
  loadDeployment,
  notifySeller,
  preview,
  readGuard,
  readOrder,
  saveRecord,
  send,
} from '@headsup/sdk';
import type { Wallet } from './wallet.ts';

export interface Chain {
  quote(sellerUrl: string): Promise<Quote>;
  /** Tells the seller about an order. */
  notify(sellerUrl: string, orderId: bigint): Promise<void>;
  level(seller: string): Promise<{ level: Level['tag']; stats: Stats }>;
  settings(): Promise<GuardSettings>;
  balance(): Promise<bigint>;
  preview(seller: string, token: string, amount: bigint): Promise<Decision>;
  buy(terms: Quote, onSigned: OnSigned): Promise<Pick<Sent<Decision>, 'result' | 'hash' | 'ledger'>>;
  fateOfBuy(signed: Signed): ReturnType<typeof fateOfBuy>;
  order(id: bigint): Promise<Order>;
  expire(id: bigint): Promise<{ hash: string }>;
  record(id: bigint, fromLedger: number): Promise<SavedRecord>;
  now(): Promise<number>;
}

const RECORDS_DIR = join(import.meta.dirname, '../../../records');
const SELLER_PATIENCE_MS = 30_000;

export function testnetChain({ guard, agent }: Wallet): Chain {
  const { alarm, escrow } = loadDeployment();
  return {
    quote: (url) => fetchQuote(url, SELLER_PATIENCE_MS),
    notify: (url, id) => notifySeller(url, id, SELLER_PATIENCE_MS),
    level: (seller) => levelOf(alarm.id, escrow.id, seller),
    settings: () => readGuard(guard),
    balance: () => balanceOf(NATIVE_XLM, guard),
    preview: (seller, token, amount) => preview(guard, seller, token, amount),
    buy: (terms, onSigned) => buy(guard, agent, terms, onSigned),
    fateOfBuy: (signed) => fateOfBuy(guard, signed),
    order: (id) => readOrder(escrow.id, id),
    expire: (id) => send('expire', agent, () => escrowAt(escrow.id, agent.publicKey()).expire({ id }, callOptions)),
    async record(id, fromLedger) {
      const record = await findRecord(escrow.id, id, fromLedger);
      await saveRecord(RECORDS_DIR, record);
      return record;
    },
    now: async () => (await ledgerNow()).time,
  };
}
