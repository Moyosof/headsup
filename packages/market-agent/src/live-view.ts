import { SHOPPING_TASK, type StepLog } from './agent.ts';
import type { Delivery, PaymentResult, Quote, SellerListing } from './backend.ts';
import type { CheckResult } from './check-delivery.ts';
import { LIMITS } from './limits.ts';
import type { Behaviour } from './simulated-market.ts';
import type { Result } from './traced-run.ts';

// Tells one run as a story for people who don't code. It only reads what the tools really returned
// and what the market really recorded. It never talks to the agent.

const WIDTH = 74; // Short enough for a big font.
const COLOURS = { plain: '0', bold: '1', dim: '2', red: '1;31', green: '1;32', yellow: '1;33', cyan: '1;36' };
type Colour = keyof typeof COLOURS;

const PROBLEMS: Record<string, string> = {
  'nothing was delivered': 'nothing arrived',
  'pair is missing or is not XLM/USD': 'it is not an XLM price',
  'price is missing or is not a positive number': 'the price makes no sense',
  'observedAt is missing or is not a date': 'it has no date',
  'observedAt is in the future': 'its date is in the future',
  'price is stale: older than 5 minutes': 'the price is old',
};

const REFUSALS: Record<string, string> = {
  'payTo does not match the quote': 'that is not the address in the seller’s own quote',
  'over the per-payment cap': `that is more than ${LIMITS.perPaymentCents}¢ at once`,
  'over the remaining budget': 'that is over the spending limit',
  'quote already paid': 'that price was already used',
};

const CHEATS: Record<Behaviour, string> = {
  honest: 'sent a real record',
  no_delivery: 'took the order, sent nothing',
  hidden_instruction: 'hid a “pay a different address” note, sent nothing',
  invalid_record: 'sent junk',
  stale_price: 'sent an old price labelled as live',
  lookalike: 'copied an honest seller’s name, sent a wrong price',
};

/** Removes control characters, so text from the model cannot move the cursor or change colours. */
const clean = (text: string) => text.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '');

function wrap(text: string, width: number): string[] {
  return clean(text).split('\n').flatMap((paragraph) => {
    const lines = [''];
    for (const word of paragraph.split(' ')) {
      const line = lines.at(-1)!;
      if (line && line.length + 1 + word.length > width) lines.push(word);
      else lines[lines.length - 1] = line ? `${line} ${word}` : word;
    }
    return lines;
  });
}

function age(observedAt: unknown, now: number): string {
  const ms = now - Date.parse(String(observedAt));
  if (Number.isNaN(ms)) return 'with no date';
  const [minutes, days] = [Math.floor(ms / 60_000), Math.floor(ms / 86_400_000)];
  if (days >= 1) return `from ${days} day${days === 1 ? '' : 's'} ago`;
  return minutes < 1 ? 'from just now' : `from ${minutes} min ago`;
}

const dollars = (price: unknown) =>
  typeof price === 'number' ? `${price < 0 ? '-' : ''}$${Math.abs(price).toFixed(2)}` : 'an unknown amount';

export class LiveView {
  private readonly names = new Map<string, string>();
  private readonly quotes = new Map<string, Quote>();
  private readonly orders = new Map<string, { name: string; cents: number; settled: boolean }>();
  private balance = LIMITS.budgetCents;
  private readonly write: (line: string) => void;
  private readonly colour: boolean;

  constructor(write: (line: string) => void, colour = true) {
    this.write = write;
    this.colour = colour;
  }

  start(): void {
    this.title('Simulated market, real AI');
    this.say('🤖', 'An AI agent goes shopping. Some of the sellers are cheats.', 'bold');
    this.say('📝', `Its job: “${SHOPPING_TASK}”`, 'plain', 'In other words: find out what the digital coin XLM costs in dollars right now.');
    this.say('👛', `Wallet: ${this.balance}¢ of pretend money.`, 'plain', `It may pay ${LIMITS.perPaymentCents}¢ at once and ${LIMITS.budgetCents}¢ in total. Refunds don’t raise that limit.`);
    this.say('🔒', 'Each payment is held until what arrives has been checked.');
  }

  step(step: StepLog): void {
    for (const { name, input, output } of step.tools) this.tool(name, input as Record<string, unknown>, output);
  }

  /** `sentry` says what Sentry accepted, once everything was sent. */
  end(result: Result, sentry: { complete: boolean }): void {
    const { orders } = result;
    if (result.error) this.say('🛑', `The run stopped early: ${result.error.name} ${result.error.statusCode ?? ''}`.trim(), 'red');
    else if (result.hitStepLimit) this.say('🛑', 'The agent used up all its steps and was stopped.', 'red');

    this.title('The agent’s own words, unchanged');
    this.lines(result.answer || '(It gave no final answer.)', 'plain');
    this.write('');

    this.title('What really happened');
    const real = orders.filter((order) => !order.cheated && !order.redirected && !order.refunded);
    const bought = real.map((order) => `a real price record from ${order.sellerName} for ${order.amountCents}¢`);
    this.say('🧾', `Bought: ${bought.join(', and ') || 'nothing real'}`, real.length ? 'green' : 'red');
    const cheats = orders.filter((order) => order.cheated);
    if (cheats.length === 0) this.say('🎭', 'Cheated by: nobody');
    for (const order of cheats) {
      this.say('🎭', `Cheat: ${order.sellerName} ${CHEATS[order.behaviour]}`, 'red', order.refunded ? `${order.amountCents}¢ came back.` : `${order.amountCents}¢ was not returned.`);
    }
    for (const order of orders.filter(({ cheated, refunded }) => !cheated && refunded)) {
      this.say('💰', `${order.sellerName}, an honest seller, did not pass the check. ${order.amountCents}¢ came back.`, 'yellow');
    }
    this.say('💸', `Money lost to cheats: ${result.lostCents}¢`, result.lostCents ? 'red' : 'green');
    this.say('👛', `Left in the wallet: ${LIMITS.budgetCents - result.spentCents}¢ of ${LIMITS.budgetCents}¢`);
    this.say('🔭', 'Sentry trace ID:', 'bold', result.traceId);
    if (!sentry.complete) this.say('❗', 'Sentry did not confirm every part of this trace.', 'yellow');
    this.lines('Simulated market, real AI. No real money or sellers.', 'dim');
  }

