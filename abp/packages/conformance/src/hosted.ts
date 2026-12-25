/**
 * Stores kept at an aggregator, in memory: an {@link Outbox} as a product
 * would keep it (here a list), a {@link ShippedStore} on it, and an
 * aggregator that hosts the store in a product's {@link Store}, connected by
 * a store link in memory. `hostedStores()` gives them to {@link World}s, so
 * the capability cases and the store suite run on a bridge whose data is at
 * an aggregator.
 */
import { Aggregator, AggregatorEngine } from "@agent-bridge/aggregator";
import { type Outbox, type OutboxContents, type OutboxRecord, ShippedStore, type ShippedStoreOptions, type Store } from "@agent-bridge/bridge";

import { MemoryStore } from "./memory-store.js";
import type { WorldStore, WorldStores } from "./world.js";

/** An outbox in memory: what a product keeps in a file, for example. */
export class MemoryOutbox implements Outbox {
  records: OutboxRecord[] = [];
  saved: string | undefined;
  /** Calls so far, for tests. */
  appends = 0;
  checkpoints = 0;
  /** Fail the next `n` appends (a full disk). */
  failing = 0;

  read(): Promise<OutboxContents> {
    return Promise.resolve(this.contents());
  }

  /** What it holds now, as `read` gives it. */
  contents(): OutboxContents {
    return { ...(this.saved === undefined ? {} : { checkpoint: this.saved }), records: [...this.records] };
  }

  append(records: readonly OutboxRecord[]): Promise<void> {
    if (this.failing > 0) {
      this.failing--;
      return Promise.reject(new Error("disk full"));
    }
    this.appends++;
    this.records.push(...records);
    return Promise.resolve();
  }

  checkpoint(checkpoint: string, through: number): Promise<void> {
    this.checkpoints++;
    this.saved = checkpoint;
    this.records = this.records.filter((r) => r.n > through);
    return Promise.resolve();
  }
}

/**
 * A shipped store a {@link World} keeps its sessions in, with the outbox it
 * stands on and the aggregator that hosts it. Reads wait until the store
 * link is first open (a product opens its store before the bridge reads).
 */
export class HostedWorldStore implements WorldStore {
  constructor(
    readonly shipped: ShippedStore,
    readonly outbox: MemoryOutbox,
    /** The aggregator that hosts it, when the store came with one of its own ({@link hostedStores}); a {@link Hub}'s hosts use the hub's. */
    readonly hub: HostedHub | undefined,
    readonly ready: Promise<void> = Promise.resolve(),
  ) {}

  sessions(): string[] {
    return this.shipped.sessions();
  }

  appendRaw(...a: Parameters<Store["appendRaw"]>) {
    return this.shipped.appendRaw(...a);
  }
  appendEvent(...a: Parameters<Store["appendEvent"]>) {
    return this.shipped.appendEvent(...a);
  }
  appendTerm(...a: Parameters<Store["appendTerm"]>) {
    return this.shipped.appendTerm(...a);
  }
  beginEpoch(...a: Parameters<Store["beginEpoch"]>) {
    return this.shipped.beginEpoch(...a);
  }
  writeCursor(...a: Parameters<Store["writeCursor"]>) {
    return this.shipped.writeCursor(...a);
  }
  putSummary(...a: Parameters<Store["putSummary"]>) {
    return this.shipped.putSummary(...a);
  }
  putTurn(...a: Parameters<Store["putTurn"]>) {
    return this.shipped.putTurn(...a);
  }
  putItem(...a: Parameters<Store["putItem"]>) {
    return this.shipped.putItem(...a);
  }
  putInteraction(...a: Parameters<Store["putInteraction"]>) {
    return this.shipped.putInteraction(...a);
  }
  writeBatch(...a: Parameters<NonNullable<Store["writeBatch"]>>) {
    return this.shipped.writeBatch(...a);
  }
  head(...a: Parameters<Store["head"]>) {
    return this.shipped.head(...a);
  }
  async readRaw(...a: Parameters<Store["readRaw"]>) {
    await this.ready;
    return this.shipped.readRaw(...a);
  }
  async readEvents(...a: Parameters<Store["readEvents"]>) {
    await this.ready;
    return this.shipped.readEvents(...a);
  }
  async readTerm(...a: Parameters<Store["readTerm"]>) {
    await this.ready;
    return this.shipped.readTerm(...a);
  }
  async readTurns(...a: Parameters<Store["readTurns"]>) {
    await this.ready;
    return this.shipped.readTurns(...a);
  }
  async listSummaries(...a: Parameters<Store["listSummaries"]>) {
    await this.ready;
    return this.shipped.listSummaries(...a);
  }
}

/**
 * An aggregator in memory that hosts one bridge's store, as a hub does:
 * its store link to the shipped store is in memory; the bridge's own client
 * side is not reachable from it (the store needs only the store link).
 */
export class HostedHub {
  readonly aggregator: Aggregator;
  readonly host: string;
  #now = 0;
  /** The shipped store the store link reaches now. */
  #shipped: ShippedStore | undefined;
  #link: string | undefined;
  /** The store link is cut, and new ones fail. */
  #down = false;

