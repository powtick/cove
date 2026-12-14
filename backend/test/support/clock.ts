import type { Clock } from "../../src/shared/clock.js";

/** A clock that starts at `startIso` and steps by `stepMs` every time it is read. */
export function fakeClock(startIso = "2026-01-01T00:00:00.000Z", stepMs = 1_000): Clock {
  let ms = new Date(startIso).getTime();
  return {
    now() {
      const at = new Date(ms);
      ms += stepMs;
      return at;
    },
  };
}
