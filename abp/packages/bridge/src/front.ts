/**
 * The server side of a client connection, the same on a bridge and on an
 * aggregator: frames in, JSON-RPC parsed, the checks every request passes
 * before it reaches a method (one message per frame, a method ABP defines,
 * its parameters, `initialize` first), `initialize` and `ping`, and keeping
 * the connection alive. Whichever engine answers, the errors on the wire are
 * the same.
 */
import {
  AbpErrorCode,
  type Capabilities,
  type Command,
  errorCodeOf,
  type InitializeParams,
  type InitializeResult,
  isCommandMethod,
  isExtensionMethod,
  type JsonObject,
  type JsonValue,
  METHODS,
} from "@agent-bridge/protocol";
import { type ErrorObject, FrameDecoder, FrameKind, failure, type Message, parsePacket, type RequestId, request, success } from "@agent-bridge/wire";

/** An error a request is answered with. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: JsonObject,
  ) {
    super(message);
  }

  /** The JSON-RPC error object. */
  get object(): ErrorObject {
    return this.data === undefined ? { code: this.code, message: this.message } : { code: this.code, message: this.message, data: this.data };
  }
}

/** An ABP error: the code follows from the name. */
export const abpError = (name: string, message: string, extra: JsonObject = {}): RpcError => new RpcError(errorCodeOf(name), message, { name, ...extra });

export const invalidParams = (message: string): RpcError => new RpcError(AbpErrorCode.InvalidParams, message, { name: "invalid_params" });

/** What the front keeps of a client connection; the engine's own record of it extends this. */
export interface FrontClient {
  readonly conn: string;
  readonly frames: FrameDecoder;
  initialized: boolean;
  /** Its capabilities, from `initialize`. */
  caps: Capabilities;
  lastRxMs: number;
  lastTxMs: number;
  /** When the ping in flight went out. */
  pingSentMs: number | undefined;
  nextPing: number;
}

/** A client that just connected. */
export function frontClient(conn: string, nowMs: number, maxPayload: number): FrontClient {
  return { conn, frames: new FrameDecoder(maxPayload), initialized: false, caps: {}, lastRxMs: nowMs, lastTxMs: nowMs, pingSentMs: undefined, nextPing: 1 };
}

/** What an `initialize` result says besides the version and the connection. */
export type InitializeAnswer = Pick<InitializeResult, "server" | "host" | "capabilities" | "limits">;

/** What the front does through its engine. */
export interface FrontHandlers<C extends FrontClient> {
  /** Sends a message about no session to the client (the engine stamps `lastTxMs`). */
  send(client: C, message: Message): void;
  close(client: C, reason: string): void;
  /** A request for a method ABP defines, other than `initialize` and `ping`, from an initialized client; `params` as they came. */
  request(client: C, id: RequestId, command: Command, params: JsonValue | undefined): void;
  /** An extension method (`_<ns>/<method>`) from an initialized client. */
  extension(client: C, id: RequestId, method: string, params: JsonValue | undefined): void;
  /** A terminal input frame. */
  terminalInput(client: C, channel: number, payload: Uint8Array): void;
  /** Every frame of one chunk of bytes was handled (before a broken stream closes the connection). */
  received?(client: C): void;
  /** The client initialized on `version` (`initialized` and `caps` are set): what the result says besides. */
  initialized(client: C, version: string, params: InitializeParams): InitializeAnswer;
}

export interface FrontOptions {
  /** Protocol versions spoken, preferred first. */
  readonly versions: readonly string[];
  /** Idle time after which a client is pinged. */
  readonly pingIntervalMs: number;
  /** Silence after which a client is closed. */
  readonly pingTimeoutMs: number;
}

/**
 * The client front of an engine. The engine keeps its clients; the front
 * reads their bytes, answers what needs no engine state, and hands the rest
 * to its {@link FrontHandlers}.
 */
export class ClientFront<C extends FrontClient> {
  readonly #handlers: FrontHandlers<C>;
  readonly #options: FrontOptions;

  constructor(handlers: FrontHandlers<C>, options: FrontOptions) {
    this.#handlers = handlers;
    this.#options = options;
  }

