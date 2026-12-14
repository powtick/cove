// `bun run dev aggregate <url>...`: one aggregator in front of several
// bridges (dev runs, or any ABP bridge reachable over WebSocket). Clients
// connect to the aggregator exactly as to one bridge and see every
// session. With `--mirror`, the aggregator keeps a copy of each bridge's
// sessions in a SQLite file and answers reads from it while a bridge is
// away.
import { Database } from "bun:sqlite";

import { Aggregator, AggregatorEngine, type Upstreams } from "@agent-bridge/aggregator";
import type { Clients } from "@agent-bridge/bridge";
import { ClientEngine } from "@agent-bridge/client";
import type { Host } from "@agent-bridge/protocol";

import { type ClientServer, type ClientSink, isLoopback, newToken, startClientServer } from "./server.js";
import { SqliteStore } from "./store/index.js";

export interface AggregateOptions {
  /** WebSocket addresses of the bridges (`ws://127.0.0.1:47501/abp`, with `?token=` when they want one). */
  readonly upstreams: readonly string[];
  readonly host: string;
  readonly port: number;
  /** Keep a copy of every bridge's sessions in this SQLite file. */
  readonly mirror?: string;
  /** How often time passes for the aggregator, in milliseconds. Default 250. */
  readonly tickMs?: number;
  /** How long to wait for a bridge to say who it is. Default 3000. */
  readonly probeMs?: number;
  /** Where to report bridges coming and going, and errors. Default nowhere. */
  readonly log?: (line: string) => void;
}

export interface AggregateRun {
  readonly aggregator: Aggregator;
  readonly server: ClientServer;
  /** The bridges, by the host each reported (its address when it reported none). */
  readonly hosts: readonly { readonly url: string; readonly host: Host }[];
  stop(): Promise<void>;
}

/** Asks a bridge who it is (`initialize`); `undefined` when it does not say or cannot be reached in time. */
export async function probeHost(url: string, timeoutMs: number): Promise<Host | undefined> {
  const engine = new ClientEngine();
  engine.tick(Date.now());
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const done = (host: Host | undefined) => {
      clearTimeout(timer);
      ws.close();
      resolve(host);
    };
    const timer = setTimeout(() => done(undefined), timeoutMs);
    ws.onopen = () => {
      for (const o of engine.initialize({ name: "abp-dev-aggregate" })) if (o.type === "send") ws.send(o.bytes);
    };
    ws.onmessage = (e) => {
      for (const o of engine.onBytes(new Uint8Array(e.data as ArrayBuffer))) if (o.type === "response") done(engine.initialized?.host);
    };
    ws.onerror = () => done(undefined);
  });
}

/** Starts the aggregator and its client WebSocket. */
export async function startAggregate(options: AggregateOptions): Promise<AggregateRun> {
  if (options.upstreams.length === 0) throw new Error("name at least one bridge address");
  const hosts = await Promise.all(
    options.upstreams.map(async (url) => ({ url, host: (await probeHost(url, options.probeMs ?? 3_000)) ?? { id: url.replace(/[?#].*$/, ""), name: url.replace(/[?#].*$/, "") } })),
  );
  const urlOf = new Map(hosts.map((h) => [h.host.id, h.url]));
  if (urlOf.size !== hosts.length) throw new Error("two addresses lead to the same bridge");

  // ---------------------------------------------------------------- upstream connections
  let aggregator: Aggregator | undefined;
  const sockets = new Map<string, WebSocket>();
  const upstreams: Upstreams = {
    open: (link, host) =>
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(urlOf.get(host.id)!);
        ws.binaryType = "arraybuffer";
        let opened = false;
        ws.onopen = () => {
          opened = true;
          sockets.set(link, ws);
          resolve();
        };
        ws.onmessage = (e) => void aggregator?.onLinkBytes(link, new Uint8Array(e.data as ArrayBuffer));
        ws.onclose = () => {
          if (!opened) return reject(new Error(`${host.id} cannot be reached`));
          if (sockets.delete(link)) void aggregator?.onLinkClosed(link, "closed");
        };
      }),
    send: (link, bytes) => sockets.get(link)?.send(bytes),
    close: (link) => {
      const ws = sockets.get(link);
      sockets.delete(link);
      ws?.close();
    },
  };

  // ---------------------------------------------------------------- clients
  const sinks = new Map<string, ClientSink>();
  const clients: Clients = {
    send: (conn, bytes) => sinks.get(conn)?.send(bytes),
    close: (conn, reason) => sinks.get(conn)?.close(reason),
  };
  const db = options.mirror === undefined ? undefined : new Database(options.mirror, { create: true });
  const store = db ? new SqliteStore(db) : undefined;
  aggregator = new Aggregator(new AggregatorEngine({ server: { name: "abp-dev-aggregate", version: "0.0.0" } }), {
    clients,
    upstreams,
    ...(store ? { store, forget: (session: string) => store.deleteSession(session) } : {}),
    clock: { now: Date.now },
  });
  const log = options.log;
  if (log) {
    aggregator.onNotice((notice) => {
      if (notice.kind === "host_changed") log(`${notice.host.host.id} ${notice.host.status}`);
      else if (notice.kind === "error") log(`${notice.code}: ${notice.message}`);
    });
  }
  // The bridges connect independently: wait for all of them, not one after another.
  await Promise.all(hosts.map(({ host }) => aggregator!.addUpstream({ host, ...(store ? { mirror: true } : {}) })));

  let server: ClientServer;
  try {
    server = startClientServer({
      host: options.host,
      port: options.port,
      ...(isLoopback(options.host) ? {} : { token: newToken() }),
      endpoint: {
        open(conn, sink) {
          sinks.set(conn, sink);
          void aggregator!.onClientConnected(conn);
        },
        message: (conn, bytes) => void aggregator!.onClientBytes(conn, bytes),
        close(conn) {
          sinks.delete(conn);
          void aggregator!.onClientClosed(conn);
        },
      },
    });
  } catch (error) {
    for (const ws of sockets.values()) ws.close();
    db?.close();
    throw error;
  }
  const tick = setInterval(() => void aggregator!.tick(), options.tickMs ?? 250);
  return {
    aggregator,
    server,
    hosts,
    async stop() {
      clearInterval(tick);
      await server.stop();
      for (const ws of sockets.values()) ws.close();
      sockets.clear();
      await aggregator!.idle();
      db?.close();
    },
  };
}
