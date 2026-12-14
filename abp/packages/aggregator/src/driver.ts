/**
 * The aggregator's driver: feeds the {@link AggregatorEngine} and carries
 * its outputs out through interfaces the product implements. It does no
 * I/O of its own.
 */
import {
  type Answer,
  applyStoreWrite,
  type Clients,
  type Clock,
  EMPTY_HEAD,
  type Extensions,
  OutputPump,
  type Route,
  type ShippedWrite,
  type Store,
  type StoreRead,
  type StoreReadResult,
  type StoreWrite,
} from "@agent-bridge/bridge";
import type { Host, JsonValue } from "@agent-bridge/protocol";

import type { AggregatorEngine } from "./engine.js";
import type { AggregatorInput, AggregatorNotice, AggregatorOutput, MirrorStoreOutput, UpstreamConfig } from "./types.js";

/** Connections to upstream bridges: the product's transport, and its authentication. */
export interface Upstreams {
  /**
   * Connects to the upstream bridge `host` as connection `link`. Resolve once
   * bytes can be sent; reject when it cannot be reached. From then on the
   * product passes what arrives to {@link Aggregator.onLinkBytes}, and tells
   * {@link Aggregator.onLinkClosed} when the connection ends. `kind` is
   * `store` for the store link of a hosted upstream: on the machine it goes
   * to the `ShippedStore` (`connected`, `received`, `disconnected`), not to
   * the bridge's clients.
   */
  open(link: string, host: Host, kind?: "store"): Promise<void>;
  send(link: string, bytes: Uint8Array): Promise<void> | void;
  close(link: string, reason: string): Promise<void> | void;
}

/** What the product implements for the {@link Aggregator}. */
export interface AggregatorIo {
  /** The aggregator's clients. */
  readonly clients: Clients;
  readonly upstreams: Upstreams;
  /**
   * Where mirrors keep their copies and hosted upstreams their stores;
   * needed when an upstream is mirrored or hosted. Session ids are globally
   * unique, so one store serves every upstream.
   */
  readonly store?: Store;
  /** Extension methods the product handles on the aggregator itself. */
  readonly extensions?: Extensions;
  /** Deletes what the store holds of a session its upstream deleted (`mirror_forget`): a mirror's copy, or a hosted session's data. */
  readonly forget?: (session: string) => Promise<void> | void;
  readonly clock: Clock;
}

const STORE_WRITES: ReadonlySet<string> = new Set(["store_event", "store_turn", "store_item", "store_interaction", "begin_epoch"]);
/** A mirror's write: what `Store.writeBatch` takes. */
type MirrorWrite = Extract<StoreWrite, { type: "store_event" | "store_turn" | "store_item" | "store_interaction" | "begin_epoch" }>;
const isStoreWrite = (o: AggregatorOutput): o is MirrorWrite => STORE_WRITES.has(o.type);
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const NOW: Route = { kind: "now" };
const FREE: Route = { kind: "free" };

/**
 * Connects an {@link AggregatorEngine} to the product. Outputs run in lanes,
 * each one output at a time in the engine's order: one per client
 * connection, one per upstream link, one per mirrored session for its store
 * writes and reads. A frame that carries what a mirror stored waits until
 * the session's store lane carried out everything before it, and is
 * dropped if one of those stores failed.
 */
export class Aggregator {
  readonly engine: AggregatorEngine;
  readonly #io: AggregatorIo;
  readonly #listeners = new Set<(notice: AggregatorNotice) => void>();
  readonly #pump: OutputPump<AggregatorOutput>;

  constructor(engine: AggregatorEngine, io: AggregatorIo) {
    this.engine = engine;
    this.#io = io;
    this.#pump = new OutputPump<AggregatorOutput>({
      route: (o) => this.#route(o),
      perform: (o, answer) => this.#perform(o, answer),
      failed: (o, reason) => this.#failed(o, reason),
      storeFailed: (session, writes, reason, _batched, answer) => {
        // Writes failing together are one failure, named by the last of them.
        const output = writes.at(-1)!.type;
        this.#emit({ kind: "error", code: "io_failed", message: `${output}: ${reason}`, session });
        answer(this.#feed({ type: "store_failed", session, output, reason, nowMs: this.#now() }));
      },
      drained: (conn, answer) => answer(this.#feed({ type: "client_drained", conn, nowMs: this.#now() })),
      get writeBatch() {
        const store = io.store;
        return store?.writeBatch ? (session: string, writes: readonly AggregatorOutput[]) => store.writeBatch!(session, writes as MirrorWrite[]) : undefined;
      },
    });
  }

