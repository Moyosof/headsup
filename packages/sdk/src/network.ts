// Talking to testnet from an ordinary connection: every request has a time limit and is retried, and
// a transaction is never sent twice.
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import {
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import type { AssembledTransaction, Result } from '@stellar/stellar-sdk/contract';
import { Api, Server } from '@stellar/stellar-sdk/rpc';

// Node gives each address 250 ms to connect, which is too short for a slow line.
setDefaultAutoSelectFamilyAttemptTimeout(5_000);

/** Set HEADSUP_RPC_URL to use another testnet RPC server. */
export const RPC_URL = process.env.HEADSUP_RPC_URL || 'https://soroban-testnet.stellar.org';
export const HORIZON_URL = 'https://horizon-testnet.stellar.org';
export const FRIENDBOT_URL = 'https://friendbot.stellar.org';
export const PASSPHRASE = Networks.TESTNET;
/** The contract for native XLM on testnet. */
export const NATIVE_XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

/** The most we offer per operation, in stroops. The network charges its going rate, normally 100. */
const MAX_INCLUSION_FEE = '10000';
/** How long a signed transaction stays valid, in seconds. */
const TX_LIFETIME = 60;

export const server = new Server(RPC_URL, { timeout: 15_000 });

/** Testnet cannot be reached. Show the message to the user as it is. */
export class TestnetDown extends Error {
  override name = 'TestnetDown';
}

/** The transaction reached a ledger and failed there, or never reached one. */
export class TransactionFailed extends Error {
  override name = 'TransactionFailed';
}

export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? ` (${error.cause.message || error.cause.name})` : '';
  return `${error.message || error.name}${cause}`;
}

/** Only for work that is safe to repeat. */
export async function withRetry<T>(what: string, work: () => Promise<T>, attempts = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= attempts) {
        throw new TestnetDown(
          `Stellar testnet did not answer (${what}, ${attempts} tries): ${describe(error)}. ` +
            'Check your connection and https://status.stellar.org, then run this again.',
        );
      }
      await sleep(1_000 * attempt);
    }
  }
}

/** Stops early, with a clear message, if testnet is down. */
export async function checkTestnet(): Promise<void> {
  const health = await withRetry('health check', () => server.getHealth(), 3);
  if (health.status !== 'healthy') throw new TestnetDown(`Stellar testnet reports "${health.status}".`);
}

/** The latest ledger's number and time. Contracts use this clock, not the one on this computer. */
export async function ledgerNow(): Promise<{ sequence: number; time: number }> {
  const ledger = await withRetry('latest ledger', () => server.getLatestLedger());
  return { sequence: ledger.sequence, time: Number(ledger.closeTime) };
}

export interface Sent<T> {
  result: T;
  hash: string;
  ledger: number;
  /** What the network charged, in stroops. */
  fee: bigint;
}

/** What to pass to a generated client so that it uses our connection. */
export function clientOptions(contractId: string, source?: string) {
  return {
    contractId,
    rpcUrl: RPC_URL,
    networkPassphrase: PASSPHRASE,
    server,
    ...(source ? { publicKey: source } : {}),
  };
}

export const callOptions = { fee: MAX_INCLUSION_FEE, timeoutInSeconds: TX_LIFETIME };

/** The contract answered with one of its own errors, such as `TooLate`. */
export class ContractRefused extends Error {
  override name = 'ContractRefused';
}

/** Generated clients wrap the answer of any function that can fail in a `Result`. */
type Answer<T> = T extends Result<infer Value> ? Value : T;

function answer<T>(what: string, value: T): Answer<T> {
  const wrapped = value as Partial<Result<Answer<T>>> | null | undefined;
  if (typeof wrapped?.isErr !== 'function') return value as Answer<T>;
  const result = value as Result<Answer<T>>;
  if (result.isErr()) throw new ContractRefused(`${what}: ${result.unwrapErr().message}`);
  return result.unwrap();
}

/** Reads through a simulation. Nothing is signed or sent, so no key is needed. */
export async function read<T>(
  what: string,
  build: () => Promise<AssembledTransaction<T>>,
): Promise<Answer<T>> {
  const call = await withRetry(what, build);
  return answer(what, call.result);
}

