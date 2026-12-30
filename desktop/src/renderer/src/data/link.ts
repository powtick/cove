// One domain's ABP connection as the renderer runs it (docs/architecture/api.md §2): the main process carries
// the bytes of a pinned WebSocket and numbers each connection (`link`); here every new link gets a fresh ABP
// ClientEngine, `initialize` and `_cove/hello`, and only then takes requests. Requests are promises; what the
// hub pushes comes out as events. The transport and the clock come in from outside, so tests drive both.

import { ClientEngine, type ClientOutput } from "@agent-bridge/client";
import { type Command, isJsonObject, type JsonObject, type JsonValue } from "@agent-bridge/protocol";
import { ClosingReasonSchema, COVE_API_VERSION, HelloParamsSchema, HelloResultSchema, SessionLaunchProgressSchema } from "@cove/backend/ops";
import type * as z from "zod";
import type { LinkState } from "../../../shared/bridge";
import { Launches } from "./launch";

export type Hello = z.infer<typeof HelloResultSchema>;

/** The main process's half, for one domain (HubBridge, bound to its hub id). */
export interface LinkTransport {
  send(link: number, bytes: Uint8Array): void;
  /** The hub said why it closes `link` (HubBridge.closing). */
  closing(link: number, reason: string): void;
  /** `link` cannot be used (its byte stream broke, its handshake failed): close it and reconnect after the backoff. */
  drop(link: number): void;
}

export interface LinkClock {
  now(): number;
  /** Calls `fn` every `ms` until the result is called. */
  every(ms: number, fn: () => void): () => void;
}

/**
 * A failed request: the contract's error name (`ops/errors.ts`) with its fields, or one of the link's own:
 * `not_connected` (no link ready), `connection_lost` (the link went with the request in flight: a write's
 * result is unknown), `timed_out`, `bad_response` (an answer the contract does not allow).
 */
export class CoveError extends Error {
  override readonly name: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly retryable: boolean;

  constructor(name: string, data: Readonly<Record<string, unknown>> = {}, retryable = false) {
    super(name);
    this.name = name;
    this.data = data;
    this.retryable = retryable;
  }
}

export type LinkEvent =
  /** A new link finished `initialize` and `_cove/hello`: subscribe again from the last cursors. */
  | { readonly kind: "ready"; readonly link: number; readonly hello: Hello }
  /** The ready link is gone; requests fail with `not_connected` until the next `ready`. */
  | { readonly kind: "down" }
  /**
   * The hub turned this App away at `_cove/hello`: `client_outdated`, or `unsupported_version` with no API in
   * common. `waits` when it is the hub that is older: the link keeps trying (with backoff) until it is updated.
   */
  | { readonly kind: "refused"; readonly error: CoveError; readonly waits: boolean }
  /** `_cove/connection/closing`: already passed on to the main process. */
  | { readonly kind: "closing"; readonly reason: string }
  /** Any other `_cove/*` notification. */
  | { readonly kind: "notification"; readonly method: string; readonly params: JsonValue | undefined }
  /** Session outputs of the engine (snapshots, streams, terminal), for the session page. */
  | { readonly kind: "engine"; readonly output: ClientOutput };

export interface LinkOptions {
  readonly transport: LinkTransport;
  readonly clock: LinkClock;
  readonly version: string;
  readonly emit: (event: LinkEvent) => void;
  /** How long a request may wait for its answer. */
  readonly timeoutMs?: number;
}

const TICK_MS = 1_000;
const CLOSING = "_cove/connection/closing";

interface Pending {
  resolve(value: JsonValue): void;
  reject(error: CoveError): void;
}

/** The contract's error out of a JSON-RPC error object: `data.name`, its fields, `retryable`. */
export function errorOf(error: { code: number; message: string; data?: JsonValue }): CoveError {
  const data = isJsonObject(error.data) ? error.data : {};
  const name = typeof data.name === "string" ? data.name : `rpc_${error.code}`;
  const { name: _name, retryable, ...fields } = data;
  return new CoveError(name, fields, retryable === true);
}