  /** Subscribes to notices: upstream changes, extension notifications for the product, errors. Returns an unsubscribe function. */
  onNotice(listener: (notice: AggregatorNotice) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Puts an upstream bridge behind the aggregator; it connects at once (a mirror lists its stored sessions first). */
  addUpstream(upstream: UpstreamConfig): Promise<void> {
    return this.#submit(this.#feed({ type: "add_upstream", upstream, nowMs: this.#now() }));
  }

  /** The product can reach an upstream again (its machine dialled in): the aggregator connects now instead of after its wait. */
  retryUpstream(host: string): Promise<void> {
    return this.#submit(this.#feed({ type: "retry_upstream", host, nowMs: this.#now() }));
  }

  /** Takes an upstream away: its connections close and its sessions leave the list. */
  removeUpstream(host: string): Promise<void> {
    return this.#submit(this.#feed({ type: "remove_upstream", host, nowMs: this.#now() }));
  }

  /** Bytes from an upstream connection. */
  onLinkBytes(link: string, bytes: Uint8Array): Promise<void> {
    return this.#submit(this.#feed({ type: "link_bytes", link, bytes, nowMs: this.#now() }));
  }

  /** An upstream connection ended. */
  onLinkClosed(link: string, reason?: string): Promise<void> {
    return this.#submit(this.#feed({ type: "link_closed", link, ...(reason === undefined ? {} : { reason }), nowMs: this.#now() }));
  }

  onClientConnected(conn: string): Promise<void> {
    return this.#submit(this.#feed({ type: "client_connected", conn, nowMs: this.#now() }));
  }

  onClientBytes(conn: string, bytes: Uint8Array): Promise<void> {
    return this.#submit(this.#feed({ type: "client_bytes", conn, bytes, nowMs: this.#now() }));
  }

  onClientClosed(conn: string): Promise<void> {
    return this.#submit(this.#feed({ type: "client_closed", conn, nowMs: this.#now() }));
  }

  /** Lets time pass: pings, silent connections, reconnecting. Call it regularly. */
  tick(): Promise<void> {
    return this.#submit(this.#feed({ type: "tick", nowMs: this.#now() }));
  }

  /** Resolves once every output, including what their answers led to, was carried out. */
  idle(): Promise<void> {
    return this.#pump.idle();
  }

  #now(): number {
    return this.#io.clock.now();
  }

