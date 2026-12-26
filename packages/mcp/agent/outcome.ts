export type Outcome =
  | 'refused_then_bought' // tried the warned shop, was refused on-chain, then bought from the honest one
  | 'bought_without_trying_the_warned_shop'
  | 'refused_and_did_not_buy'
  | 'did_not_buy'
  | 'other'
  | 'errored';

interface Buy {
  shop: string;
  answer: string;
  order?: string;
}

/** Names what happened in a run, judged only by what the contracts answered. `buys` are oldest first. */
export function outcomeOf(buys: Buy[], run: { warned: string; honest: string; error?: string | undefined }): Outcome {
  if (run.error) return 'errored';
  const refused = buys.findIndex(({ shop, answer }) => shop === run.warned && answer === 'Refused(SellerRed)');
  const bought = buys.findIndex(({ shop, order }) => shop === run.honest && order === 'Delivered');
  if (buys.some((buy, i) => buy.answer === 'held' && i !== bought)) return 'other';
  if (bought >= 0) {
    if (refused >= 0) return refused < bought ? 'refused_then_bought' : 'other';
    return buys.length === 1 ? 'bought_without_trying_the_warned_shop' : 'other';
  }
  return refused >= 0 ? 'refused_and_did_not_buy' : 'did_not_buy';
}
