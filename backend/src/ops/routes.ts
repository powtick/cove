// Shared by the node and desktop. Only the owning transport can initiate an ordinary reconnect.
import { FrameDecoder, FrameKind, parsePacket, type RequestId } from "@agent-bridge/wire";
import { DIRECT_BACKOFF_MAX_MS, DIRECT_RECHECK_MS, DIRECT_STABLE_MS, RELAY_DELAY_MS } from "../shared/constants.js";

interface Clock {
  now(): number;
  after(ms: number, run: () => void): () => void;
}

/** Only setup races. Cancel every loser, including a socket that finishes opening after cancellation. */
export async function raceRoutes<T extends { link: { close(): void } | undefined }>(
  addresses: readonly string[],
  relay: string | undefined,
  clock: Clock,
  dial: (addr: string, signal: AbortSignal) => Promise<T>,
  cancel?: AbortSignal,
): Promise<T> {
  const attempts = [...new Set(addresses)].map((addr) => ({ addr, controller: new AbortController() }));
  let remaining = attempts.length - 1;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const timer = relay && remaining > 0 && addresses.includes(relay) ? clock.after(RELAY_DELAY_MS, release) : undefined;
  let winner: AbortController | undefined;
  const stop = () => {
    for (const { controller } of attempts) if (controller !== winner) controller.abort();
    timer?.();
    release();
  };
  cancel?.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.any(
      attempts.map(async ({ addr, controller }) => {
        const { signal } = controller;
        if (timer && addr === relay) await ready;
        signal.throwIfAborted();
        try {
          const result = await dial(addr, signal);
          if (signal.aborted || winner) {
            controller.abort();
            result.link?.close();
            signal.throwIfAborted();
          }
          winner = controller;
          return result;
        } catch (error) {
          if (addr !== relay && --remaining === 0) release();
          throw error;
        }
      }),
    );
  } finally {
    cancel?.removeEventListener("abort", stop);
    stop();
  }
}

export class DirectRecovery {
  #watch?: { key: string; stop: () => void; check: () => void } | undefined;
  #busy = 0;
  #ready = false;
  #switched: number | undefined;
  #delay = DIRECT_RECHECK_MS;
  #until = 0;

  constructor(
    readonly clock: Clock,
    private readonly reconnect: () => void,
    private readonly runDetached: (task: string, promise: Promise<unknown>) => void,
  ) {}

  /** Replacing an advertisement invalidates even an already successful probe. */
  watch(key: string, direct: readonly string[], probe: (addr: string, signal: AbortSignal) => Promise<void>): void {
    if (!direct.length) return this.stop();
    if (key === this.#watch?.key) return;
    this.stop();
    if (this.#switched !== undefined) {
      const now = this.clock.now();
      if (now - this.#switched < DIRECT_STABLE_MS) {
        this.#delay = Math.min(this.#delay * 2, DIRECT_BACKOFF_MAX_MS);
        this.#until = now + this.#delay;
      } else this.#delay = DIRECT_RECHECK_MS;
      this.#switched = undefined;
    }
    let current: AbortController | undefined;
    let deadline: (() => void) | undefined;
    const finish = (batch: AbortController, ok: boolean) => {
      if (current !== batch) return;
      current = undefined;
      deadline?.();
      batch.abort();
      this.#ready = ok;
      this.#idle();
    };
    const check = () => {
      if (current) return;
      const batch = new AbortController();
      current = batch;
      deadline = this.clock.after(RELAY_DELAY_MS, () => finish(batch, false));
      const result = Promise.any(direct.map(async (addr) => probe(addr, batch.signal))).then(
        () => finish(batch, true),
        () => finish(batch, false),
      );
      this.runDetached("direct_probe", result);
    };
    const tick = () => {
      cancel = this.clock.after(DIRECT_RECHECK_MS, tick);
      check();
    };
    let cancel = this.clock.after(DIRECT_RECHECK_MS, tick);
    this.#watch = {
      key,
      check,
      stop: () => {
        cancel();
        deadline?.();
        current?.abort();
        current = undefined;
      },
    };
  }

  stop(): void {
    this.#watch?.stop();
    this.#watch = undefined;
    this.#ready = false;
  }

  changed(): void {
    this.#watch?.check();
  }

  hold(): () => void {
    this.#busy++;
    return () => {
      this.#busy--;
      this.#idle();
    };
  }

  #idle(): void {
    if (!this.#ready || this.#busy || this.clock.now() < this.#until) return;
    this.#switched = this.clock.now();
    this.stop();
    this.reconnect();
  }
}

/** Observe requests and replies on one ABP link without changing the bytes or delaying reads. */
export class PendingWrites {
  readonly #requests = new FrameDecoder();
  readonly #replies = new FrameDecoder();
  readonly #pending = new Map<RequestId, () => void>();
  constructor(
    private readonly recovery: DirectRecovery,
    private readonly writes: ReadonlySet<string>,
  ) {}
  observe(bytes: Uint8Array, request: boolean) {
    for (const frame of (request ? this.#requests : this.#replies).push(bytes).frames) {
      if (frame.kind !== FrameKind.Rpc || (!request && !this.#pending.size)) continue;
      const packet = parsePacket(frame.payload);
      if (!packet.ok || packet.value.kind !== "single") continue;
      const msg = packet.value.message;
      if (request && msg.kind === "request" && this.writes.has(msg.method) && !this.#pending.has(msg.id)) this.#pending.set(msg.id, this.recovery.hold());
      if (!request && msg.kind === "response" && msg.id !== null) {
        this.#pending.get(msg.id)?.();
        this.#pending.delete(msg.id);
      }
    }
  }
  close() {
    for (const release of this.#pending.values()) release();
    this.#pending.clear();
  }
}
