// One queue per node. A stalled system call can keep its pool thread even after the caller disconnects.
import type { Clock, Scheduler } from "../../platform/clock.js";
import { FS_MAX_IN_FLIGHT, FS_QUEUE_WAIT_MS, FS_SLOW_MS } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import type { Logger } from "../../shared/log.js";

export const fileBusy = { ok: false, error: { name: "rate_limited", retryable: true } } as const;

interface FileOperation {
  readonly op: string;
  readonly path: string;
  readonly session?: string;
  readonly request_id?: string;
}

/** A download can return its metadata while its verified descriptor is still being read. */
export type HoldFileSlot = (until: Promise<void>) => void;

export class FileWorkLimiter {
  readonly #waiting = new Set<(admitted: boolean) => void>();
  #active = 0;

  constructor(
    private readonly clock: Clock,
    private readonly scheduler: Scheduler,
    private readonly log: Logger,
  ) {}

  /** Only queued work can expire. Transfer a released slot directly to the oldest remaining waiter. */
  #wait(signal?: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      const expire = () => settle(false);
      const settle = (admitted: boolean) => {
        if (!this.#waiting.delete(settle)) return;
        timer.cancel();
        signal?.removeEventListener("abort", expire);
        resolve(admitted);
      };
      const timer = this.scheduler.scheduleOnce(expire, FS_QUEUE_WAIT_MS);
      this.#waiting.add(settle);
      signal?.addEventListener("abort", expire);
    });
  }

  cancelPending(): void {
    for (const settle of this.#waiting) settle(false);
  }

  async run<T, B>(operation: FileOperation, work: (hold: HoldFileSlot) => Promise<T>, busy: B, signal?: AbortSignal): Promise<T | B> {
    if (signal?.aborted) return busy;
    if (this.#active < FS_MAX_IN_FLIGHT) this.#active++;
    else if (!(await this.#wait(signal))) return busy;

    const start = this.clock.now();
    const fields = () => ({ ...operation, elapsed_ms: this.clock.now() - start });
    let slow = false;
    const warning = this.scheduler.scheduleOnce(() => {
      slow = true;
      this.log.warn("file_operation_slow", fields());
    }, FS_SLOW_MS);
    const finish = () => {
      warning.cancel();
      const next = this.#waiting.values().next().value;
      if (next) next(true);
      else this.#active--;
      if (slow) this.log.info("file_operation_finished", fields());
    };
    let transfer: Promise<void> | undefined;
    try {
      if (signal?.aborted) return busy;
      return await work((until) => {
        transfer = until;
      });
    } finally {
      if (transfer) runDetached("file_transfer_finished", transfer.finally(finish));
      else finish();
    }
  }
}
