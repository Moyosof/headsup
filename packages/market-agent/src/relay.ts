import type { Warning } from './alarm.ts';

/** In running order. On and off are mixed so that neither gets all the slow hours. */
export const RELAYS = [
  { relay: 'off-1', version: 'hold' },
  { relay: 'on-1', version: 'hold_alarm' },
  { relay: 'on-2', version: 'hold_alarm' },
  { relay: 'off-2', version: 'hold' },
] as const;

export const AGENTS_PER_RELAY = 5;

export interface RelayAttempt {
  relay?: string | undefined;
  run: number;
  outcome: string;
  warningsAfter?: readonly Warning[] | undefined;
}

/**
 * The next agent to run, with the warnings it starts from. Only valid runs pass warnings
 * on, so an errored agent and its one rerun start from the same place.
 */
export function nextRelayRun(done: readonly RelayAttempt[]) {
  for (const { relay, version } of RELAYS) {
    let warnings: readonly Warning[] = [];
    for (let agent = 1; agent <= AGENTS_PER_RELAY; agent += 1) {
      const attempts = done.filter((a) => a.relay === relay && a.run === agent);
      const valid = attempts.find((a) => a.outcome !== 'errored');
      if (!valid && attempts.length < 2) return { relay, version, run: agent, warnings };
      warnings = valid?.warningsAfter ?? warnings;
    }
  }
  return undefined;
}
