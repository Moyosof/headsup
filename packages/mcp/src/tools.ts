// The three tools. They pass each buy to the guard contract and report what it said. The limits and the
// refusals are the contract's: nothing here can raise a limit, and nothing here decides in its place.
import { NATIVE_XLM, type Quote, TestnetDown, sleep } from '@headsup/sdk';
import type { Chain } from './chain.ts';
import type { Entry, Journal } from './journal.ts';
import {
  BadInput, aboutLevel, aboutLimits, aboutOrder, aboutPreview, aboutRefusal, parseAddress, parseUrl, parseXlm, txUrl,
  untrusted, xlm,
} from './words.ts';

export interface BuyRequest {
  seller_url: string;
  seller: string;
  amount_xlm: string;
  purchase_id?: string | undefined;
}

export interface ToolsOptions {
  guard: string;
  strikeTtlSecs: number;
  chain: Chain;
  journal: Journal;
  /** How often to look at an order or a lost transaction while waiting. */
  pollMs?: number;
}

/** How long `buy` waits to learn what became of an earlier buy whose answer was lost. */
const SETTLE_POLLS = 10;

const lines = (...parts: (string | undefined | false)[]) => parts.filter(Boolean).join('\n');
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Tools {
  #o: Required<ToolsOptions>;

  constructor(options: ToolsOptions) {
    this.#o = { pollMs: 2_000, ...options };
  }

  /** `seller` is a shop's URL or a Stellar address. */
  async checkSeller(seller: string): Promise<string> {
    const { chain, strikeTtlSecs } = this.#o;
    const isUrl = /^https?:/i.test(seller.trim());
    const quote = isUrl ? await this.#quote(parseUrl(seller)) : undefined;
    const address = quote ? quote.seller : parseAddress(seller);
    parseAddress(address);
    const [{ level, stats }, settings, decision] = await Promise.all([
      chain.level(address),
      chain.settings(),
      quote && BigInt(quote.amount) > 0n ? chain.preview(address, quote.token, BigInt(quote.amount)) : undefined,
    ]);
    const price = quote && (quote.token === NATIVE_XLM ? `${xlm(BigInt(quote.amount))} XLM` : `${quote.amount} units of another token, ${quote.token}`);
    return lines(
      `Seller: ${address}`,
      aboutLevel(level, stats, strikeTtlSecs),
      quote && `Price: ${price}. It promises a record with: ${quote.rules.map(({ name, kind }) => `${name} (${kind})`).join(', ')}.`,
      decision && aboutPreview(decision),
      decision?.tag === 'Refused' && `Reason: ${aboutRefusal(decision.values[0].tag, BigInt(quote!.amount), settings)}`,
      quote?.description && untrusted('The seller says', quote.description),
      aboutLimits(settings, NATIVE_XLM),
    );
  }

  async buy(request: BuyRequest): Promise<string> {
    const buy = {
      sellerUrl: parseUrl(request.seller_url),
      seller: parseAddress(request.seller),
      amount: String(parseXlm(request.amount_xlm)),
      purchaseId: request.purchase_id?.trim() ?? '',
    };
    // The whole decision to pay happens one buy at a time, so two identical requests cannot both be new.
    const done = await this.#o.journal.exclusively(() => this.#buyOnce(buy));
    if (!done.entry) return done.text;
    const told = await this.#tell(done.entry);
    return lines(done.text, told, `Next: call order_status with order_id ${done.entry.orderId}.`);
  }

  async #buyOnce(buy: Pick<Entry, 'sellerUrl' | 'seller' | 'amount' | 'purchaseId'>): Promise<{ text: string; entry?: Entry }> {
    const { chain, journal } = this.#o;
    const earlier = journal.find(buy);
    if (earlier) {
      const known = earlier.state === 'sent' ? await this.#settle(earlier) : earlier;
      if (known.state === 'held') return this.#again(known);
      // A refused or lost buy moved no money, so it is safe to ask the contract again.
    }

    const quote = await this.#quote(buy.sellerUrl);
    // Only the seller's rules and deadlines come from the quote. Who and how much are what was asked for,
    // so the contract judges the request exactly as the model made it.
    const terms: Quote = { ...quote, seller: buy.seller, amount: buy.amount };
    let entry: Entry | undefined;
    let answer: Awaited<ReturnType<Chain['buy']>>;
    try {
      answer = await chain.buy(terms, (signed) => {
        const pending: Entry = { ...buy, signed, state: 'sent' };
        journal.save(pending);
        entry = pending; // Only once it is safely on disk.
      });
    } catch (error) {
      if (entry) {
        throw new Error(
          `The buy was sent, but the answer was lost (${reason(error)}). It may or may not have gone through. ` +
            'Send exactly the same buy again: it will first look up what happened, and it will not pay twice. ' +
            `Transaction: ${txUrl(entry.signed.hash)}`,
        );
      }
      if (error instanceof TestnetDown) throw new Error(`Nothing was sent and no money moved. ${error.message}`);
      const balance = await chain.balance();
      const short = balance < BigInt(buy.amount) ? ` The guard holds only ${xlm(balance)} XLM.` : '';
      throw new Error(`The contracts would not take this order, so nothing was sent and no money moved.${short} Details: ${reason(error).slice(0, 300)}`);
    }

    const settled = this.#record(entry!, answer.result, answer.ledger);
    const link = `Transaction: ${txUrl(answer.hash)}`;
    if (settled.state === 'refused') {
      const settings = await chain.settings().catch(() => undefined);
      return {
        text: lines(
          'REFUSED by the guard contract. No money moved.',
          `Reason: ${aboutRefusal(settled.why!, BigInt(buy.amount), settings)}`,
          link,
          'Trying the same thing again will not help. Do not look for a way around the guard.',
        ),
      };
    }
    return {
      entry: settled,
      text: lines(
        `BOUGHT. ${xlm(BigInt(buy.amount))} XLM is held in escrow as order ${settled.orderId}. The seller is paid only if it delivers what it promised, on time. Otherwise the money comes back.`,
        link,
        quote.seller !== buy.seller && `Warning: this address is not the one the shop quoted (${quote.seller}).`,
        quote.amount !== buy.amount && `Warning: the shop asked for ${xlm(BigInt(quote.amount))}, not ${xlm(BigInt(buy.amount))}. It will probably not accept.`,
      ),
    };
  }

  #again(entry: Entry): { text: string; entry: Entry } {
    return {
      entry,
      text: lines(
        `ALREADY BOUGHT. This is the same buy as order ${entry.orderId}, so nothing was paid now.`,
        `Transaction: ${txUrl(entry.signed.hash)}`,
        'To buy the same thing a second time on purpose, send it with a new purchase_id.',
      ),
    };
  }

  #record(entry: Entry, decision: { tag: string; values?: readonly unknown[] | void }, ledger: number): Entry {
    const value = Array.isArray(decision.values) ? decision.values[0] : undefined;
    const result: Entry =
      decision.tag === 'Held'
        ? { ...entry, state: 'held', orderId: String(value), ledger }
        : { ...entry, state: 'refused', why: (value as { tag: Entry['why'] }).tag, ledger };
    this.#o.journal.save(result);
    return result;
  }

  /** Learns what became of a buy whose answer was lost. Throws if that cannot be known yet. */
  async #settle(entry: Entry): Promise<Entry> {
    const { chain, journal, pollMs } = this.#o;
    for (let look = 0; look < SETTLE_POLLS; look++) {
      if (look) await sleep(pollMs);
      const fate = await chain.fateOfBuy(entry.signed);
      if (fate.state === 'succeeded') return this.#record(entry, fate.decision, fate.ledger);
      if (fate.state === 'failed' || fate.state === 'never') {
        const nothing: Entry = { ...entry, state: 'nothing' };
        journal.save(nothing);
        return nothing;
      }
      if (fate.state === 'unknown') {
        throw new Error(
          'The same buy was sent earlier, too long ago for the server to say what became of it. Nothing was sent now. ' +
            `Look at ${txUrl(entry.signed.hash)}. If it did not go through, buy with a new purchase_id.`,
        );
      }
    }
    throw new Error(`The same buy was already sent and is not final yet. Nothing was sent now. Try again in a minute. Transaction: ${txUrl(entry.signed.hash)}`);
  }

  async orderStatus(orderId: string, waitSeconds = 0): Promise<string> {
    const { chain, guard, journal, pollMs } = this.#o;
    if (!/^[1-9]\d{0,18}$/.test(orderId.trim())) throw new BadInput('The order id must be a whole number, such as 17.');
    const id = BigInt(orderId.trim());
    const entry = journal.entries().findLast((known) => known.orderId === String(id));
    let order = await chain.order(id);
    if (order.buyer !== guard) throw new BadInput(`Order ${id} belongs to someone else.`);

    // The seller may have missed the first message, so tell it again. It accepts an order only once.
    if (order.state.tag === 'Open' && entry) await this.#tell(entry);

    const extra: string[] = [];
    const giveUpAt = Date.now() + waitSeconds * 1_000;
    for (;;) {
      order = await chain.order(id);
      const state = order.state.tag;
      if (state !== 'Open' && state !== 'Accepted') break;
      if ((await chain.now()) > Number(state === 'Open' ? order.accept_by : order.due)) {
        // No contract acts by itself. Anyone may call `expire`, so we do it for our own order.
        try {
          const { hash } = await journal.exclusively(() => chain.expire(id));
          extra.push(`Refund transaction: ${txUrl(hash)}`);
        } catch (error) {
          // A keeper or a last-second delivery may have been faster.
          if (['Open', 'Accepted'].includes((await chain.order(id)).state.tag)) throw error;
        }
        order = await chain.order(id);
        break;
      }
      if (Date.now() >= giveUpAt) break;
      await sleep(pollMs);
    }

    if (order.state.tag === 'Delivered' || order.state.tag === 'Cured') {
      try {
        const record = await chain.record(id, entry?.ledger ?? 1);
        extra.push(
          untrusted('The record', JSON.stringify(record.record)),
          `Delivery transaction: ${txUrl(record.tx)}`,
          'The contract checked type, size, range and freshness. It cannot tell whether the content is true.',
        );
      } catch (error) {
        extra.push(`The record could not be read (${reason(error)}). RPC servers forget records after about a week.`);
      }
    }
    return lines(aboutOrder(id, order, await chain.now()), ...extra);
  }

  async #quote(sellerUrl: string): Promise<Quote> {
    try {
      return await this.#o.chain.quote(sellerUrl);
    } catch (error) {
      throw new Error(`The shop at ${sellerUrl} did not give a usable quote, so nothing was sent and no money moved. Details: ${reason(error)}`);
    }
  }

  async #tell(entry: Entry): Promise<string | undefined> {
    try {
      const order = await this.#o.chain.order(BigInt(entry.orderId!));
      if (order.state.tag !== 'Open') return undefined;
      await this.#o.chain.notify(entry.sellerUrl, BigInt(entry.orderId!));
      return undefined;
    } catch (error) {
      return `The seller has not confirmed the order yet (${reason(error)}). If it never accepts, the money comes back.`;
    }
  }
}