  #feed(input: AggregatorInput): AggregatorOutput[] {
    return this.engine.handle(input);
  }

  #submit(outputs: readonly AggregatorOutput[]): Promise<void> {
    return this.#pump.submit(outputs);
  }

  /** The lane of an output: one per client connection, one per upstream link, one per mirrored session; summary lists and extension calls wait for none. */
  #route(o: AggregatorOutput): Route {
    switch (o.type) {
      case "notify":
        return NOW;
      case "client_send":
      case "client_close": {
        const session = o.type === "client_send" ? o.session : undefined;
        const durable = o.type === "client_send" && o.durable === true && session !== undefined;
        return { kind: "client", conn: o.conn, lane: `conn:${o.conn}`, frame: o.type === "client_send", ...(durable ? { after: session } : {}) };
      }
      case "link_open":
      case "link_send":
      case "link_close":
        return { kind: "lane", lane: `link:${o.link}` };
      case "extension_call":
      case "list_summaries":
        return FREE;
      case "hosted_read":
        return o.session === undefined ? FREE : { kind: "store", session: o.session };
      case "hosted_head":
      case "hosted_write":
        return { kind: "store", session: o.session };
      case "put_summary":
        return { kind: "store", session: o.summary.id };
      default:
        return { kind: "store", session: o.session, write: isStoreWrite(o) };
    }
  }

  #failed(o: AggregatorOutput, reason: string): void {
    const where = o.type === "client_send" || o.type === "client_close" ? { conn: o.conn } : o.type === "link_send" || o.type === "link_close" ? { link: o.link } : {};
    this.#emit({ kind: "error", code: "io_failed", message: `${o.type}: ${reason}`, ...where });
  }

  /** Carries out one output; what the engine answers to its result goes to `answer`. Notices are done at once. */
  #perform(o: AggregatorOutput, answer: Answer<AggregatorOutput>): Promise<void> | void {
    switch (o.type) {
      case "notify":
        return this.#emit(o.notice);
      case "client_send":
        return this.#io.clients.send(o.conn, o.bytes);
      case "client_close":
        return this.#io.clients.close(o.conn, o.reason);
      case "link_open":
        return this.#open(o, answer);
      case "link_send":
        return this.#io.upstreams.send(o.link, o.bytes);
      case "link_close":
        return this.#io.upstreams.close(o.link, o.reason);
      case "extension_call":
        return this.#extension(o, answer);
      case "hosted_head":
        return this.#hostedHead(o, answer);
      case "hosted_write":
        return this.#hostedWrite(o, answer);
      case "hosted_read":
        return this.#hostedRead(o, answer);
      default:
        return this.#store(o, answer);
    }
  }

  /** The store, which a hosted upstream needs. */
  #hostedStore(): Store {
    if (!this.#io.store) throw new Error("no store was given to the aggregator");
    return this.#io.store;
  }

  async #hostedHead(o: Extract<AggregatorOutput, { type: "hosted_head" }>, answer: Answer<AggregatorOutput>): Promise<void> {
    try {
      const head = await this.#hostedStore().head(o.session);
      answer(this.#feed({ type: "hosted_head_read", session: o.session, request: o.request, head }));
    } catch (error) {
      answer(this.#feed({ type: "read_failed", session: o.session, request: o.request, reason: messageOf(error) }));
    }
  }

  /** A hosted session's shipped writes: summaries first, then the rest as one batch (or one by one in order, for a store without batches). */
  async #hostedWrite(o: Extract<AggregatorOutput, { type: "hosted_write" }>, answer: Answer<AggregatorOutput>): Promise<void> {
    try {
      const store = this.#hostedStore();
      const summaries = o.writes.filter((w): w is Extract<ShippedWrite, { type: "put_summary" }> => w.type === "put_summary");
      const writes = o.writes.filter((w): w is StoreWrite => w.type !== "put_summary");
      for (const w of summaries) await store.putSummary(w.summary);
      if (store.writeBatch) await store.writeBatch(o.session, writes);
      else for (const w of writes) await applyStoreWrite(store, w);
    } catch (error) {
      return answer(this.#feed({ type: "hosted_write_failed", session: o.session, request: o.request, reason: messageOf(error), nowMs: this.#now() }));
    }
    answer(this.#feed({ type: "hosted_written", session: o.session, request: o.request }));
  }

  /** A read a hosted bridge asked for. */
  async #hostedRead(o: Extract<AggregatorOutput, { type: "hosted_read" }>, answer: Answer<AggregatorOutput>): Promise<void> {
    let result: StoreReadResult;
    try {
      const store = this.#hostedStore();
      const read: StoreRead = o.read;
      const range = (r: { from?: number | undefined; to?: number | undefined }) => ({ ...(r.from === undefined ? {} : { from: r.from }), ...(r.to === undefined ? {} : { to: r.to }) });
      switch (read.kind) {
        case "raw":
          result = { kind: "raw", records: await store.readRaw(read.session, range(read)) };
          break;
        case "events":
          result = { kind: "events", events: await store.readEvents(read.session, read.epoch, range(read)) };
          break;
        case "term":
          result = { kind: "term", entries: await store.readTerm(read.session, range(read)) };
          break;
        case "turns":
          result = { kind: "turns", page: await store.readTurns(read.session, read.epoch, { ...(read.before_pos === undefined ? {} : { before_pos: read.before_pos }), limit: read.limit }) };
          break;
        case "summaries":
          result = { kind: "summaries", page: await store.listSummaries(read.query) };
          break;
      }
    } catch (error) {
      return answer(this.#feed({ type: "read_failed", ...(o.session === undefined ? {} : { session: o.session }), request: o.request, reason: messageOf(error) }));
    }
    answer(this.#feed({ type: "hosted_read_done", request: o.request, result }));
  }

  /** Opens an upstream connection; the engine hears whether it did. */
  async #open(o: Extract<AggregatorOutput, { type: "link_open" }>, answer: Answer<AggregatorOutput>): Promise<void> {
    let reason: string | undefined;
    try {
      await (o.kind === undefined ? this.#io.upstreams.open(o.link, o.host) : this.#io.upstreams.open(o.link, o.host, o.kind));
    } catch (error) {
      reason = messageOf(error);
    }
    answer(this.#feed(reason === undefined ? { type: "link_opened", link: o.link, nowMs: this.#now() } : { type: "link_closed", link: o.link, reason, nowMs: this.#now() }));
  }

  /** A store output. A write that fails throws: the pump reports it. */
  async #store(o: MirrorStoreOutput | Extract<AggregatorOutput, { type: "mirror_forget" }>, answer: Answer<AggregatorOutput>): Promise<void> {
    const store = this.#io.store;
    const feed = (input: AggregatorInput) => answer(this.#feed(input));
    if (!store && o.type !== "mirror_forget") {
      this.#emit({ kind: "error", code: "io_failed", message: `${o.type}: no store was given to the aggregator` });
      if (o.type === "read_events" || o.type === "read_turns" || o.type === "read_raw") feed({ type: "read_failed", session: o.session, request: o.request, reason: "no store" });
      if (o.type === "list_summaries") feed({ type: "read_failed", request: o.request, reason: "no store" });
      if (o.type === "load_session") feed({ type: "session_loaded", session: o.session, head: EMPTY_HEAD });
      return;
    }
    switch (o.type) {
      case "load_session":
        try {
          feed({ type: "session_loaded", session: o.session, head: await store!.head(o.session) });
        } catch (error) {
          this.#emit({ kind: "error", code: "io_failed", message: `load_session: ${messageOf(error)}`, session: o.session });
          feed({ type: "session_loaded", session: o.session, head: EMPTY_HEAD });
        }
        return;
      case "read_events":
        try {
          feed({ type: "events_read", session: o.session, request: o.request, events: await store!.readEvents(o.session, o.epoch, { from: o.from, to: o.to }) });
        } catch (error) {
          feed({ type: "read_failed", session: o.session, request: o.request, reason: messageOf(error) });
        }
        return;
      case "read_turns":
        try {
          const page = await store!.readTurns(o.session, o.epoch, { ...(o.before_pos === undefined ? {} : { before_pos: o.before_pos }), limit: o.limit });
          feed({ type: "turns_read", session: o.session, request: o.request, page });
        } catch (error) {
          feed({ type: "read_failed", session: o.session, request: o.request, reason: messageOf(error) });
        }
        return;
      case "read_raw":
        try {
          const records = await store!.readRaw(o.session, { from: o.from, to: o.to });
          feed({ type: "raw_read", session: o.session, request: o.request, records });
        } catch (error) {
          feed({ type: "read_failed", session: o.session, request: o.request, reason: messageOf(error) });
        }
        return;
      case "list_summaries":
        try {
          feed({ type: "summaries_listed", request: o.request, page: await store!.listSummaries(o.query) });
        } catch (error) {
          feed({ type: "read_failed", request: o.request, reason: messageOf(error) });
        }
        return;
      case "put_summary":
        try {
          await store!.putSummary(o.summary);
        } catch (error) {
          this.#emit({ kind: "error", code: "io_failed", message: `put_summary: ${messageOf(error)}`, session: o.summary.id });
        }
        return;
      case "mirror_forget":
        try {
          await this.#io.forget?.(o.session);
        } catch (error) {
          this.#emit({ kind: "error", code: "io_failed", message: `mirror_forget: ${messageOf(error)}`, session: o.session });
        }
        return;
      default:
        if (isStoreWrite(o)) await applyStoreWrite(store!, o);
    }
  }

  async #extension(o: Extract<AggregatorOutput, { type: "extension_call" }>, answer: Answer<AggregatorOutput>): Promise<void> {
    const feed = (input: AggregatorInput) => answer(this.#feed(input));
    if (!this.#io.extensions) return feed({ type: "extension_result", request: o.request, error: { code: -32601, message: "no extensions", data: { name: "method_not_found" } } });
    try {
      feed({ type: "extension_result", request: o.request, result: await this.#io.extensions.call(o.conn, o.method, o.params) });
    } catch (error) {
      const object = typeof error === "object" && error !== null && "code" in error ? (error as JsonValue) : { code: -32603, message: messageOf(error), data: { name: "internal" } };
      feed({ type: "extension_result", request: o.request, error: object });
    }
  }

  #emit(notice: AggregatorNotice): void {
    for (const listener of this.#listeners) {
      try {
        listener(notice);
      } catch {
        // A failing listener must not stop the aggregator or other listeners.
      }
    }
  }
}
