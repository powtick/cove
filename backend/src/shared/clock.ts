// The clock, injected into everything that needs the time: logic never reads the real clock itself
// (docs/architecture/conventions.md “Separate logic and I/O”), so tests can hand it fixed times.

export interface Clock {
  /** The time now. */
  now(): Date;
}

/** The real clock. Only process entry points take it; everything below them is handed a `Clock`. */
export const SYSTEM_CLOCK: Clock = { now: () => new Date() };