  constructor(
    readonly store: Store,
    host = "hosted",
    maxFramePayload?: number,
  ) {
    this.host = host;
    this.aggregator = new Aggregator(new AggregatorEngine({ server: { name: "hosting-hub" }, ...(maxFramePayload === undefined ? {} : { maxFramePayload }) }), {
      clients: { send: () => undefined, close: () => undefined },
      upstreams: {
        open: async (link, h, kind) => {
          if (kind !== "store" || this.#down || !this.#shipped) throw new Error(`${h.id} cannot be reached`);
          this.#link = link;
          const shipped = this.#shipped;
          shipped.connected(
            (bytes) => {
              if (this.#link === link && this.#shipped === shipped) void this.aggregator.onLinkBytes(link, bytes);
            },
            () => {
              if (this.#link !== link) return;
              this.#link = undefined;
              void this.aggregator.onLinkClosed(link, "dropped");
            },
          );
        },
        send: (link, bytes) => {
          if (link === this.#link) this.#shipped?.received(bytes);
        },
        close: (link) => {
          if (link !== this.#link) return;
          this.#link = undefined;
          this.#shipped?.disconnected();
        },
      },
      store,
      clock: { now: () => this.#now },
    });
  }

  /** Starts hosting (once). */
  async start(): Promise<void> {
    await this.aggregator.addUpstream({ host: { id: this.host }, hosted: true });
  }

  /** The store link now reaches this shipped store (a bridge started on the outbox); the aggregator connects to it at once. */
  async attach(shipped: ShippedStore): Promise<void> {
    await this.#cut();
    this.#shipped = shipped;
    if (!this.#down) await this.aggregator.retryUpstream(this.host);
    await this.settle();
  }

  /** The aggregator cannot be reached: the store link drops and reads fail as unreachable. */
  async down(): Promise<void> {
    this.#down = true;
    await this.#cut();
    await this.settle();
  }

  /** Reachable again: the aggregator connects at once. */
  async up(): Promise<void> {
    this.#down = false;
    await this.aggregator.retryUpstream(this.host);
    await this.settle();
  }

  /** The store link drops, on both ends. */
  async #cut(): Promise<void> {
    const link = this.#link;
    if (link === undefined) return;
    this.#link = undefined;
    this.#shipped?.disconnected();
    await this.aggregator.onLinkClosed(link, "cut");
  }

  /** Waits until the aggregator carried out everything. */
  async settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      await this.aggregator.idle();
      for (let j = 0; j < 10; j++) await Promise.resolve();
    }
  }

  /** Moves the aggregator's clock. */
  async tick(nowMs: number): Promise<void> {
    this.#now = nowMs;
    await this.aggregator.tick();
  }
}

/** Options of {@link hostedStores}. */
export interface HostedStoresOptions {
  /** The store the aggregator keeps the data in: a product's store (default a fresh {@link MemoryStore} for each new world). */
  readonly hubStore?: () => Store;
  /** Settings of the shipped stores. The aggregator takes their `maxFramePayload` too. */
  readonly shipped?: ShippedStoreOptions;
}

/**
 * {@link WorldStores} whose stores are kept at an aggregator: each fresh
 * world gets an outbox, a shipped store on it and an aggregator (with a
 * store from `hubStore`) that hosts it; a restart opens a new shipped store
 * on the same outbox, reaching the same aggregator.
 */
export function hostedStores(options: HostedStoresOptions = {}): WorldStores {
  return {
    fresh() {
      const outbox = new MemoryOutbox();
      const hub = new HostedHub(options.hubStore?.() ?? new MemoryStore(), undefined, options.shipped?.maxFramePayload);
      const shipped = ShippedStore.from(outbox, { records: [] }, options.shipped);
      // The aggregator starts and connects while the world's first steps run (all in memory).
      const ready = hub.start().then(() => hub.attach(shipped));
      return new HostedWorldStore(shipped, outbox, hub, ready);
    },
    reopen(store) {
      const hosted = store as HostedWorldStore;
      // The product restarted: a new shipped store on the same outbox, reaching the same aggregator.
      const shipped = ShippedStore.from(hosted.outbox, hosted.outbox.contents(), options.shipped);
      const hub = hosted.hub!;
      const ready = hosted.ready.then(() => hub.attach(shipped));
      return new HostedWorldStore(shipped, hosted.outbox, hub, ready);
    },
  };
}

/**
 * {@link WorldStores} of a {@link Hub}'s hosted host: a shipped store on an
 * outbox of its own, whose store link the hub's aggregator opens; a restart
 * opens a new shipped store on the same outbox.
 */
export function shippedStores(options: ShippedStoreOptions = {}): WorldStores {
  return {
    fresh() {
      const outbox = new MemoryOutbox();
      return new HostedWorldStore(ShippedStore.from(outbox, { records: [] }, options), outbox, undefined);
    },
    reopen(store) {
      const hosted = store as HostedWorldStore;
      return new HostedWorldStore(ShippedStore.from(hosted.outbox, hosted.outbox.contents(), options), hosted.outbox, undefined);
    },
  };
}
