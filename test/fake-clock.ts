/** A clock the test moves by hand: time only passes when a test says so, never on a real wait. */

import type { Clock } from "../instagram";

export type FakeClock = {
  clock: Clock;
  /** Moves time forward, letting `settle` finish after. Nothing is scheduled: the plugin has no timer. */
  advance(ms: number, settle: () => Promise<void>): Promise<void>;
};

export function fakeClock(start = 1_791_720_100_000): FakeClock {
  let now = start;
  return {
    clock: { now: () => now },
    async advance(ms, settle) {
      now += ms;
      await settle();
    },
  };
}