/**
 * Whether a handshake error turns this App away for good (`client`: it needs updating), until the hub is
 * updated (`hub`), or not at all (undefined: it may pass). `unsupported_version` says which by the APIs the
 * hub speaks: all older than this App's means the hub is behind (api.md §2).
 */
export function refusalOf(error: CoveError): "client" | "hub" | undefined {
  if (error.name === "client_outdated") return "client";
  if (error.name !== "unsupported_version") return undefined;
  const api = Array.isArray(error.data.api) ? error.data.api.filter((v): v is number => typeof v === "number") : [];
  return api.length > 0 && api.every((v) => v < COVE_API_VERSION) ? "hub" : "client";
}

export class DomainLink {
  readonly launches = new Launches();
  readonly #o: LinkOptions;
  #engine: ClientEngine | undefined;
  #link = 0;
  #ready = false;
  readonly #terminals = new Set<string>();
  readonly #pending = new Map<number, Pending>();
  #stopTick: (() => void) | undefined;

  constructor(options: LinkOptions) {
    this.#o = options;
  }

  /** The engine of the ready link: session snapshots live in it (session page). */
  get engine(): ClientEngine | undefined {
    return this.#ready ? this.#engine : undefined;
  }

  get ready(): boolean {
    return this.#ready;
  }

