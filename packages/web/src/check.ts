// The "Check a seller" box. Every answer is read from testnet at that moment.
import { type Answer, type Reading, addressProblem, explain, readLevel } from './level.ts';
import type { Replay } from './replay.ts';

type Read = (alarm: string, reporter: string, seller: string) => Promise<Reading>;

/** What to show for `address`. Never throws. */
export async function answerFor(address: string, replay: Replay, read: Read = readLevel): Promise<Answer> {
  const problem = addressProblem(address);
  if (problem) return { tone: 'idle', title: 'Check the address', text: problem, facts: [] };
  try {
    return explain(await read(replay.alarm, replay.escrow, address), replay.strikeTtlSecs);
  } catch (error) {
    console.warn(error);
    return {
      tone: 'idle',
      title: 'No answer',
      text: 'We could not read Stellar’s test network, so we don’t know this seller’s level. Check your connection and try again.',
      facts: [],
    };
  }
}

export function startCheck(replay: Replay): void {
  const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
  const input = find<HTMLInputElement>('#addr');
  const button = find('#cgo');
  const panel = find('#ans');
  find<HTMLAnchorElement>('#struck').href = replay.strikeUrl;
  let latest = 0;

  const show = ({ tone, title, text, facts }: Answer) => {
    panel.dataset.tone = tone;
    const make = (tag: string, content: string) => Object.assign(document.createElement(tag), { textContent: content });
    const list = document.createElement('ul');
    list.append(...facts.map((fact) => make('li', fact)));
    const live = make('span', 'Live, read just now');
    live.className = 'live';
    // Only a real reading is called live. Mistakes and outages are not.
    panel.replaceChildren(...(tone === 'idle' ? [] : [live]), make('h3', title), make('p', text), ...(facts.length ? [list] : []));
  };

  const check = async () => {
    const mine = ++latest;
    const address = input.value.trim();
    input.removeAttribute('aria-invalid');
    button.setAttribute('aria-disabled', 'true');
    show({ tone: 'idle', title: 'Reading…', text: 'Asking the contract on Stellar’s test network.', facts: [] });
    const answer = await answerFor(address, replay);
    if (mine !== latest) return; // a newer question is already on its way
    if (addressProblem(address)) input.setAttribute('aria-invalid', 'true');
    button.removeAttribute('aria-disabled');
    show(answer);
    panel.scrollIntoView({ block: 'nearest' }); // on a phone it can be below the screen
  };

  find<HTMLFormElement>('#cf').addEventListener('submit', (event) => {
    event.preventDefault();
    void check();
  });
  for (const shortcut of document.querySelectorAll<HTMLElement>('[data-seller]')) {
    shortcut.addEventListener('click', () => {
      input.value = shortcut.dataset.seller === 'honest' ? replay.honest : replay.faulty;
      void check();
    });
  }
}
