/**
 * A scripted hub: several {@link World}s (each a bridge with its own store)
 * behind one {@link Aggregator}, connected in memory, with clients on the
 * aggregator. Upstreams can be cut off and brought back; the clock moves
 * for all of them at once. No real I/O, like the world.
 */

import type { AgentDefinition } from "@agent-bridge/adapter";
import { Aggregator, AggregatorEngine, type AggregatorNotice, type AggregatorOptions, type MirrorScope, type UpstreamConfig } from "@agent-bridge/aggregator";
import { type BridgeConfig, rawContentDecoder, type ShippedStoreOptions } from "@agent-bridge/bridge";
import { type Capabilities, type JsonObject, type JsonValue, uuidV7 } from "@agent-bridge/protocol";
import { DEFAULT_MAX_PAYLOAD, encodeFrame, encodeMessage, FrameDecoder, FrameKind, notification, parsePacket } from "@agent-bridge/wire";

import { echoScript } from "./capabilities/echo-script.js";
import { type HostedWorldStore, shippedStores } from "./hosted.js";
import { MemoryStore } from "./memory-store.js";
import { type ClientWorld, dropClient, joinClient, rejoinClient, World, WorldClient, type WorldStore } from "./world.js";

/** One upstream of a hub. */
export interface HubHost {
  /** The upstream's host id (also its bridge's `host.id`). */
  readonly id: string;
  /** Mirror it: `true` for the default scope, or a scope. */
  readonly mirror?: boolean | MirrorScope;
  /** Host its store: its bridge keeps only an outbox (a `ShippedStore`) and ships to the aggregator, which keeps its data in the hub's store. */
  readonly hosted?: boolean;
  /** Settings of a hosted host's shipped store. */
  readonly shipped?: ShippedStoreOptions;
  /** Bridge settings of its world. */
  readonly config?: Partial<BridgeConfig>;
  /** Extension methods its world's product handles. */
  readonly extensions?: Readonly<Record<string, (conn: string, params: JsonValue | undefined) => JsonValue>>;
}

/** Options of a {@link Hub}. */
export interface HubOptions {
  readonly hosts: readonly HubHost[];
  /** Adapters of every upstream world (default echo). */
  readonly adapters?: readonly AgentDefinition[];
  /** Aggregator settings besides `server`. */
  readonly aggregator?: Partial<AggregatorOptions>;
  /** The mirror store (default a fresh {@link MemoryStore}); pass a hub's store to restart the aggregator on it. */
  readonly store?: WorldStore;
  /** Extension methods the hub's product handles: method → result. */
  readonly extensions?: Readonly<Record<string, (conn: string, params: unknown) => unknown>>;
}

/** A link between the aggregator and an upstream world, as the hub's product keeps it. */
interface HubLink {
  readonly host: string;
  /** The world's id of this client connection. */
  readonly conn: string;
  /** The store link of a hosted host: it reaches the world's shipped store, not its bridge. */
  readonly store?: HostedWorldStore;
}

/** The host a hub's upstream reports, and what the aggregator is told about it. */
const upstreamOf = (host: HubHost): UpstreamConfig => ({
  host: { id: host.id, name: `Host ${host.id}` },
  ...(host.mirror === undefined ? {} : { mirror: host.mirror }),
  ...(host.hosted ? { hosted: true } : {}),
});

/** The hub. */
export class Hub implements ClientWorld {
  readonly options: HubOptions;
  /** Upstream worlds by host id. */
  readonly worlds = new Map<string, World>();
  readonly aggregator: Aggregator;
  readonly store: WorldStore;
  readonly clients = new Map<string, WorldClient>();
  readonly notices: AggregatorNotice[] = [];
  /** Links the aggregator has open, by link id. */
  readonly links = new Map<string, HubLink>();
  /** Hosts that cannot be reached now. */
  readonly #down = new Set<string>();
  /** Mirror copies the product was told to delete. */
  readonly forgotten: string[] = [];
  /** Requests the aggregator sent to the upstreams, in order. */
  readonly requests: { host: string; method: string }[] = [];
  /** How many requests of each host and method went so far. */
  readonly #requestCount = new Map<string, number>();
  /** A host to cut off once the aggregator sent it more than `after` requests of a method. */
  #cutOn: { host: string; method: string; after: number } | undefined;
  /** A hosted host whose store link loses what the aggregator sends it (its acknowledgements) until it is cut. */
  readonly #deaf = new Set<string>();
  /** Store link requests each hosted host sent the aggregator, by method. */
  readonly storeRequests: { host: string; method: string }[] = [];
  /** Extension calls the hub's product got. */
  readonly extensionCalls: { conn: string; method: string; params: unknown }[] = [];
  #sessions = 0;
  /** Everything sent to each client, for {@link notifications}. */
  readonly #sent = new Map<string, Uint8Array[]>();