  /** A state of this domain's connection from the main process. */
  onState(state: LinkState): void {
    if (state.kind === "connected") {
      if (state.lanCandidate !== undefined) {
        const busy = !this.#ready || this.#link !== state.link || this.#pending.size || this.launches.store.getState().requests.size;
        for (const id of this.#terminals) if (this.#engine?.terminalChannel(id) === undefined) this.#terminals.delete(id);
        if (busy || this.#terminals.size) return this.#o.transport.drop(state.lanCandidate);
        return this.#start(state.lanCandidate);
      }
      if (state.link !== this.#link || !this.#engine) this.#start(state.link);
    } else this.#stop();
  }

  /** Bytes from the main process. */
  onFrame(link: number, bytes: Uint8Array): void {
    if (link !== this.#link || !this.#engine) return;
    this.#handle(this.#engine.onBytes(bytes));
  }

  /** A request on the ready link. */
  request(method: string, params: JsonObject = {}, timeoutMs?: number): Promise<JsonValue> {
    if (!this.#ready) return Promise.reject(new CoveError("not_connected"));
    return this.#call(method, params, timeoutMs);
  }

  /**
   * An ABP command on the ready link, through the engine so it keeps what the answer says (a subscription's
   * snapshot, a page of history). The promise has the plain result.
   */
  command(command: Command): Promise<JsonValue> {
    const engine = this.engine;
    if (!engine) return Promise.reject(new CoveError("not_connected"));
    if (command.method === "terminal/attach" || command.method === "terminal/take_control" || (command.method === "session/subscribe" && command.params.terminal))
      this.#terminals.add(command.params.session);
    return this.#await(engine.command(command));
  }

  /** Keystrokes for a terminal channel of the ready link. */
  terminalInput(channel: number, bytes: Uint8Array): void {
    const engine = this.engine;
    if (engine) this.#handle(engine.terminalInput(channel, bytes));
  }

  /** What came on the ready link cannot be kept up with: let it go and start over on a new one (after the backoff). */
  restart(): void {
    if (this.#engine) this.#drop(this.#link);
  }

  /** The window is going: no more ticks, nothing pending. */
  dispose(): void {
    this.#stop();
  }

  #start(link: number): void {
    this.#stop();
    this.#link = link;
    // The session page shows what the agent is doing right now and the text as it comes, where a host gives them.
    this.#engine = new ClientEngine({ requestTimeoutMs: this.#o.timeoutMs ?? 30_000, capabilities: { "session.status@1": {}, "stream.delta@1": {} } });
    this.#engine.tick(this.#o.clock.now());
    this.#stopTick = this.#o.clock.every(TICK_MS, () => {
      if (this.#engine) this.#handle(this.#engine.tick(this.#o.clock.now()));
    });
    this.#handshake(link).then(
      (hello) => {
        if (link !== this.#link) return;
        this.#ready = true;
        this.#o.emit({ kind: "ready", link, hello });
      },
      (error: CoveError) => {
        if (link !== this.#link || error.name === "connection_lost") return;
        const refused = refusalOf(error);
        if (refused) this.#o.emit({ kind: "refused", error, waits: refused === "hub" });
        // Anything else (a timeout, a busy or broken hub, an answer out of contract) may pass: try again later.
        if (refused !== "client") this.#drop(link);
      },
    );
  }

  /** Lets go of `link` and has the main process reconnect after its backoff. */
  #drop(link: number): void {
    this.#stop();
    this.#o.transport.drop(link);
  }

  async #handshake(link: number): Promise<Hello> {
    const engine = this.#engine;
    if (!engine) throw new CoveError("connection_lost");
    await this.#await(engine.initialize({ name: "cove-desktop", version: this.#o.version }));
    if (link !== this.#link) throw new CoveError("connection_lost");
    // The engine answers even an `initialize` result it could not read; it then has no `initialized`.
    if (!engine.initialized) throw new CoveError("bad_response", { method: "initialize" });
    const params = HelloParamsSchema.parse({ api: [COVE_API_VERSION], client: { kind: "desktop", version: this.#o.version } });
    const raw = await this.#call("_cove/hello", params);
    const hello = HelloResultSchema.safeParse(raw);
    if (!hello.success) throw new CoveError("bad_response", { method: "_cove/hello" });
    return hello.data;
  }

  #stop(): void {
    this.#stopTick?.();
    this.#stopTick = undefined;
    const wasReady = this.#ready;
    this.#engine = undefined;
    this.#ready = false;
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    this.#terminals.clear();
    this.launches.disconnected();
    for (const p of pending) p.reject(new CoveError("connection_lost"));
    if (wasReady) this.#o.emit({ kind: "down" });
  }

  #call(method: string, params: JsonObject, timeoutMs?: number): Promise<JsonValue> {
    const engine = this.#engine;
    if (!engine) return Promise.reject(new CoveError("not_connected"));
    return this.#await(engine.request(method, params, timeoutMs));
  }

  /** Sends what `outputs` say and waits for the answer to the request among them. */
  #await(outputs: ClientOutput[]): Promise<JsonValue> {
    const id = outputs.find((o) => o.type === "send" && o.request !== undefined);
    const promise = new Promise<JsonValue>((resolve, reject) => {
      if (id?.type === "send" && typeof id.request === "number") this.#pending.set(id.request, { resolve, reject });
      else reject(new CoveError("bad_request"));
    });
    this.#handle(outputs);
    return promise;
  }

  #settle(request: number | string, settle: (p: Pending) => void): void {
    if (typeof request !== "number") return;
    const pending = this.#pending.get(request);
    if (!pending) return;
    this.#pending.delete(request);
    settle(pending);
  }

  #handle(outputs: ClientOutput[]): void {
    const link = this.#link;
    for (const out of outputs) {
      if (link !== this.#link) return; // an output above dropped this link
      switch (out.type) {
        case "send":
          this.#o.transport.send(link, out.bytes);
          break;
        case "response":
          this.#settle(out.request, (p) => (out.outcome.ok ? p.resolve(out.outcome.value) : p.reject(errorOf(out.outcome.error))));
          break;
        case "timed_out":
          this.#settle(out.request, (p) => p.reject(new CoveError("timed_out", {}, true)));
          break;
        case "notification":
          this.#notification(link, out.method, out.params);
          break;
        case "fatal":
          this.#drop(link);
          return;
        default:
          this.#o.emit({ kind: "engine", output: out });
      }
    }
  }

  #notification(link: number, method: string, params: JsonValue | undefined): void {
    if (method === "_cove/session/launch_progress") {
      const progress = SessionLaunchProgressSchema.safeParse(params);
      if (progress.success) this.launches.progress(progress.data, this.#o.clock.now());
      return;
    }
    if (method !== CLOSING) return this.#o.emit({ kind: "notification", method, params });
    const reason = isJsonObject(params) ? ClosingReasonSchema.safeParse(params.reason) : undefined;
    if (!reason?.success) return;
    this.#o.transport.closing(link, reason.data);
    this.#o.emit({ kind: "closing", reason: reason.data });
  }
}
