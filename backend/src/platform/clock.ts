// Clock and timer scheduler interfaces; production uses wall clock and host timers, tests inject fakes.

export interface Clock {
  now(): number;
}

export interface TimerHandle {
  cancel(): void;
}

export interface Scheduler {
  scheduleOnce(fn: () => void, delayMs: number): TimerHandle;
  scheduleEvery(fn: () => void, intervalMs: number): TimerHandle;
}

export const systemClock: Clock = {
  now: () => Date.now(),
};

export const systemScheduler: Scheduler = {
  scheduleOnce(fn, delayMs) {
    const id = setTimeout(fn, delayMs);
    return {
      cancel() {
        clearTimeout(id);
      },
    };
  },
  scheduleEvery(fn, intervalMs) {
    const id = setInterval(fn, intervalMs);
    return {
      cancel() {
        clearInterval(id);
      },
    };
  },
};
