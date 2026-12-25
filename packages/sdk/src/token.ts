// Reading and moving a token through its own contract. This works the same way for ordinary accounts
// and for guards, which are contracts.
import { Address, type Keypair, nativeToScVal, scValToNative } from '@stellar/stellar-sdk';
import { AssembledTransaction } from '@stellar/stellar-sdk/contract';
import { type Sent, callOptions, clientOptions, read, send } from './network.ts';

const address = (value: string) => new Address(value).toScVal();

export function balanceOf(token: string, holder: string): Promise<bigint> {
  return read('balance', () =>
    AssembledTransaction.build<bigint>({
      ...clientOptions(token),
      method: 'balance',
      args: [address(holder)],
      parseResultXdr: (value) => BigInt(scValToNative(value) as bigint),
    }),
  );
}

export function transfer(token: string, from: Keypair, to: string, amount: bigint): Promise<Sent<null>> {
  return send('transfer', from, () =>
    AssembledTransaction.build<null>({
      ...clientOptions(token, from.publicKey()),
      ...callOptions,
      method: 'transfer',
      args: [address(from.publicKey()), address(to), nativeToScVal(amount, { type: 'i128' })],
      parseResultXdr: () => null,
    }),
  );
}
