// In-memory serialization and exit signals. The database keeps pending selections and switch receipts.
import type { Scheduler, TimerHandle } from "../../platform/clock.js";
import { NODE_REQUEST_TIMEOUT_MS } from "../../shared/constants.js";

interface PresenceWait {
  readonly device: string;
  readonly presence: "exited" | "live";
  readonly done: (observed: boolean) => void;
  readonly timer: TimerHandle;
}

export class SwitchCoordinator {
  readonly #active = new Map<string, PresenceWait>();
  readonly #locks = new Map<string, Promise<void>>();

  constructor(private readonly scheduler: Scheduler) {}

  isSwitching(session: string): boolean {
    return this.#active.has(session);
  }

  /** Arm before asking ABP to terminate. Its close acknowledgement is not the program's exit. */
  begin(session: string, device: string): Promise<boolean> {
    return this.#wait(session, device, "exited");
  }

  /** Keep archive suppression until the post-resume live summary arrives over the separate store link. */
  untilLive(session: string, device: string): Promise<boolean> {
    return this.#wait(session, device, "live");
  }

  #wait(session: string, device: string, presence: PresenceWait["presence"]): Promise<boolean> {
    const previous = this.#active.get(session);
    previous?.timer.cancel();
    previous?.done(false);
    const result = Promise.withResolvers<boolean>();
    const timer = this.scheduler.scheduleOnce(() => result.resolve(false), NODE_REQUEST_TIMEOUT_MS);
    this.#active.set(session, { device, presence, done: result.resolve, timer });
    return result.promise;
  }

  observe(session: string, presence: string): void {
    const active = this.#active.get(session);
    if (active?.presence !== presence) return;
    active.timer.cancel();
    active.done(true);
  }

  end(session: string): void {
    const active = this.#active.get(session);
    active?.timer.cancel();
    active?.done(false);
    this.#active.delete(session);
  }

  disconnected(device: string): void {
    for (const active of this.#active.values()) {
      if (active.device !== device) continue;
      active.timer.cancel();
      active.done(false);
    }
  }

  close(): void {
    for (const session of this.#active.keys()) this.end(session);
  }

  /** Hold through handing the first prompt to ABP so another prompt cannot overtake it. */
  async withLock<T>(session: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(session) ?? Promise.resolve();
    const release = Promise.withResolvers<void>();
    const tail = previous.then(() => release.promise);
    this.#locks.set(session, tail);
    await previous;
    try {
      return await work();
    } finally {
      release.resolve();
      if (this.#locks.get(session) === tail) this.#locks.delete(session);
    }
  }
}
