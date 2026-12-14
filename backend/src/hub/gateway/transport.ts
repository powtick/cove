// What the gateway is wired to (docs/architecture/operations.md §1): the connections it answers and the
// aggregator behind it. The transports implement these — the client WebSocket, the contract tests' in-process
// peer — so nothing in the gateway opens a socket.

import type { Principal } from "./policy/index.js";

/** Where a client connection's frames go. */
export interface ClientSink {
  /** One or more whole ABP frames. Resolves once the transport has taken them, so backpressure reaches the gateway. */
  send(bytes: Uint8Array): Promise<void> | void;
  close(reason: string): Promise<void> | void;
}

/** What the authenticated transport established about a connection; none of it comes from the requests. */
export interface ConnectionInfo {
  /** This connection's id: in logs, in the aggregator, and in `SessionStatus.typing`. */
  readonly id: string;
  readonly principal: Principal;
  /** A client's kind, for the `min_client` check of `initialize`. */
  readonly client_kind?: "desktop" | "ios" | undefined;
}

/** The aggregator as the gateway uses it: one aggregator connection per client connection. */
export interface Upstream {
  /** Opens this connection's side of the aggregator; its frames arrive on `sink`. */
  open(conn: string, sink: UpstreamSink): Promise<void>;
  /** Whole frames the policy let through, stamped where the method stamps. */
  send(conn: string, bytes: Uint8Array): Promise<void>;
  close(conn: string): Promise<void>;
}

export interface UpstreamSink {
  /** Bytes from the aggregator for this connection: whole frames, possibly several. */
  frame(bytes: Uint8Array): Promise<void> | void;
  /** The aggregator dropped the connection. */
  closed(reason: string): Promise<void> | void;
}
