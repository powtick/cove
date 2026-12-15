// The aggregator behind the gateway (docs/architecture/overview.md): each client connection is one aggregator
// client connection. What the gateway lets through goes in as that connection's bytes; what the aggregator sends it
// comes back to the gateway, which looks at answers before the client sees them.
import type { Aggregator } from "@agent-bridge/aggregator";
import type { Clients } from "@agent-bridge/bridge";

import { closeReasonCode, type Logger } from "../../shared/log.js";
import type { Upstream, UpstreamSink } from "./transport.js";

export class AggregatorUpstream implements Upstream {
  readonly #aggregator: () => Aggregator;
  readonly #sinks = new Map<string, UpstreamSink>();
  /** The aggregator's side: give this as `AggregatorIo.clients`. */
  readonly clients: Clients = {
    send: (conn, bytes) => this.#sinks.get(conn)?.frame(bytes),
    close: (conn, reason) => {
      this.log.info("aggregator_client_closed", { conn, reason: closeReasonCode(reason) });
      const sink = this.#sinks.get(conn);
      this.#sinks.delete(conn);
      return sink?.closed(reason);
    },
  };

  /** `aggregator` is late-bound: the aggregator is made with these clients. */
  constructor(
    aggregator: () => Aggregator,
    private readonly log: Logger,
  ) {
    this.#aggregator = aggregator;
  }

  async open(conn: string, sink: UpstreamSink): Promise<void> {
    this.#sinks.set(conn, sink);
    await this.#aggregator().onClientConnected(conn);
  }

  send(conn: string, bytes: Uint8Array): Promise<void> {
    return this.#aggregator().onClientBytes(conn, bytes);
  }

  async close(conn: string): Promise<void> {
    if (!this.#sinks.delete(conn)) return;
    await this.#aggregator().onClientClosed(conn);
  }
}
