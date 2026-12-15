// The hub's own connection to the aggregator (docs/architecture/boundary.md “Creating a session”): session create, resume and
// the archive mark are ABP calls the hub makes as itself, after its own checks, so they do not pass the gateway's
// client policy. It also carries the gateway's already-authorized, single-reply CLI methods. The connection is
// opened and initialized on first use, opened again after the aggregator dropped it.
import type { AggregatorEngine } from "@agent-bridge/aggregator";
import { isJsonObject, type JsonObject, PROTOCOL_VERSION } from "@agent-bridge/protocol";
import { encodeFrame, type Frame, FrameDecoder, FrameKind, type Response } from "@agent-bridge/wire";

import type { NodeAnswer } from "../handlers/context.js";
import type { HubAbp, HubAbpMethod } from "../sessions/deps.js";
import { abpErrorName, callFrame, errorFrame, type Params, readUpstream, resultFrame } from "./frames.js";
import type { Upstream } from "./transport.js";

type Answer = Response | undefined;
type Dispatched = { readonly answer: Promise<Answer> };

/** One open connection: its id and the calls waiting for an answer on it. */
interface SelfConnection {
  readonly id: string;
  readonly decoder: FrameDecoder;
  readonly waiting: Map<number, (answer: Answer) => void>;
  readonly observe?: ((frame: Frame) => void) | undefined;
  closed: boolean;
}

export class HubSelf implements HubAbp {
  readonly #upstream: Upstream;
  readonly #engine: () => AggregatorEngine;
  readonly #client: { readonly name: string; readonly version: string };
  #conn: Promise<SelfConnection> | undefined;
  /** The connection `#conn` resolved to, while it is open. */
  #current: SelfConnection | undefined;
  #opened = 0;
  #nextId = 1;

  /** `upstream` is the aggregator's side as the gateway reaches it, unwrapped. */
  constructor(upstream: Upstream, engine: () => AggregatorEngine, client: { readonly name: string; readonly version: string }) {
    this.#upstream = upstream;
    this.#engine = engine;
    this.#client = client;
  }

  /**
   * `unreachable` when the session's node is not connected and nothing was sent. Once sent, an answer of
   * `host_unreachable` means the node went away meanwhile: `lost`. The archive mark goes even to an offline node's
   * hosted session (the aggregator keeps it for later), so it is never held back here.
   */
  async call(method: HubAbpMethod, params: JsonObject): Promise<NodeAnswer> {
    const host = this.#hostOf(params);
    const checked = method !== "session/set_meta" && host !== undefined;
    if (checked && !this.#connected(host)) return { kind: "unreachable" };
    const { answer } = await this.dispatch(method, params);
    const reply = await answer;
    return answerOf(reply, checked);
  }

  async scoped<T>(work: (peer: ScopedPeer) => Promise<T>, observe?: (frame: Frame) => void): Promise<T> {
    const conn = await this.#open(observe);
    try {
      return await work({
        call: async (method, params) => (conn.closed ? { kind: "lost" } : answerOf(await (await this.#send(conn, method, params)).answer, false)),
        input: (channel, bytes) => this.#upstream.send(conn.id, encodeFrame(FrameKind.TerminalInput, channel, bytes)),
      });
    } finally {
      this.#closed(conn);
      await this.#upstream.close(conn.id);
    }
  }

  /** Closes the connection; calls still waiting are `lost`. */
  async close(): Promise<void> {
    const conn = this.#current;
    this.#current = undefined;
    this.#conn = undefined;
    if (conn === undefined || conn.closed) return;
    this.#closed(conn);
    await this.#upstream.close(conn.id);
  }

  #hostOf(params: JsonObject): string | undefined {
    if (typeof params.host === "string") return params.host;
    return typeof params.session === "string" ? this.#engine().hostOf(params.session) : undefined;
  }

  #connected(host: string): boolean {
    return this.#engine()
      .hosts()
      .some((h) => h.host.id === host && h.status === "connected");
  }

  /** Hands a request to the aggregator; waiting for its reply is separate from dispatch. */
  async dispatch(method: string, params: Params | undefined): Promise<Dispatched> {
    const conn = await this.#connection();
    return conn.closed ? { answer: Promise.resolve(undefined) } : this.#send(conn, method, params);
  }

  async #send(conn: SelfConnection, method: string, params: Params | undefined): Promise<Dispatched> {
    const id = this.#nextId++;
    const answered = new Promise<Answer>((resolve) => conn.waiting.set(id, resolve));
    try {
      await this.#upstream.send(conn.id, callFrame(id, method, params));
    } catch (error) {
      conn.waiting.delete(id);
      throw error;
    }
    return { answer: answered };
  }

  #connection(): Promise<SelfConnection> {
    this.#conn ??= this.#open().then(
      (conn) => {
        this.#current = conn;
        return conn;
      },
      (error: unknown) => {
        this.#conn = undefined;
        throw error;
      },
    );
    return this.#conn;
  }

  async #open(observe?: (frame: Frame) => void): Promise<SelfConnection> {
    const conn: SelfConnection = { id: `hub-self-${++this.#opened}`, decoder: new FrameDecoder(), waiting: new Map(), closed: false, observe };
    await this.#upstream.open(conn.id, {
      frame: (bytes) => this.#received(conn, bytes),
      closed: () => this.#dropped(conn),
    });
    const { answer } = await this.#send(conn, "initialize", { protocol_versions: [PROTOCOL_VERSION], client: { ...this.#client }, capabilities: { "session.status@1": {} } });
    const init = await answer;
    if (init === undefined || !("result" in init)) {
      this.#closed(conn);
      await this.#upstream.close(conn.id);
      throw new Error(`the aggregator refused the hub's own connection: ${JSON.stringify(init)}`);
    }
    return conn;
  }

  async #received(conn: SelfConnection, bytes: Uint8Array): Promise<void> {
    for (const frame of conn.decoder.push(bytes).frames) {
      conn.observe?.(frame);
      const out = readUpstream(frame);
      if (out.kind === "request") {
        const { id, method } = out.message;
        await this.#upstream.send(conn.id, method === "ping" ? resultFrame(id, {}) : errorFrame(id, "method_not_found"));
        continue;
      }
      if (out.kind !== "response" || typeof out.message.id !== "number") continue;
      const resolve = conn.waiting.get(out.message.id);
      if (resolve === undefined) continue;
      conn.waiting.delete(out.message.id);
      resolve(out.message);
    }
  }

  /** The aggregator dropped the connection: the next call opens another. */
  #dropped(conn: SelfConnection): void {
    this.#closed(conn);
    if (this.#current !== conn) return;
    this.#current = undefined;
    this.#conn = undefined;
  }

  #closed(conn: SelfConnection): void {
    conn.closed = true;
    for (const resolve of conn.waiting.values()) resolve(undefined);
    conn.waiting.clear();
  }
}

export interface ScopedPeer {
  call(method: string, params: JsonObject): Promise<NodeAnswer>;
  input(channel: number, bytes: Uint8Array): Promise<void>;
}

function answerOf(reply: Answer, checked: boolean): NodeAnswer {
  if (reply === undefined) return { kind: "lost" };
  if ("result" in reply) return { kind: "ok", result: reply.result };
  const data = isJsonObject(reply.error.data) ? reply.error.data : {};
  const name = abpErrorName(data);
  if (name === "host_unreachable") return checked ? { kind: "lost" } : { kind: "unreachable" };
  return { kind: "error", name, data };
}
