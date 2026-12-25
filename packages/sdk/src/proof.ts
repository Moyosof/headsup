// Proof of what a contract call answered and which events it published, for long after the fact.
//
// RPC servers forget transactions after about a week. Horizon keeps each transaction's result, and that
// result holds the SHA-256 hash of the call's return value and contract events. So we save those bytes
// when the call is made. Anyone can later check them against the network's own hash, and one changed
// byte would not match.
import { createHash } from 'node:crypto';
import { Address, TransactionBuilder, scValToNative, xdr } from '@stellar/stellar-sdk';
import { HORIZON_URL, PASSPHRASE, sleep, withRetry } from './network.ts';

/** What Horizon keeps about a transaction, as far as we use it. */
export interface RecordedTransaction {
  hash: string;
  successful: boolean;
  ledger: number;
  created_at: string;
  fee_charged: string;
  fee_account: string;
  envelope_xdr: string;
  result_xdr: string;
}

export interface ContractEvent {
  contract: string;
  name: string;
  /** The topics after the name. */
  topics: unknown[];
  data: unknown;
}

export interface ProvenCall {
  contract: string;
  fn: string;
  answer: unknown;
  events: ContractEvent[];
}

/** The bytes to save, in base64. */
export function proofOf(returnValue: xdr.ScVal, events: xdr.ContractEvent[]): string {
  return new xdr.InvokeHostFunctionSuccessPreImage({ returnValue, events }).toXdr('base64');
}

/** Looks a transaction up in Horizon. A new one can take a few seconds to appear there. */
export async function recordedTransaction(tx: string): Promise<RecordedTransaction | undefined> {
  for (let look = 1; ; look++) {
    const found = await withRetry('recorded transaction', async () => {
      const response = await fetch(`${HORIZON_URL}/transactions/${tx}`, { signal: AbortSignal.timeout(20_000) });
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error(`Horizon answered ${response.status}`);
      return (await response.json()) as RecordedTransaction;
    });
    if (found || look === 3) return found;
    await sleep(2_000);
  }
}

/**
 * What a recorded contract call did, read from its saved proof. Throws unless the envelope belongs to
 * this transaction and the proof matches the hash in the network's result.
 */
export function openProof(recorded: RecordedTransaction, proof: string): ProvenCall {
  const tx = TransactionBuilder.fromXDR(recorded.envelope_xdr, PASSPHRASE);
  if (Buffer.from(tx.hash()).toString('hex') !== recorded.hash) throw new Error('the envelope is of another transaction');

  const bytes = Buffer.from(proof, 'base64');
  if (createHash('sha256').update(bytes).digest('hex') !== resultHash(recorded.result_xdr)) {
    throw new Error("the saved proof does not match the network's hash");
  }

  const envelope = xdr.TransactionEnvelope.fromXdr(recorded.envelope_xdr, 'base64');
  const body = envelope.type === 'envelopeTypeTx' ? envelope.v1.tx.operations[0]?.body : undefined;
  if (body?.type !== 'invokeHostFunction' || body.invokeHostFunctionOp.hostFunction.type !== 'hostFunctionTypeInvokeContract') {
    throw new Error('this is not a contract call');
  }
  const { contractAddress, functionName } = body.invokeHostFunctionOp.hostFunction.invokeContract;
  const { returnValue, events } = xdr.InvokeHostFunctionSuccessPreImage.fromXdr(bytes);
  return {
    contract: Address.fromScAddress(contractAddress).toString(),
    fn: String(functionName),
    answer: scValToNative(returnValue),
    events: events.map(readEvent),
  };
}

/** The hash that the network stored for a successful contract call. */
function resultHash(resultXdr: string): string | undefined {
  const { result } = xdr.TransactionResult.fromXdr(resultXdr, 'base64');
  const operation = result.type === 'txSuccess' ? result.results[0] : undefined;
  if (operation?.type !== 'opInner' || operation.tr.type !== 'invokeHostFunction') return undefined;
  const outcome = operation.tr.invokeHostFunctionResult;
  return outcome.type === 'invokeHostFunctionSuccess' ? Buffer.from(outcome.success.value).toString('hex') : undefined;
}

function readEvent({ contractId, body }: xdr.ContractEvent): ContractEvent {
  const [name, ...topics] = body.v0.topics.map((topic) => scValToNative(topic) as unknown);
  return {
    contract: contractId ? Address.contract(contractId.value).toString() : '',
    name: String(name),
    topics,
    data: scValToNative(body.v0.data),
  };
}
