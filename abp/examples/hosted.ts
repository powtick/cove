/**
 * A hub that keeps every machine's data: each machine runs its bridge on a
 * shipped store (an outbox, nothing else) and dials the hub itself, so it
 * works behind NAT; the hub's aggregator hosts the machine's store in the
 * hub's own Store (PostgreSQL, for example) and opens its links to the
 * machine over the connection the machine dialled.
 *
 * - On the machine: `Machine` wires a `Bridge` on a `ShippedStore` to one
 *   connection to the hub (a WebSocket, say), over which the aggregator's
 *   links run: `open`, `data` and `close` messages carry them.
 * - On the hub: `MachineLinks` is the aggregator's `Upstreams`: it opens the
 *   aggregator's links over the connection of the machine they are for, and
 *   tells the aggregator when a machine dialled in.
 * - `LineOutbox` is an outbox on a file of lines: what a machine keeps.
 */
import type { Aggregator, Upstreams } from "@agent-bridge/aggregator";
import { type AgentFs, Bridge, type BridgeEngine, type Clock, type Outbox, type OutboxContents, type OutboxRecord, ShippedStore, type Terminals } from "@agent-bridge/bridge";
import type { Host } from "@agent-bridge/protocol";

// ------------------------------------------------------------------ the connection between a machine and the hub

/** What goes over a machine's one connection to the hub: the aggregator's links, multiplexed. */
export type TunnelMessage =
  /** The hub opens a link to the machine: to the bridge's clients, or (`store`) to its shipped store. */
  { readonly t: "open"; readonly link: string; readonly kind?: "store" } | { readonly t: "data"; readonly link: string; readonly bytes: Uint8Array } | { readonly t: "close"; readonly link: string };

/** One end of a machine's connection to the hub, as the product's transport gives it. */
export interface Tunnel {
  send(message: TunnelMessage): void;
}

// ------------------------------------------------------------------ the machine

/** A file of lines, appended to and rewritten whole (the product's file I/O). */
export interface LineFile {
  readLines(): Promise<string[]>;
  /** Appends lines; resolves once they are on disk (fsync). */
  appendLines(lines: readonly string[]): Promise<void>;
  /** Replaces the whole file (write a new one, then rename it over the old one). */
  replaceLines(lines: readonly string[]): Promise<void>;
}

/**
 * An outbox on two files: the records, one line each (`<n> <json>`), and
 * the checkpoint. A checkpoint rewrites the checkpoint file, then the
 * records that are left.
 */
export class LineOutbox implements Outbox {
  constructor(
    readonly records: LineFile,
    readonly checkpointFile: LineFile,
  ) {}

  async read(): Promise<OutboxContents> {
    const [checkpoint] = await this.checkpointFile.readLines();
    const records = (await this.records.readLines()).map((line) => {
      const space = line.indexOf(" ");
      return { n: Number(line.slice(0, space)), data: line.slice(space + 1) };
    });
    return { ...(checkpoint === undefined ? {} : { checkpoint }), records };
  }

  append(records: readonly OutboxRecord[]): Promise<void> {
    return this.records.appendLines(records.map((r) => `${r.n} ${r.data}`));
  }

  async checkpoint(checkpoint: string, through: number): Promise<void> {
    await this.checkpointFile.replaceLines([checkpoint]);
    const left = (await this.records.readLines()).filter((line) => Number(line.slice(0, line.indexOf(" "))) > through);
    await this.records.replaceLines(left);
  }
}

/** What a machine's product does itself. */
export interface MachineIo {
  readonly host: Host;
  readonly outbox: Outbox;
  readonly fs: AgentFs;
  readonly terminals: Terminals;
  readonly clock: Clock;
}

/**
 * A machine of the hub: its bridge keeps nothing but the outbox, and every
 * connection to it comes from the hub over the one the machine dialled. It
 * starts without the hub: heads come from the outbox, and what it records
 * meanwhile waits there.
 */
export class Machine {
  readonly store: ShippedStore;
  readonly bridge: Bridge;
  #tunnel: Tunnel | undefined;
  /** Links the hub opened, and what each reaches. */
  readonly #links = new Map<string, "store" | "client">();

