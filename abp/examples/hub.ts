/**
 * A hub: one aggregator in front of the bridges of several machines, and a
 * product feature that needs every session's events (here a task ledger:
 * finished turns per session). The feature runs in the hub's process as an
 * internal client of the aggregator and subscribes like any other client;
 * no other mechanism is needed.
 */
import { Aggregator, AggregatorEngine, type Upstreams } from "@agent-bridge/aggregator";
import type { Clients, Store } from "@agent-bridge/bridge";
import { ClientEngine, type ClientOutput } from "@agent-bridge/client";
import type { Host } from "@agent-bridge/protocol";

/** What the hub's product does itself: its transports, its store (for mirrors, and for the machines whose stores it hosts), its clock. */
export interface HubIo {
  /** Connections to the machines' bridges (a WebSocket each, with the product's own authentication); they hand what arrives to the aggregator. */
  readonly upstreams: (aggregator: Aggregator) => Upstreams;
  /** The hub's remote clients (phones, desktops); the ledger is not one of them. */
  readonly clients: Clients;
  readonly store: Store;
  now(): number;
}

/** The connection id of the internal client. */
const LEDGER = "hub-ledger";

/** Starts the aggregator and the ledger, and puts the machines' bridges behind it. */
export async function startHub(io: HubIo, machines: readonly { host: Host; mirror?: boolean; hosted?: boolean }[]): Promise<{ aggregator: Aggregator; ledger: Ledger }> {
  let ledger: Ledger | undefined;
  let upstreams: Upstreams | undefined;
  const aggregator: Aggregator = new Aggregator(new AggregatorEngine({ server: { name: "atrium-hub", version: "1.0.0" } }), {
    upstreams: {
      open: (link, host, kind) => upstreams!.open(link, host, kind),
      send: (link, bytes) => upstreams!.send(link, bytes),
      close: (link, reason) => upstreams!.close(link, reason),
    },
    clients: {
      // The ledger's bytes stay in the process; everyone else's go out.
      send: (conn, bytes) => (conn === LEDGER ? ledger!.received(bytes) : io.clients.send(conn, bytes)),
      close: (conn, reason) => (conn === LEDGER ? undefined : io.clients.close(conn, reason)),
    },
    store: io.store,
    clock: { now: io.now },
  });
  upstreams = io.upstreams(aggregator);
  ledger = new Ledger((bytes) => void aggregator.onClientBytes(LEDGER, bytes), io.now);
  // A hosted machine keeps no store: the hub's store keeps its data (`examples/hosted.ts`).
  for (const machine of machines) await aggregator.addUpstream({ host: machine.host, ...(machine.mirror ? { mirror: true } : {}), ...(machine.hosted ? { hosted: true } : {}) });
  await aggregator.onClientConnected(LEDGER);
  ledger.start();
  return { aggregator, ledger };
}

/** One line of the ledger. */
export interface LedgerEntry {
  readonly host?: string;
  readonly finished: number;
  readonly lastReply?: string;
}

/**
 * The task ledger: lists every session of every machine, watches the list,
 * subscribes to each session and counts its finished turns. A session that
 * must start over (its machine went away) is subscribed again once the list
 * shows the machine back.
 */
export class Ledger {
  readonly engine = new ClientEngine({ requestTimeoutMs: 60_000 });
  /** Finished turns by session, and what the ledger shows of each. */
  readonly #finished = new Map<string, Set<string>>();
  readonly #lines = new Map<string, LedgerEntry>();
  /** Sessions subscribed, or being subscribed. */
  readonly #following = new Set<string>();
  /** Subscriptions waiting for their answer, by request. */
  readonly #subscribing = new Map<number | string, string>();

  constructor(
    readonly send: (bytes: Uint8Array) => void,
    readonly now: () => number,
  ) {}

  /** The ledger: one line per session it has seen work in. */
  get entries(): ReadonlyMap<string, LedgerEntry> {
    return this.#lines;
  }

  start(): void {
    this.#do(this.engine.tick(this.now()));
    this.#do(this.engine.initialize({ name: "ledger" }));
    this.#list();
  }

  /** Bytes from the aggregator. */
  received(bytes: Uint8Array): void {
    this.#do(this.engine.onBytes(bytes));
  }

  #list(): void {
    this.#do(this.engine.command({ method: "sessions/list", params: { archived: "all", limit: 500 } }));
    this.#do(this.engine.command({ method: "sessions/watch", params: { watch: true } }));
  }

  #do(outputs: readonly ClientOutput[]): void {
    for (const o of outputs) {
      switch (o.type) {
        case "send":
          this.send(o.bytes);
          break;
        case "list_changed":
          for (const summary of this.engine.list()) if (!this.#following.has(summary.id) && summary.state.presence !== "unknown") this.#subscribe(summary.id);
          break;
        case "list_reset":
          this.#list();
          break;
        case "session_changed":
          this.#count(o.session);
          break;
        case "resync":
          // Start over now; if the machine is away, once the list shows it back.
          this.#subscribe(o.session);
          break;
        case "response": {
          const session = this.#subscribing.get(o.request);
          this.#subscribing.delete(o.request);
          if (session !== undefined && !o.outcome.ok) this.#following.delete(session);
          break;
        }
        default:
          break;
      }
    }
  }

  #subscribe(session: string): void {
    this.#following.add(session);
    // Only new work matters to a ledger: no turns in the snapshot.
    const outputs = this.engine.command({ method: "session/subscribe", params: { session, tail_turns: 0 } });
    for (const o of outputs) if (o.type === "send" && o.request !== undefined) this.#subscribing.set(o.request, session);
    this.#do(outputs);
  }

  #count(session: string): void {
    const snapshot = this.engine.session(session);
    if (!snapshot) return;
    let finished = this.#finished.get(session);
    if (!finished) {
      finished = new Set();
      this.#finished.set(session, finished);
    }
    // Turns are in order and only the last can still run: count the finished ones at the end.
    for (let i = snapshot.turns.length - 1; i >= 0; i--) {
      const turn = snapshot.turns[i]!;
      if (turn.status !== "completed") continue;
      if (finished.has(turn.id)) break;
      finished.add(turn.id);
    }
    if (finished.size === 0) return;
    let reply: (typeof snapshot.items)[number] | undefined;
    for (let i = snapshot.items.length - 1; i >= 0; i--) {
      if (snapshot.items[i]!.body.type === "agent_message") {
        reply = snapshot.items[i];
        break;
      }
    }
    const known = this.#lines.get(session);
    const lastReply = reply ? (reply.body as { text: string }).text : known?.lastReply;
    this.#lines.set(session, { ...(snapshot.session.host ? { host: snapshot.session.host.id } : {}), finished: finished.size, ...(lastReply === undefined ? {} : { lastReply }) });
  }
}