/** Simulates, signs and sends one contract call, then waits for its result. */
export async function send<T>(
  what: string,
  signer: Keypair,
  build: () => Promise<AssembledTransaction<T>>,
): Promise<Sent<Answer<T>>> {
  const call = await withRetry(what, build);
  // This throws if the contract refused the call. Better now than after paying a fee.
  answer(what, call.result);
  if (!call.built) throw new Error(`${what}: the transaction was not built`);
  const response = await submit(what, call.built, signer);
  if (!response.returnValue) throw new TransactionFailed(`${what}: no return value in ${response.txHash}`);
  return { ...receipt(response), result: answer(what, call.options.parseResultXdr(response.returnValue)) };
}

/** Sends an ordinary transaction made of `operations`. */
export async function sendOperations(
  what: string,
  signer: Keypair,
  operations: xdr.Operation[],
): Promise<Sent<undefined>> {
  const account = await withRetry(what, () => server.getAccount(signer.publicKey()));
  const builder = new TransactionBuilder(account, { fee: MAX_INCLUSION_FEE, networkPassphrase: PASSPHRASE });
  for (const operation of operations) builder.addOperation(operation);
  const tx = builder.setTimeout(TX_LIFETIME).build();
  return { ...receipt(await submit(what, tx, signer)), result: undefined };
}

/** Pays to keep ledger entries stored for at least `ledgers` more ledgers. Anyone may do this. */
export async function extendLife(
  what: string,
  signer: Keypair,
  keys: xdr.LedgerKey[],
  ledgers: number,
): Promise<Sent<undefined>> {
  const tx = await withRetry(what, async () => {
    const account = await server.getAccount(signer.publicKey());
    const draft = new TransactionBuilder(account, { fee: MAX_INCLUSION_FEE, networkPassphrase: PASSPHRASE })
      .addOperation(Operation.extendFootprintTtl({ extendTo: ledgers }))
      .setSorobanData(new SorobanDataBuilder().setReadOnly(keys).build())
      .setTimeout(TX_LIFETIME)
      .build();
    return server.prepareTransaction(draft);
  });
  return { ...receipt(await submit(what, tx, signer)), result: undefined };
}

function receipt(response: Api.GetSuccessfulTransactionResponse) {
  return {
    hash: response.txHash,
    ledger: response.ledger,
    fee: BigInt(response.resultXdr.feeCharged),
  };
}

/**
 * Sends one signed transaction and waits until it is final. After a lost connection it sends the very
 * same signed bytes again, which the network accepts at most once, so nothing can be bought twice.
 */
async function submit(
  what: string,
  tx: Transaction,
  signer: Keypair,
): Promise<Api.GetSuccessfulTransactionResponse> {
  tx.sign(signer);
  const hash = Buffer.from(tx.hash()).toString('hex');
  const sendOnce = () =>
    withRetry(what, async () => {
      const reply = await server.sendTransaction(tx);
      if (reply.status === 'TRY_AGAIN_LATER') throw new Error('the network is busy');
      return reply;
    });

  const reply = await sendOnce();
  if (reply.status === 'ERROR') {
    // A repeat of a transaction that already went through is also reported as an error.
    const known = await withRetry(what, () => server.getTransaction(hash));
    if (known.status === Api.GetTransactionStatus.NOT_FOUND) {
      throw new TransactionFailed(`${what}: the network rejected ${hash}: ${JSON.stringify(reply.errorResult)}`);
    }
  }

  // The transaction cannot get in once its lifetime is over, so by then the answer is final.
  const giveUpAt = Date.now() + (TX_LIFETIME + 30) * 1_000;
  for (let look = 1; Date.now() < giveUpAt; look++) {
    await sleep(1_000);
    const found = await withRetry(what, () => server.getTransaction(hash));
    if (found.status === Api.GetTransactionStatus.SUCCESS) return found;
    if (found.status === Api.GetTransactionStatus.FAILED) {
      throw new TransactionFailed(`${what}: ${hash} failed on-chain`);
    }
    if (look % 15 === 0) await sendOnce();
  }
  throw new TransactionFailed(`${what}: ${hash} did not reach a ledger in time`);
}

/** Asks friendbot for free testnet XLM. */
export async function fundFromFriendbot(address: string): Promise<void> {
  await withRetry('friendbot', async () => {
    const response = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(address)}`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (response.ok) return;
    // If an earlier try worked but its answer was lost, friendbot now says the account exists.
    const exists = await server.getAccount(address).then(() => true, () => false);
    if (!exists) throw new Error(`friendbot answered ${response.status}`);
  });
}