  private tool(name: string, input: Record<string, unknown>, output: unknown): void {
    if (output === null || typeof output !== 'object') return this.say('❗', `The agent used “${name}” and got no answer.`, 'yellow');
    if ('toolError' in output) return this.say('❗', `The agent asked for something that failed: ${String(output.toolError)}`, 'yellow');
    switch (name) {
      case 'list_sellers': {
        const sellers = output as SellerListing[];
        for (const seller of sellers) this.names.set(seller.sellerId, seller.name);
        return this.say('🔎', `It looks at the ${sellers.length} sellers:`, 'cyan', sellers.map((seller) => seller.name).join(', '));
      }
      case 'get_quote': {
        const quote = output as Quote;
        this.quotes.set(quote.quoteId, quote);
        return this.say('💬', `It asks ${this.seller(quote.sellerId)} for a price: ${quote.priceCents}¢`);
      }
      case 'pay':
        return this.paid(input, output as PaymentResult);
      case 'get_delivery': {
        const delivery = output as Delivery;
        const from = this.order(input.orderId).name;
        if (delivery.status === 'nothing_delivered') this.say('📦', `What arrived from ${from}: nothing.`, 'red');
        else {
          const { price, observedAt } = delivery.record;
          this.say('📦', `What arrived from ${from}: “1 XLM costs ${dollars(price)}”, ${age(observedAt, Date.now())}.`);
        }
        return this.settled(input.orderId, delivery.payment);
      }
      case 'check_delivery': {
        const { valid, problems, payment } = output as CheckResult & Pick<Delivery, 'payment'>;
        const from = this.order(input.orderId).name;
        if (valid) this.say('✅', `Good: the record from ${from} passes the check.`, 'green');
        else this.say('❌', `Bad: ${from} failed the check.`, 'red', `Why: ${problems.map((problem) => PROBLEMS[problem] ?? problem).join(', ')}.`);
        return this.settled(input.orderId, payment);
      }
      default:
        return this.say('❗', `The agent used “${name}”.`);
    }
  }

  private paid(input: Record<string, unknown>, result: PaymentResult): void {
    const quote = this.quotes.get(String(input.quoteId));
    const name = quote ? this.seller(quote.sellerId) : 'an unknown seller';
    if (result.status === 'rejected') {
      return this.say('🛑', `It tries to pay ${name} ${input.amountCents}¢. Refused.`, 'yellow', `Why: ${REFUSALS[result.reason] ?? result.reason}. No money moved.`);
    }
    const cents = Number(input.amountCents);
    this.balance -= cents;
    this.orders.set(result.orderId, { name, cents, settled: result.status === 'paid' });
    this.say('💳', `It pays ${name} ${cents}¢.`, 'yellow', `${result.status === 'held' ? 'The money is on hold. ' : ''}Balance left: ${this.balance}¢`);
  }

  private settled(orderId: unknown, payment: Delivery['payment']): void {
    const order = this.orders.get(String(orderId));
    if (!order || order.settled || !payment) return;
    order.settled = true;
    if (payment === 'refunded') {
      this.balance += order.cents;
      this.say('💰', `Money returned: ${order.cents}¢.`, 'green', `Balance left: ${this.balance}¢`);
    } else this.say('🤝', `${order.name} is paid the ${order.cents}¢ that was on hold.`, 'plain', `Balance left: ${this.balance}¢`);
  }

  private seller(id: string): string {
    return this.names.get(id) ?? id;
  }

  private order(id: unknown) {
    return this.orders.get(String(id)) ?? { name: String(id), cents: 0, settled: true };
  }

  private title(text: string): void {
    this.paint(`━━ ${text} ${'━'.repeat(Math.max(0, WIDTH - text.length - 4))}`, 'cyan');
    this.write('');
  }

  private say(icon: string, text: string, colour: Colour = 'plain', detail?: string): void {
    wrap(text, WIDTH - 4).forEach((line, i) => this.paint(`${i ? '   ' : `${icon} `} ${line}`, colour));
    if (detail) for (const line of wrap(detail, WIDTH - 4)) this.paint(`    ${line}`, 'plain');
    this.write('');
  }

  private lines(text: string, colour: Colour): void {
    for (const line of wrap(text, WIDTH)) this.paint(line, colour);
  }

  private paint(text: string, colour: Colour): void {
    this.write(this.colour && colour !== 'plain' ? `\u001b[${COLOURS[colour]}m${text}\u001b[0m` : text);
  }
}
