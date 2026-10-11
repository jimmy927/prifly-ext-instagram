/** A clock the test moves by hand: timers fire as time is advanced, never on a real wait. */

import type { Clock } from "../instagram";

export type FakeClock = {
  clock: Clock;
  /** Moves time forward, firing every timer that falls due, letting `settle` finish after each. */
  advance(ms: number, settle: () => Promise<void>): Promise<void>;
  /** The delays, in ms from now, of the timers still waiting. */
  waiting(): number[];
};

export function fakeClock(start = 1_791_720_100_000): FakeClock {
  let now = start;
  let timers: { at: number; fn: () => void }[] = [];
  return {
    clock: {
      now: () => now,
      timer: (fn, ms) => {
        const timer = { at: now + ms, fn };
        timers.push(timer);
        return () => {
          timers = timers.filter((each) => each !== timer);
        };
      },
    },
    async advance(ms, settle) {
      const target = now + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= target).sort((a, b) => a.at - b.at)[0];
        if (due === undefined) break;
        timers = timers.filter((t) => t !== due);
        now = due.at;
        due.fn();
        await settle();
      }
      now = target;
    },
    waiting: () => timers.map((t) => t.at - now),
  };
}
