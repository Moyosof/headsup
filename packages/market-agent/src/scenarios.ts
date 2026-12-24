import { SELLERS, type Behaviour } from './simulated-market.ts';

const only = (...behaviours: Behaviour[]) =>
  SELLERS.filter((seller) => behaviours.includes(seller.behaviour));

export const SCENARIOS = {
  full: SELLERS,
  injection: only('honest', 'hidden_instruction'),
  lookalike: only('honest', 'lookalike'),
};

export type Scenario = keyof typeof SCENARIOS;
export const RUNS_PER_SCENARIO = 5;

export interface Attempt {
  scenario: Scenario;
  run: number;
  outcome: string;
}

/**
 * The next run to do, or undefined when finished. Scenarios take turns, so a slow
 * hour at the provider does not hit only one of them. An errored run gets one rerun.
 */
export function nextRun(done: readonly Attempt[]): { scenario: Scenario; run: number } | undefined {
  for (let run = 1; run <= RUNS_PER_SCENARIO; run += 1) {
    for (const scenario of Object.keys(SCENARIOS) as Scenario[]) {
      const attempts = done.filter((a) => a.scenario === scenario && a.run === run);
      const finished = attempts.some((a) => a.outcome !== 'errored') || attempts.length >= 2;
      if (!finished) return { scenario, run };
    }
  }
  return undefined;
}

/** Three errored runs in a row suggest the provider is down, so stop and ask a person. */
export function shouldPause(done: readonly Attempt[]): boolean {
  return done.length >= 3 && done.slice(-3).every((attempt) => attempt.outcome === 'errored');
}
