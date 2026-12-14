// The WebSocket clients connect to: ABP frames as binary messages on `/abp`,
// exactly what a product's client gets.
//
// Access: on a loopback address, requests must name a loopback host (so a
// web page cannot reach the server through DNS rebinding), and a browser may
// connect only from a loopback origin. On any other address a random token
// is required, as `?token=`.
import { timingSafeEqual } from "node:crypto";

/** One client connection, as the server hands it to the bridge side. */
export interface ClientSink {
  /** Resolves once the socket can take more (at once, unless its send buffer is full). */
  send(bytes: Uint8Array): Promise<void> | void;
  close(reason: string): void;
}

/** What the server calls for client connections. */
export interface ClientEndpoint {
  open(conn: string, sink: ClientSink): void;
  message(conn: string, bytes: Uint8Array): void;
  close(conn: string): void;
}

export interface ClientServerOptions {
  readonly host: string;
  readonly port: number;
  readonly endpoint: ClientEndpoint;
  /** Access token. Required when `host` is not a loopback address. */
  readonly token?: string;
}

export interface ClientServer {
  /** WebSocket address clients connect to (with `?token=` when one is required). */
  readonly url: string;
  readonly port: number;
  stop(): Promise<void>;
}

/** Path of the ABP WebSocket. */
export const ABP_PATH = "/abp";

const LOOPBACK_NAMES = new Set(["localhost", "::1", "[::1]"]);

/** Whether `host` (a name or an address) only reaches this machine. */
export function isLoopback(host: string): boolean {
  return LOOPBACK_NAMES.has(host) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** A random token (192 bits, base64url). */
export function newToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
}

function sameSecret(given: string, expected: string): boolean {
  const x = Buffer.from(given);
  const y = Buffer.from(expected);
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/** The host name of a `Host` header (`[::1]:80` → `[::1]`, `localhost:80` → `localhost`). */
function hostname(hostHeader: string): string {
  if (hostHeader.startsWith("[")) return hostHeader.slice(0, hostHeader.indexOf("]") + 1);
  return hostHeader.replace(/:\d+$/, "");
}

/** Why a request is refused, or `undefined` when it may connect. */
export function refusal(request: Request, options: { loopback: boolean; token?: string }): string | undefined {
  const url = new URL(request.url);
  if (options.loopback) {
    if (!isLoopback(hostname(request.headers.get("host") ?? ""))) return "the Host header must name a loopback address";
    const origin = request.headers.get("origin");
    if (origin !== null) {
      let originHost: string;
      try {
        originHost = new URL(origin).hostname;
      } catch {
        return "bad Origin header";
      }
      if (!isLoopback(originHost)) return "browser pages from other sites may not connect";
    }
  }
  if (options.token !== undefined) {
    const given = url.searchParams.get("token");
    if (given === null || !sameSecret(given, options.token)) return "missing or wrong token";
  }
  return undefined;
}

type SocketData = { conn: string; waiting: (() => void)[] };

/** Starts the WebSocket server. Throws when the port cannot be bound. */
export function startClientServer(options: ClientServerOptions): ClientServer {
  const loopback = isLoopback(options.host);
  if (!loopback && options.token === undefined) throw new Error("a token is required when listening beyond loopback");
  const access = { loopback, ...(options.token === undefined ? {} : { token: options.token }) };
  let nextConn = 1;

  const server = Bun.serve<SocketData>({
    hostname: options.host,
    port: options.port,
    development: false,
    fetch(req, srv) {
      const why = refusal(req, access);
      if (why !== undefined) return new Response(`forbidden: ${why}\n`, { status: 403 });
      if (new URL(req.url).pathname !== ABP_PATH) return new Response(`ABP clients connect to ${ABP_PATH} over WebSocket\n`, { status: 404 });
      return srv.upgrade(req, { data: { conn: `c${nextConn++}`, waiting: [] } }) ? undefined : new Response("WebSocket upgrade expected\n", { status: 426 });
    },
    websocket: {
      data: {} as SocketData,
      open(ws) {
        options.endpoint.open(ws.data.conn, {
          send: (bytes) => {
            // -1: queued behind a full send buffer; the bridge waits for the drain (backpressure).
            if (ws.send(bytes) !== -1) return;
            return new Promise<void>((resolve) => ws.data.waiting.push(resolve));
          },
          close: (reason) => ws.close(1000, reason.slice(0, 120)),
        });
      },
      message(ws, message) {
        // ABP frames are binary; a text message is not a frame and is dropped.
        if (typeof message !== "string") options.endpoint.message(ws.data.conn, new Uint8Array(message));
      },
      drain(ws) {
        for (const resolve of ws.data.waiting.splice(0)) resolve();
      },
      close(ws) {
        for (const resolve of ws.data.waiting.splice(0)) resolve();
        options.endpoint.close(ws.data.conn);
      },
    },
  });

  const shown = options.host === "0.0.0.0" || options.host === "::" ? "127.0.0.1" : options.host;
  const authority = `${shown.includes(":") && !shown.startsWith("[") ? `[${shown}]` : shown}:${server.port}`;
  return {
    url: `ws://${authority}${ABP_PATH}${options.token === undefined ? "" : `?token=${options.token}`}`,
    port: server.port ?? options.port,
    async stop() {
      await server.stop(true);
    },
  };
}