  /** The aggregator, as clients reach it. */
  readonly bridge: ClientWorld["bridge"];

  constructor(options: HubOptions, worlds?: ReadonlyMap<string, World>) {
    this.options = options;
    this.store = options.store ?? new MemoryStore();
    options.hosts.forEach((host, index) => {
      const known = worlds?.get(host.id);
      const stores = host.hosted ? shippedStores({ host: host.id, clock: { now: () => this.now }, ...host.shipped }) : undefined;
      this.worlds.set(
        host.id,
        known ??
          new World({
            adapters: options.adapters ?? [echoScript.agent],
            ...(stores ? { stores } : {}),
            ...(host.extensions ? { extensions: host.extensions } : {}),
            ids: {
              session: () =>
                uuidV7(
                  this.now,
                  Uint8Array.from({ length: 10 }, (_, i) => (i === 0 ? 0xa0 + index : (++this.#sessions * 37 + i) & 0xff)),
                ),
            },
            config: {
              host: { id: host.id, name: `Host ${host.id}` },
              lifecycle: { agents: [{ id: "echo", version: "1.0.0" }] },
              import: { agents: ["echo"] },
              ...host.config,
            },
          }),
      );
    });
    const engine = new AggregatorEngine({
      server: { name: "hub" },
      contentDecoder: rawContentDecoder(options.adapters ?? [echoScript.agent]),
      ...options.aggregator,
    });
    this.aggregator = new Aggregator(engine, {
      clients: {
        send: (conn, bytes) => {
          (this.#sent.get(conn) ?? this.#sent.set(conn, []).get(conn)!).push(bytes);
          this.clients.get(conn)?.receive(bytes);
        },
        close: (conn) => void this.clients.delete(conn),
      },
      upstreams: {
        open: async (link, host, kind) => {
          const world = this.worlds.get(host.id);
          if (!world || this.#down.has(host.id)) throw new Error(`${host.id} cannot be reached`);
          if (kind === "store") {
            // The store link reaches the machine's shipped store; what it sends goes to the aggregator.
            const store = world.store as HostedWorldStore;
            this.links.set(link, { host: host.id, conn: `store-${link}`, store });
            store.shipped.connected((bytes) => {
              if (this.links.get(link)?.store !== store) return;
              for (const method of requestMethods(bytes)) this.storeRequests.push({ host: host.id, method });
              void this.aggregator.onLinkBytes(link, bytes);
            });
            return;
          }
          const conn = `agg-${link}`;
          this.links.set(link, { host: host.id, conn });
          // The world sends to this connection: it goes to the aggregator's link.
          world.clients.set(conn, { receive: (bytes: Uint8Array) => void this.aggregator.onLinkBytes(link, bytes) } as unknown as WorldClient);
          await world.bridge.onClientConnected(conn);
        },
        send: (link, bytes) => {
          const l = this.links.get(link);
          if (!l) return;
          if (l.store) {
            if (!this.#deaf.has(l.host)) l.store.shipped.received(bytes);
            return;
          }
          for (const method of requestMethods(bytes)) {
            this.requests.push({ host: l.host, method });
            const key = `${l.host}\0${method}`;
            const count = (this.#requestCount.get(key) ?? 0) + 1;
            this.#requestCount.set(key, count);
            const cut = this.#cutOn;
            if (cut && cut.host === l.host && cut.method === method && count > cut.after) {
              // The host goes away before this request reaches it.
              this.#cutOn = undefined;
              this.#down.add(l.host);
              for (const [other, ol] of [...this.links]) if (ol.host === l.host) this.#cut(other, true);
              return;
            }
          }
          void this.worlds.get(l.host)?.bridge.onClientBytes(l.conn, bytes);
        },
        close: (link) => this.#cut(link),
      },
      store: this.store,
      extensions: {
        call: async (conn, method, params) => {
          this.extensionCalls.push({ conn, method, params });
          const handler = options.extensions?.[method];
          if (!handler) throw { code: -32601, message: "no handler", data: { name: "method_not_found" } };
          return handler(conn, params) as never;
        },
      },
      forget: async (session) => {
        this.forgotten.push(session);
        // The product deletes the copy, with whatever its store offers for that.
        const store = this.store as { delete?(session: string): void; deleteSession?(session: string): Promise<void> };
        if (store.delete) store.delete(session);
        else await store.deleteSession?.(session);
      },
      clock: { now: () => this.now },
    });
    this.aggregator.onNotice((n) => this.notices.push(n));
    this.bridge = {
      onClientConnected: (conn) => this.aggregator.onClientConnected(conn),
      onClientBytes: (conn, bytes) => this.aggregator.onClientBytes(conn, bytes),
      onClientClosed: (conn) => this.aggregator.onClientClosed(conn),
    };
  }

  /** A hub with its upstreams added and connected. */
  static async start(options: HubOptions, worlds?: ReadonlyMap<string, World>): Promise<Hub> {
    const hub = new Hub(options, worlds);
    for (const host of options.hosts) await hub.aggregator.addUpstream(upstreamOf(host));
    await hub.settle();
    return hub;
  }

  /**
   * The aggregator restarted: a new one, on the same mirror store, in front
   * of the same upstream worlds (which keep running). Clients of the old one
   * are gone.
   */
  async restart(): Promise<Hub> {
    for (const link of [...this.links.keys()]) this.#cut(link);
    const next = new Hub({ ...this.options, store: this.store }, this.worlds);
    for (const host of this.#down) next.#down.add(host);
    next.#sessions = this.#sessions;
    for (const host of this.options.hosts) await next.aggregator.addUpstream(upstreamOf(host));
    await next.settle();
    return next;
  }

  /** The clock (the upstream worlds move together). */
  get now(): number {
    return this.worlds.values().next().value!.now;
  }

  /** An upstream's world. */
  world(host: string): World {
    const world = this.worlds.get(host);
    if (!world) throw new Error(`no host ${host}`);
    return world;
  }

  /** Opens a live echo session on a host; returns its id (unique across the hub). */
  async start(host: string): Promise<string> {
    const world = this.world(host);
    const index = this.options.hosts.findIndex((h) => h.id === host);
    const id = `0000000${index + 1}-0000-7000-8000-${String(++this.#sessions).padStart(12, "0")}`;
    await world.open({ id, agent: "echo", agent_version: "1.0.0", native_id: `n-${id}`, terminal: { writable: true, cols: 80, rows: 24 } });
    await echoScript.ready!(world, id);
    await this.settle();
    return id;
  }

  /** One turn on a host's session: `question n`, then `answer n`. */
  async turn(host: string, session: string, n: number): Promise<void> {
    const world = this.world(host);
    await echoScript.deliver!(world, session, `question ${n}`);
    await echoScript.reply!(world, session, `answer ${n}`);
    await echoScript.endTurn!(world, session);
    await this.settle();
  }

  /** The upstream cannot be reached any more: its connections drop and new ones fail. */
  async down(host: string): Promise<void> {
    this.#down.add(host);
    for (const [link, l] of [...this.links]) if (l.host === host) this.#cut(link, true);
    await this.settle();
  }

  /** Cuts only the store link, so the bridge can still answer client requests. */
  async disconnectStore(host: string): Promise<void> {
    for (const [link, l] of this.links) if (l.host === host && l.store) this.#cut(link, true);
    await this.settle();
  }

  /** The host goes away right before the aggregator's request number `after + 1` of `method` reaches it. */
  cutOn(host: string, method: string, after: number): void {
    this.#cutOn = { host, method, after: after + (this.#requestCount.get(`${host}\0${method}`) ?? 0) };
  }

  /** The upstream can be reached again; the aggregator connects on its own (move the clock). */
  up(host: string): void {
    this.#down.delete(host);
  }

  /**
   * What the aggregator sends a hosted host's store link is lost (its
   * acknowledgements, its answers), while what the host sends arrives:
   * records are stored and the host does not know it.
   */
  deafen(host: string, deaf = true): void {
    if (deaf) this.#deaf.add(host);
    else this.#deaf.delete(host);
  }

  /**
   * The product on a host restarted: its connections drop, and a new bridge
   * runs on its stored data (for a hosted host, a new shipped store on its
   * outbox); the sessions are not open yet. The aggregator connects again on
   * its own, or at once with `retry` when the host can be reached.
   */
  async restartHost(host: string, retry = true): Promise<World> {
    const world = this.world(host);
    for (const [link, l] of [...this.links]) if (l.host === host) this.#cut(link, true);
    await this.settle();
    const next = world.restart();
    this.worlds.set(host, next);
    if (retry && !this.#down.has(host)) await this.aggregator.retryUpstream(host);
    await this.settle();
    return next;
  }

  #cut(link: string, tell = false): void {
    const l = this.links.get(link);
    if (!l) return;
    this.links.delete(link);
    if (l.store) {
      l.store.shipped.disconnected();
      if (tell) void this.aggregator.onLinkClosed(link, "cut");
      return;
    }
    const world = this.worlds.get(l.host);
    world?.clients.delete(l.conn);
    void world?.bridge.onClientClosed(l.conn);
    if (tell) void this.aggregator.onLinkClosed(link, "cut");
  }

  /** Sends a notification from an upstream to the aggregator's own connection to it. */
  async inject(host: string, method: string, params: JsonObject): Promise<void> {
    const link = this.aggregator.engine.controlLink(host);
    if (!link) throw new Error(`no link to ${host}`);
    await this.aggregator.onLinkBytes(link, encodeFrame(FrameKind.Rpc, 0, encodeMessage(notification(method, params))));
    await this.settle();
  }

  /** Moves the clock of every world and the aggregator, ticking every 5 seconds at most. */
  async advance(ms: number): Promise<void> {
    let left = ms;
    while (left > 0) {
      const step = Math.min(left, 5_000);
      left -= step;
      for (const world of this.worlds.values()) {
        await world.advance(step);
        (world.store as Partial<HostedWorldStore>).shipped?.tick();
      }
      await this.aggregator.tick();
      await this.settle();
    }
  }

  /** Waits until everything settled, across the aggregator and the worlds. */
  async settle(): Promise<void> {
    for (let i = 0; i < 12; i++) {
      await this.aggregator.idle();
      for (const world of this.worlds.values()) await world.bridge.idle();
      for (let j = 0; j < 10; j++) await Promise.resolve();
    }
    await this.aggregator.idle();
  }

  /** Connects and initializes a client of the aggregator. */
  async connect(conn: string, capabilities: Capabilities = {}): Promise<WorldClient> {
    return joinClient(this, new WorldClient(conn, this, capabilities));
  }

  /** A client's connection to the aggregator drops. */
  async disconnect(client: WorldClient): Promise<void> {
    await dropClient(client);
  }

  /** A client comes back on a new connection with what it knew. */
  async reconnect(client: WorldClient, conn: string): Promise<WorldClient> {
    return rejoinClient(this, client, conn);
  }

  /** The notifications of a method a client got, in order (their parameters). */
  notifications(conn: string, method: string): JsonObject[] {
    const frames = new FrameDecoder(DEFAULT_MAX_PAYLOAD);
    const out: JsonObject[] = [];
    for (const bytes of this.#sent.get(conn) ?? []) {
      for (const frame of frames.push(bytes).frames) {
        if (frame.kind !== FrameKind.Rpc) continue;
        const packet = parsePacket(frame.payload);
        if (!packet.ok || packet.value.kind !== "single") continue;
        const message = packet.value.message;
        if (message.kind === "notification" && message.method === method) out.push((message.params ?? {}) as JsonObject);
      }
    }
    return out;
  }

  /** Error notices of the aggregator so far, by code. */
  errors(): string[] {
    return this.notices.flatMap((n) => (n.kind === "error" ? [n.code] : []));
  }
}

/** The methods of the requests in some bytes the aggregator sent upstream (whole frames). */
function requestMethods(bytes: Uint8Array): string[] {
  const methods: string[] = [];
  for (const frame of new FrameDecoder(DEFAULT_MAX_PAYLOAD).push(bytes).frames) {
    if (frame.kind !== FrameKind.Rpc) continue;
    const packet = parsePacket(frame.payload);
    if (packet.ok && packet.value.kind === "single" && packet.value.message.kind === "request") methods.push(packet.value.message.method);
  }
  return methods;
}
