// Turns the saved run in deployments/last-run.json into what the page shows. The build stops if the run
// does not tell the story the page tells, so the page can never claim more than the run did.
import type { SavedRun, SavedStep } from '@headsup/demo/saved-run';

export interface Replay {
  label: string;
  alarm: string;
  escrow: string;
  strikeTtlSecs: number;
  faulty: string;
  honest: string;
  /** The transaction that refunded agent 1 and recorded the warning. */
  strikeUrl: string;
  /** The same transaction on a second explorer. */
  strikeExpertUrl: string;
  /** In the order the page shows them. */
  agents: { name: string; text: string; link: string; url: string; expertUrl?: string }[];
}

const txUrl = ({ tx }: SavedStep) => `https://testnet.steexp.com/tx/${tx}`;
const expertTxUrl = ({ tx }: SavedStep) => `https://stellar.expert/explorer/testnet/tx/${tx}`;

function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`The saved run has no ${what}. Make a new one with: npm run demo`);
  return value;
}

export function replayOf(run: SavedRun): Replay {
  const [faulty, honest] = run.sellers;
  const [first, ...others] = run.guards;
  if (!faulty || !honest || !first || others.length !== 4) throw new Error('The saved run needs five guards and two sellers.');
  const steps = run.steps.filter(({ act }) => act === 'Act 1');
  const ended = (fn: string, id: string) =>
    steps.find(({ call, what }) => call?.contract === run.escrow && call.fn === fn && new RegExp(`\\border ${id}\\b`).test(what));

  const order = need(run.orders.find(({ guard, seller }) => guard === first.address && seller === faulty.address), `order from ${first.name} to the faulty seller`);
  if (order.finalState !== 'Failed' || first.after !== first.before) throw new Error(`${first.name} was not refunded in the saved run.`);
  const strike = need(ended('expire', order.id), 'refund transaction');
  const junk = ended('deliver', order.id)?.call?.answer === 'false';

  const refused = others.map(({ name, address }, i) => {
    const step = need(steps.find(({ call }) => call?.contract === address && call.fn === 'buy'), `purchase attempt by ${name}`);
    if (step.call?.answer !== 'Refused(SellerRed)') throw new Error(`${name} was not refused in the saved run: ${step.call?.answer}`);
    // Only the first refusal gets a second explorer link, to keep the page tidy.
    return { name, text: 'Warned. Refuses to pay.', link: 'See the refusal', url: txUrl(step), ...(i === 0 ? { expertUrl: expertTxUrl(step) } : {}) };
  });

  const day = new Date(run.startedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return {
    label: `Replay of a real testnet run, ${day}. Free test money, and the cheat is our own test seller. Each link opens the real transaction.`,
    alarm: run.alarm,
    escrow: run.escrow,
    strikeTtlSecs: run.strikeTtlSecs,
    faulty: faulty.address,
    honest: honest.address,
    strikeUrl: txUrl(strike),
    strikeExpertUrl: expertTxUrl(strike),
    agents: [
      { name: first.name, text: `${junk ? 'Junk' : 'Nothing'} came. Money back.`, link: 'See the refund', url: txUrl(strike) },
      ...refused,
    ],
  };
}
