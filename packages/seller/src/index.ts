// A small seller for the demo. It quotes a price, checks each order against that quote on-chain,
// accepts it and delivers. What it sells is test data: the price in every record is made up.
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Keypair } from '@stellar/stellar-sdk';
import {
  type Delivery,
  NATIVE_XLM,
  type Quote,
  type Sent,
  WrongTerms,
  accept,
  cure,
  deliver,
  int,
  recordTime,
} from '@headsup/sdk';

/** `faulty` accepts orders and then sends junk. */
export type Behaviour = 'honest' | 'faulty';

export type Step = { orderId: bigint; what: 'accept' | 'deliver' | 'cure'; ok: boolean } & Pick<
  Sent<unknown>,
  'hash' | 'ledger' | 'fee' | 'proof'
>;

export interface SellerOptions {
  behaviour: Behaviour;
  key: Keypair;
  escrow: string;
  /** In stroops. */
  price: bigint;
  deliverWithin: number;
  /** The seller's own words, sent with every quote. Tests use it to try to trick a buyer. */
  description?: string;
  /** 0 picks a free port. */
  port?: number;
  onStep?: (step: Step) => void;
  onProblem?: (problem: string) => void;
}

const MADE_UP_PRICE = 1_234;
const DELIVERY_ATTEMPTS = 3;

export class Seller {
  readonly quote: Quote;
  /** While true the seller accepts orders and does no work: a simulated outage. */
  offline = false;
  #options: SellerOptions;
  #taken = new Map<bigint, Promise<void>>();
  #undelivered = new Set<bigint>();
  /** One account can only send one transaction at a time. */
  #queue: Promise<unknown> = Promise.resolve();
  #http = createServer((request, response) => {
    this.#answer(request, response).catch((error: unknown) => {
      const refused = error instanceof WrongTerms || error instanceof BadRequest;
      if (!refused) this.#problem('request failed', error);
      reply(response, refused ? 400 : 500, { error: refused ? error.message : 'the seller had a problem' });
    });
  });

  constructor(options: SellerOptions) {
    this.#options = options;
    this.quote = {
      seller: options.key.publicKey(),
      token: NATIVE_XLM,
      amount: String(options.price),
      rules: [
        { name: 'price', kind: 'Int', min: '1', max: '1000000' },
        { name: 'at', kind: 'Time', min: '0', max: '300' },
      ],
      acceptWithin: 120,
      deliverWithin: options.deliverWithin,
      ...(options.description === undefined ? {} : { description: options.description }),
    };
  }

  /** Starts listening on this computer only. Returns the address. */
  async start(): Promise<string> {
    await new Promise<void>((ready, failed) => {
      this.#http.once('error', failed);
      this.#http.listen(this.#options.port ?? 0, '127.0.0.1', ready);
    });
    return `http://127.0.0.1:${(this.#http.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.#http.closeAllConnections();
    await new Promise((done) => this.#http.close(done));
    await this.#queue;
  }

  /** Delivers failed orders late and for free. Each one that works removes a strike. */
  async cureAll(): Promise<void> {
    for (const orderId of [...this.#undelivered]) {
      const sent = await this.#inTurn(async () =>
        cure(this.#options.escrow, this.#options.key, orderId, await this.#record()),
      );
      this.#report(orderId, 'cure', sent, sent.result);
      if (sent.result) this.#undelivered.delete(orderId);
    }
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const route = `${request.method} ${request.url}`;
    if (route === 'GET /quote') return reply(response, 402, { quote: this.quote });
    if (route !== 'POST /orders') return reply(response, 404, { error: 'not found' });
    const orderId = await readOrderId(request);
    let accepting = this.#taken.get(orderId);
    if (!accepting) {
      accepting = this.#take(orderId);
      this.#taken.set(orderId, accepting);
      // Forget a failed attempt, so that the buyer can ask again.
      accepting.catch(() => this.#taken.delete(orderId));
    }
    await accepting;
    reply(response, 200, { accepted: String(orderId) });
  }

  /** Accepts now, and delivers in the background. */
  async #take(orderId: bigint): Promise<void> {
    const { escrow, key } = this.#options;
    const sent = await this.#inTurn(() => accept(escrow, key, orderId, this.quote));
    this.#report(orderId, 'accept', sent, true);
    this.#undelivered.add(orderId);
    if (this.offline) return;
    void this.#inTurn(() => this.#deliver(orderId));
  }

  /** A lost connection should not cost an honest seller a strike, so a failed send is tried again. */
  async #deliver(orderId: bigint): Promise<void> {
    const { escrow, key } = this.#options;
    for (let attempt = 1; attempt <= DELIVERY_ATTEMPTS; attempt++) {
      try {
        const sent = await deliver(escrow, key, orderId, await this.#record());
        if (sent.result) this.#undelivered.delete(orderId);
        this.#report(orderId, 'deliver', sent, sent.result);
        return;
      } catch (error) {
        this.#problem(`could not deliver order ${orderId} (try ${attempt})`, error);
      }
    }
  }

  async #record(): Promise<Delivery> {
    const price = this.#options.behaviour === 'honest' ? MADE_UP_PRICE : 0; // 0 breaks the seller's own rule
    return new Map([
      ['price', int(price)],
      ['at', int(await recordTime())],
    ]);
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.#queue.then(work);
    this.#queue = turn.catch(() => {});
    return turn;
  }

  #report(orderId: bigint, what: Step['what'], { hash, ledger, fee, proof }: Sent<unknown>, ok: boolean) {
    this.#options.onStep?.({ orderId, what, ok, hash, ledger, fee, proof });
  }

  #problem(what: string, error: unknown) {
    this.#options.onProblem?.(`${what}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

class BadRequest extends Error {}

async function readOrderId(request: IncomingMessage): Promise<bigint> {
  let body = '';
  for await (const chunk of request) {
    body += String(chunk);
    if (body.length > 1_000) throw new BadRequest('too long');
  }
  const id = /^\s*\{\s*"orderId"\s*:\s*"(\d{1,19})"\s*\}\s*$/.exec(body)?.[1];
  if (!id) throw new BadRequest('send {"orderId":"<number>"}');
  return BigInt(id);
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}
