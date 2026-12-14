import { NOTIFY_HEARTBEAT_MS, PRESENCE_REPORT_INTERVAL_MS, PUSH_ESCALATE_MS } from "@cove/backend/ops";
import * as z from "zod";

export const IDLE_SAMPLE_MS = 5_000;

export interface IdleSample {
  readonly idle_ms: number;
  readonly input: boolean;
}

export const PushTimingSchema = z.object({
  notify_heartbeat_ms: z.int().positive().default(NOTIFY_HEARTBEAT_MS),
  presence_report_interval_ms: z.int().positive().default(PRESENCE_REPORT_INTERVAL_MS),
  push_escalate_ms: z.int().positive().default(PUSH_ESCALATE_MS),
});
export type PushTiming = z.output<typeof PushTimingSchema>;

interface Clock {
  now(): number;
  after(ms: number, fn: () => void): () => void;
}

/** One connection's activity. State changes go immediately, continued input at most once per interval. */
export class Activity {
  #active: boolean | undefined;
  #inputAt = Number.NEGATIVE_INFINITY;
  #timer: (() => void) | undefined;
  constructor(
    private readonly clock: Clock,
    private readonly timing: PushTiming,
    private readonly tell: (active: boolean) => void,
  ) {}

  sample({ idle_ms, input }: IdleSample): void {
    const active = idle_ms < this.timing.push_escalate_ms;
    if (active !== this.#active) {
      this.stop();
      if (this.#active !== undefined) this.#inputAt = this.clock.now();
      this.#active = active;
      this.tell(active);
    } else if (active && input) this.#input();
  }

  stop(): void {
    this.#timer?.();
    this.#timer = undefined;
  }

  #input(): void {
    const due = this.#inputAt + this.timing.presence_report_interval_ms - this.clock.now();
    if (due > 0) {
      this.#timer ??= this.clock.after(due, () => {
        this.#timer = undefined;
        this.#input();
      });
      return;
    }
    this.stop();
    this.#inputAt = this.clock.now();
    this.tell(true);
  }
}