  private constructor(store: ShippedStore, io: MachineIo, engine: BridgeEngine) {
    this.store = store;
    this.bridge = new Bridge(engine, {
      store,
      fs: io.fs,
      terminals: io.terminals,
      // A client of the bridge is a link the hub opened: what the bridge sends goes back over the tunnel.
      clients: {
        send: (conn, bytes) => this.#tunnel?.send({ t: "data", link: conn, bytes }),
        close: (conn) => this.#closed(conn, true),
      },
      clock: io.clock,
    });
  }

  /** Starts on the outbox: `engine` is the bridge's engine, with `host` set to `io.host` (the hub finds the machine's sessions by it). */
  static async start(io: MachineIo, engine: BridgeEngine): Promise<Machine> {
    return new Machine(await ShippedStore.open(io.outbox, { host: io.host.id, clock: io.clock }), io, engine);
  }

  /** The machine dialled the hub (and authenticated with the product's own credentials). */
  dialled(tunnel: Tunnel): void {
    this.#tunnel = tunnel;
  }

  /** A message from the hub. */
  received(message: TunnelMessage): void {
    switch (message.t) {
      case "open":
        this.#links.set(message.link, message.kind === "store" ? "store" : "client");
        if (message.kind === "store") {
          this.store.connected(
            (bytes) => this.#tunnel?.send({ t: "data", link: message.link, bytes }),
            () => this.#closed(message.link, true),
          );
        } else void this.bridge.onClientConnected(message.link);
        return;
      case "data":
        if (this.#links.get(message.link) === "store") this.store.received(message.bytes);
        else if (this.#links.has(message.link)) void this.bridge.onClientBytes(message.link, message.bytes);
        return;
      case "close":
        return this.#closed(message.link, false);
    }
  }

  /** The connection to the hub dropped: every link over it is gone. The machine dials again on its own schedule. */
  hangUp(): void {
    this.#tunnel = undefined;
    for (const link of [...this.#links.keys()]) this.#closed(link, false);
  }

  #closed(link: string, tell: boolean): void {
    const kind = this.#links.get(link);
    if (!kind) return;
    this.#links.delete(link);
    if (kind === "store") this.store.disconnected();
    else void this.bridge.onClientClosed(link);
    if (tell) this.#tunnel?.send({ t: "close", link });
  }

  /** Call regularly, every few hundred milliseconds. */
  tick(): void {
    void this.bridge.tick();
    this.store.tick();
  }
}

// ------------------------------------------------------------------ the hub

/**
 * The aggregator's `Upstreams` on a hub whose machines dial in: a link is
 * opened over the connection of the machine it is for, and fails while that
 * machine is not connected (the aggregator tries again by itself, and at
 * once when the machine dials in).
 */
export class MachineLinks {
  readonly #tunnels = new Map<string, Tunnel>();
  readonly #links = new Map<string, string>();
  #aggregator: Aggregator | undefined;

  /** The aggregator these links are for. */
  serve(aggregator: Aggregator): Upstreams {
    this.#aggregator = aggregator;
    return {
      open: async (link, host, kind) => {
        const tunnel = this.#tunnels.get(host.id);
        if (!tunnel) throw new Error(`${host.id} is not connected`);
        this.#links.set(link, host.id);
        tunnel.send({ t: "open", link, ...(kind === undefined ? {} : { kind }) });
      },
      send: (link, bytes) => {
        const host = this.#links.get(link);
        if (host !== undefined) this.#tunnels.get(host)?.send({ t: "data", link, bytes });
      },
      close: (link) => {
        const host = this.#links.get(link);
        this.#links.delete(link);
        if (host !== undefined) this.#tunnels.get(host)?.send({ t: "close", link });
      },
    };
  }

  /** A machine dialled in (the product authenticated it as `host`): the aggregator connects to it now. */
  async dialledIn(host: string, tunnel: Tunnel): Promise<void> {
    this.#tunnels.set(host, tunnel);
    await this.#aggregator?.retryUpstream(host);
  }

  /** A message from a machine. */
  received(message: TunnelMessage): void {
    if (message.t === "data") void this.#aggregator?.onLinkBytes(message.link, message.bytes);
    else if (message.t === "close" && this.#links.delete(message.link)) void this.#aggregator?.onLinkClosed(message.link, "closed by the machine");
  }

  /** A machine's connection dropped: every link over it is gone. */
  async hungUp(host: string): Promise<void> {
    this.#tunnels.delete(host);
    for (const [link, h] of [...this.#links]) {
      if (h !== host) continue;
      this.#links.delete(link);
      await this.#aggregator?.onLinkClosed(link, "the machine hung up");
    }
  }
}
