// The main process's real clock. Whatever waits takes a Clock (connection.ts), so tests pass their own.

import type { Clock } from "./connection";

export const systemClock: Clock = {
  now: () => Date.now(),
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};
