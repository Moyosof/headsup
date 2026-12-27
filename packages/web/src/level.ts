// Reads a seller's warning level from testnet and puts it into plain English.
import { Address, StrKey, scValToNative, xdr } from '@stellar/stellar-sdk';
import { Server } from '@stellar/stellar-sdk/rpc';
import { Client as Alarm, type Level, type Stats } from '@headsup/sdk/alarm';
import { STRICT_POLICY } from '@headsup/sdk/policy';

const RPC_URL = 'https://soroban-testnet.stellar.org';
const PASSPHRASE = 'Test SDF Network ; September 2015';
const PATIENCE_MS = 20_000;

export interface Reading {
  level: Level['tag'];
  stats: Pick<Stats, 'delivered' | 'live_strikes' | 'distinct_buyers' | 'last_strike_at'>;
  /** When the latest warning that has since faded was recorded, in unix seconds, if it is still stored. */
  fadedStrikeAt?: number;
}

export interface Answer {
  tone: 'clear' | 'care' | 'stop' | 'idle';
  title: string;
  text: string;
  facts: string[];
}

/** Returns what is wrong with an address, or undefined if it could be a seller. */
export function addressProblem(address: string): string | undefined {
  if (!address) return 'Paste an address first. It starts with G and has 56 characters.';
  if (/^S[A-Z2-7]{55}$/.test(address)) {
    return 'That looks like a secret key, not an address. We did not send it anywhere. Never paste it into a website.';
  }
  if (StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address)) return undefined;
  return 'That is not a Stellar address. It should start with G and have 56 characters. Check that you copied all of it.';
}

/** Read-only. Nothing is signed or sent, and no key is needed. */
export async function readLevel(alarm: string, reporter: string, seller: string): Promise<Reading> {
  const client = new Alarm({ contractId: alarm, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error('Stellar testnet took too long to answer')), PATIENCE_MS);
  });
  try {
    const [level, stats, strikes] = await Promise.race([
      Promise.all([
        client.level({ reporters: [reporter], seller, policy: STRICT_POLICY }),
        client.stats({ reporter, seller }),
        storedStrikes(alarm, reporter, seller),
      ]),
      tooLong,
    ]);
    return readingOf(level.result.unwrap().tag, stats.result, strikes);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The contract leaves faded strikes out of its answers, but they stay in its storage until the seller's
 * next order. So stored strikes with no live one mean that a warning has faded.
 */
export function readingOf(level: Level['tag'], stats: Reading['stats'], storedAt: number[]): Reading {
  const faded = stats.live_strikes === 0 && storedAt.length > 0;
  return { level, stats, ...(faded ? { fadedStrikeAt: Math.max(...storedAt) } : {}) };
}

/** Only an extra detail, so if it cannot be read the level is still shown. */
async function storedStrikes(alarm: string, reporter: string, seller: string): Promise<number[]> {
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(alarm).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Record'), new Address(reporter).toScVal(), new Address(seller).toScVal()]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
  try {
    const { entries } = await new Server(RPC_URL).getLedgerEntries(key);
    const value = entries[0]?.val;
    if (value?.type !== 'contractData') return [];
    const { strikes } = scValToNative(value.contractData.val) as { strikes: { at: bigint }[] };
    return strikes.map(({ at }) => Number(at));
  } catch {
    return [];
  }
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const when = (seconds: number) =>
  `${new Date(seconds * 1_000).toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' })} UTC`;

export function explain({ level, stats, fadedStrikeAt }: Reading, strikeTtlSecs: number): Answer {
  const { delivered, live_strikes: live, distinct_buyers: buyers } = stats;
  const struckAt = Number(stats.last_strike_at);
  const paid = delivered ? `${count(delivered, 'paid delivery', 'paid deliveries')} on record` : 'No paid deliveries on record';
  const warnings = [
    `${count(live, 'live warning')}, from ${count(buyers, 'buyer')}`,
    `Latest: ${when(struckAt)}`,
    `Fades: ${when(struckAt + strikeTtlSecs)}, unless it is cleared sooner`,
  ];
  switch (level) {
    case 'Red':
      return {
        tone: 'stop',
        title: 'Don’t pay',
        text: 'The contract saw this seller agree to an order and then fail to deliver. By default, every agent using Heads Up refuses it right now.',
        facts: [...warnings, paid],
      };
    case 'Amber':
      return {
        tone: 'care',
        title: 'Be careful',
        text: 'This seller has delivered before, but it also has a live warning. Keep any purchase small and hold the money until it delivers.',
        facts: [...warnings, paid],
      };
    case 'Green':
      return {
        tone: 'clear',
        title: 'Good record',
        text: 'This seller has a history of paid deliveries and no live warning. A history can be faked, so still hold the money until it delivers.',
        facts: [paid, 'No live warnings'],
      };
    case 'New':
      return fadedStrikeAt === undefined
        ? {
            tone: 'clear',
            title: 'No warning',
            text: 'Nothing is held against this seller today. That is not a promise that it is honest, so agents still hold the money until it delivers.',
            facts: ['No live warnings', paid],
          }
        : {
            tone: 'care',
            title: 'Warning faded',
            text: `This seller did fail an order, but warnings fade after ${count(strikeTtlSecs / 86_400, 'day')}. Agents may buy from it again, and still hold the money until it delivers.`,
            facts: [`Last warning: ${when(fadedStrikeAt)}`, `Faded: ${when(fadedStrikeAt + strikeTtlSecs)}`, paid],
          };
  }
}
