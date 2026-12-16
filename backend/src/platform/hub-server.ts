// The hub's one listener: HTTPS for its routes and WSS for its sockets, on the hub's own self-signed certificate
// (docs/architecture/deployment.md “Networking and TLS”). Nothing here knows the routes: `route` says whether a
// request gets a response or becomes a socket, and `sockets` hears what then happens on each socket.
import { HUB_IDLE_TIMEOUT_S } from "../shared/constants.js";

/** A socket the listener accepted, as the hub sees it. */
export interface ServedSocket {
  /** Resolves once the socket has taken the bytes: at once, or after a drain when its send buffer was full. */
  sendBinary(bytes: Uint8Array): Promise<void> | void;
  sendText(text: string): Promise<void> | void;
  close(code: number, reason: string): void;
}

/** What happens on the sockets: called in the order it happens on each socket, never awaited. */
export interface SocketEvents<T> {
  opened(socket: ServedSocket, data: T): void;
  text(data: T, text: string): void;
  binary(data: T, bytes: Uint8Array): void;
  closed(data: T, code: number, reason: string): void;
}

/** A request's fate: an HTTP response, or a WebSocket carrying `upgrade`. */
export type Served<T> = Response | { readonly upgrade: T };

export interface HubListenOptions<T> {
  readonly hostname: string;
  /** `0` picks a free port (tests). */
  readonly port: number;
  /** PEM text. */
  readonly tls: { readonly cert: string; readonly key: string };
  /** The largest WebSocket message taken; a bigger one closes the socket. */
  readonly maxMessageBytes: number;
  /** The largest request body taken (attachment uploads). */
  readonly maxBodyBytes: number;
  /** `address` is the peer's IP. A route with its own deadline may suspend the idle timeout until it responds. */
  route(request: Request, address: string, suspendIdleTimeout: () => void): Promise<Served<T>>;
  readonly sockets: SocketEvents<T>;
}

export interface HubListener {
  readonly port: number;
  /** Stops taking connections and closes the open ones. */
  stop(): Promise<void>;
}

interface SocketState<T> {
  readonly data: T;
  readonly drained: (() => void)[];
}

/** WebSocket close code for a socket closed on purpose (RFC 6455 §7.4.1). */
export const NORMAL_CLOSURE = 1000;
/** Close reasons are at most 123 bytes; ours are short names. */
const MAX_REASON_CHARS = 120;

export function listenHub<T>(options: HubListenOptions<T>): HubListener {
  const server = Bun.serve<SocketState<T>>({
    hostname: options.hostname,
    port: options.port,
    development: false,
    idleTimeout: HUB_IDLE_TIMEOUT_S,
    tls: { cert: options.tls.cert, key: options.tls.key },
    maxRequestBodySize: options.maxBodyBytes,
    async fetch(request, srv) {
      const address = srv.requestIP(request)?.address ?? "";
      let suspended = false;
      const served = await options.route(request, address, () => {
        srv.timeout(request, 0);
        suspended = true;
      });
      if (served instanceof Response) {
        if (served.headers.get("content-type") === "text/event-stream") srv.timeout(request, 0);
        else if (suspended) srv.timeout(request, HUB_IDLE_TIMEOUT_S);
        return served;
      }
      if (srv.upgrade(request, { data: { data: served.upgrade, drained: [] } })) return undefined;
      return new Response("WebSocket upgrade expected\n", { status: 426 });
    },
    websocket: {
      maxPayloadLength: options.maxMessageBytes,
      perMessageDeflate: false,
      open(ws) {
        const state = ws.data;
        const after = (sent: number): Promise<void> | undefined => (sent === -1 ? new Promise<void>((resolve) => state.drained.push(resolve)) : undefined);
        options.sockets.opened(
          {
            sendBinary: (bytes) => after(ws.sendBinary(bytes)),
            sendText: (text) => after(ws.sendText(text)),
            close: (code, reason) => ws.close(code, reason.slice(0, MAX_REASON_CHARS)),
          },
          state.data,
        );
      },
      message(ws, message) {
        if (typeof message === "string") options.sockets.text(ws.data.data, message);
        else options.sockets.binary(ws.data.data, new Uint8Array(message));
      },
      drain(ws) {
        for (const resolve of ws.data.drained.splice(0)) resolve();
      },
      close(ws, code, reason) {
        for (const resolve of ws.data.drained.splice(0)) resolve();
        options.sockets.closed(ws.data.data, code, reason);
      },
    },
  });
  return {
    port: server.port ?? options.port,
    async stop() {
      await server.stop(true);
    },
  };
}