  /** Bytes from a client: each frame in order; a stream that cannot be read closes the connection once they are handled. */
  received(client: C, bytes: Uint8Array, nowMs: number): void {
    client.lastRxMs = nowMs;
    const { frames, error } = client.frames.push(bytes);
    for (const frame of frames) {
      if (frame.kind === FrameKind.Rpc) this.#packet(client, frame.payload);
      else if (frame.kind === FrameKind.TerminalInput) this.#handlers.terminalInput(client, frame.channel, frame.payload);
    }
    this.#handlers.received?.(client);
    if (error) this.#handlers.close(client, `broken stream: ${error.kind}`);
  }

  /** Pings a client idle for the interval and closes one silent for the timeout; false when it closed it. */
  keepAlive(client: C, nowMs: number): boolean {
    if (nowMs - client.lastRxMs >= this.#options.pingTimeoutMs) {
      this.#handlers.close(client, "ping timeout");
      return false;
    }
    if (client.initialized && client.pingSentMs === undefined && nowMs - Math.max(client.lastTxMs, client.lastRxMs) >= this.#options.pingIntervalMs) {
      client.pingSentMs = nowMs;
      this.#handlers.send(client, request(`ping-${client.nextPing++}`, "ping", {}));
    }
    return true;
  }

  /** Answers a request with an error. */
  fail(client: C, id: RequestId | null, error: RpcError): void {
    this.#handlers.send(client, failure(id, error.object));
  }

  #packet(client: C, payload: Uint8Array): void {
    const packet = parsePacket(payload);
    if (!packet.ok) {
      const json = packet.error.kind === "json";
      return this.fail(client, null, new RpcError(json ? AbpErrorCode.ParseError : AbpErrorCode.InvalidRequest, packet.error.message, { name: json ? "parse_error" : "invalid_request" }));
    }
    // One message per frame: batches are refused whole, the connection stays.
    if (packet.value.kind === "batch") return this.fail(client, null, new RpcError(AbpErrorCode.InvalidRequest, "batches are not supported", { name: "batch_not_supported" }));
    this.#message(client, packet.value.message);
  }

  #message(client: C, message: Message): void {
    if (message.kind === "response") {
      if (typeof message.id === "string" && message.id.startsWith("ping-")) client.pingSentMs = undefined;
      return;
    }
    if (message.kind === "notification") return; // clients send no notifications ABP knows
    const { id, method } = message;
    const params = message.params as JsonValue | undefined;
    if (isExtensionMethod(method)) {
      if (!client.initialized) return this.fail(client, id, abpError("not_initialized", "initialize first"));
      return this.#handlers.extension(client, id, method, params);
    }
    if (!isCommandMethod(method)) return this.fail(client, id, new RpcError(AbpErrorCode.MethodNotFound, `unknown method ${method}`, { name: "method_not_found" }));
    const parsed = METHODS[method].params.safeParse(params ?? {});
    if (!parsed.success) return this.fail(client, id, new RpcError(AbpErrorCode.InvalidParams, parsed.error.message, { name: "invalid_params" }));
    if (method === "initialize") return this.#initialize(client, id, parsed.data as InitializeParams);
    if (method === "ping") return this.#handlers.send(client, success(id, {}));
    if (!client.initialized) return this.fail(client, id, abpError("not_initialized", "initialize first"));
    this.#handlers.request(client, id, { method, params: parsed.data } as Command, params);
  }

  #initialize(client: C, id: RequestId, params: InitializeParams): void {
    if (client.initialized) return this.fail(client, id, new RpcError(AbpErrorCode.InvalidRequest, "already initialized", { name: "invalid_request" }));
    const version = params.protocol_versions.find((v) => this.#options.versions.includes(v));
    if (version === undefined) return this.fail(client, id, abpError("unsupported_version", "no common protocol version", { supported: [...this.#options.versions] }));
    client.initialized = true;
    client.caps = params.capabilities ?? {};
    const answer = this.#handlers.initialized(client, version, params);
    const result: InitializeResult = {
      protocol_version: version,
      server: answer.server,
      ...(answer.host ? { host: answer.host } : {}),
      capabilities: answer.capabilities,
      connection: { id: client.conn },
      limits: answer.limits,
    };
    this.#handlers.send(client, success(id, result as unknown as JsonValue));
  }
}
