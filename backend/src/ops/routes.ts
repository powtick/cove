// Shared by the node and desktop. Only the owning transport can initiate an ordinary reconnect.
import { DIRECT_BACKOFF_MAX_MS, DIRECT_RECHECK_MS, DIRECT_STABLE_MS, RELAY_DELAY_MS } from "../shared/constants.js";

interface Clock {
  now(): number;
  after(ms: number, run: () => void): () => void;
}

export function relayGate(addresses: readonly string[], relay: string | undefined, clock: Clock) {
  if (!relay || !addresses.includes(relay) || addresses.length < 2) return;
  let remaining = addresses.length - 1;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const cancel = clock.after(RELAY_DELAY_MS, release);
  return {
    ready,
    failed() {
      if (!--remaining) release();
    },
    stop() {
      cancel();
      release();
    },
  };
}

export class DirectRecovery {
  #stop: (() => void) | undefined;
  #key = "";
  #busy = 0;
  #ready = false;
  #switched: number | undefined;
  #delay = DIRECT_RECHECK_MS;
  #until = 0;
  #check: (() => void) | undefined;

  constructor(
    private readonly clock: Clock,
    private readonly reconnect: () => void,
  ) {}

  /** Replacing an advertisement invalidates even an already successful probe. */
  watch(key: string, direct: readonly string[], probe: (addr: string, signal: AbortSignal) => Promise<void>): void {
    if (!direct.length) return this.stop();
    if (key === this.#key) return;
    this.stop();
    this.#key = key;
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
    this.#check = () => {
      if (current) return;
      const batch = new AbortController();
      current = batch;
      deadline = this.clock.after(RELAY_DELAY_MS, () => finish(batch, false));
      void Promise.any(direct.map(async (addr) => probe(addr, batch.signal))).then(
        () => finish(batch, true),
        () => finish(batch, false),
      );
    };
    const tick = () => {
      cancel = this.clock.after(DIRECT_RECHECK_MS, tick);
      this.changed();
    };
    let cancel = this.clock.after(DIRECT_RECHECK_MS, tick);
    this.#stop = () => {
      cancel();
      deadline?.();
      current?.abort();
      current = undefined;
    };
  }

  stop(): void {
    this.#stop?.();
    this.#stop = undefined;
    this.#check = undefined;
    this.#key = "";
    this.#ready = false;
  }

  changed(): void {
    this.#check?.();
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
