// Read the whole computer's input even when the last window has closed. Each domain has its own away threshold.
import { IDLE_SAMPLE_MS, type IdleSample } from "../shared/presence";
import type { Clock } from "./connection";

export interface IdleWatchOptions {
  readonly clock: Clock;
  readonly idle: () => number;
  readonly tell: (sample: IdleSample) => void;
}

export class IdleWatch {
  #readAt: number | undefined;
  #timer: (() => void) | undefined;
  constructor(private readonly options: IdleWatchOptions) {}

  start(): void {
    this.stop();
    this.#read();
  }

  stop(): void {
    this.#timer?.();
    this.#timer = undefined;
    this.#readAt = undefined;
  }

  #read(): void {
    const now = this.options.clock.now();
    const idleMs = this.options.idle();
    this.options.tell({ idle_ms: idleMs, input: this.#readAt !== undefined && idleMs < now - this.#readAt });
    this.#readAt = now;
    this.#timer = this.options.clock.after(IDLE_SAMPLE_MS, () => this.#read());
  }
}
