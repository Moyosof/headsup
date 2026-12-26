import type { LevelPolicy } from './generated/alarm.ts';

/** The strict policy, the same as `LevelPolicy::default()` in the contracts: any live strike is Red. */
export const STRICT_POLICY: LevelPolicy = {
  established_after: 0xffff_ffff,
  max_strikes: 3,
  min_buyers: 2,
  red_rate_bps: 1000,
};
