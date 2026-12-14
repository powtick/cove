// One herdr-core connection: JSON-RPC 2.0 in plain mode, the same calls inside framed channel 0 after
// `hello { framed: true }`, and raw stream frames on other channels (herdr-core `schema/README.md`).
import { isJsonObject, type JsonObject, parseJson, type TerminalDisplay } from "@agent-bridge/protocol";

import type { Scheduler, TimerHandle } from "../../../platform/clock.js";
import type { ByteStream } from "../../../platform/socket.js";
import { decodeHcFrame, encodeCredit, encodeHcFrame, encodeSize, HC_FRAME_KIND } from "./framing.js";
import { HcCloseReasonSchema, type HcHello, HcHelloSchema, HcRpcErrorDataSchema } from "./schema.js";

export type { HcHello } from "./schema.js";

export type HcJson = JsonObject;

export const isHcJson = isJsonObject;

/** A JSON-RPC error from the core, with its stable `data.kind`. */
export class HcRpcError extends Error {
  readonly kind: string;

  constructor(message: string, kind: string) {
    super(message);
    this.name = "HcRpcError";
    this.kind = kind;
  }
}

export interface HcStreamClose {
  readonly reason?: string;
  readonly exitCode?: number;
  readonly signal?: number | string;
}

export interface HcStreamHandlers {
  onData(bytes: Uint8Array): void;
  onClose(info: HcStreamClose): void;
}

export interface HcConnectionOptions {
  /** Switch this connection to framed mode with `hello { framed: true }` (needed for attach). */
  readonly framed: boolean;
  /** The protocol generation this client speaks. */
  readonly generation: number;
  readonly scheduler: Scheduler;
  readonly timeoutMs: number;
  /** Messages without an id (events and heartbeats). */
  readonly onNotification?: (message: HcJson) => void;
  /** The connection closed, however it did. */
  readonly onClosed?: () => void;
}

interface Pending {
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: TimerHandle;
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** Parses a JSON line, returning undefined for anything that is not an object. */
function parseJsonLine(line: string): HcJson | undefined {
  if (line.length === 0) return undefined;
  const parsed = parseJson(line);
  return parsed.ok && isHcJson(parsed.value) ? parsed.value : undefined;
}

export class HcConnection {
  readonly #stream: ByteStream;
  readonly #scheduler: Scheduler;
  readonly #timeoutMs: number;
  readonly #onNotification: ((message: HcJson) => void) | undefined;
  readonly #onClosed: (() => void) | undefined;
  readonly #pending = new Map<number, Pending>();
  readonly #streams = new Map<number, HcStreamHandlers>();
  /** Frames of a channel that arrived before its handlers were registered (the attach reply and its paint can share a read). */
  readonly #early = new Map<number, { readonly kind: number; readonly payload: Uint8Array }[]>();
  #buffer: Uint8Array<ArrayBufferLike> = new Uint8Array();
  #framed = false;
  #switchToFramedOnReply = false;
  #nextId = 1;
  #closed = false;

  private constructor(stream: ByteStream, options: HcConnectionOptions) {
    this.#stream = stream;
    this.#scheduler = options.scheduler;
    this.#timeoutMs = options.timeoutMs;
    this.#onNotification = options.onNotification;
    this.#onClosed = options.onClosed;
    stream.onData((bytes) => this.#receive(bytes));
    stream.onClose(() => this.#markClosed());
  }

  /** Opens a connection, says hello (switching to framed mode when asked), and returns both. */
  static async open(stream: ByteStream, options: HcConnectionOptions): Promise<{ readonly connection: HcConnection; readonly hello: HcHello }> {
    const connection = new HcConnection(stream, options);
    connection.#switchToFramedOnReply = options.framed;
    try {
      const parsed = HcHelloSchema.safeParse(await connection.call("hello", { framed: options.framed, generation: options.generation }));
      if (!parsed.success) throw new Error("herdr-core hello reply has an unexpected shape");
      if (options.framed && !parsed.data.framed) throw new Error("herdr-core did not switch to framed mode");
      return { connection, hello: parsed.data };
    } catch (error) {
      // A refused or unanswered hello must not leave its socket behind.
      connection.close();
      throw error;
    }
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Calls a method and resolves with its result; a JSON-RPC error rejects with {@link HcRpcError}. */
  call(method: string, params: HcJson = {}): Promise<unknown> {
    if (this.#closed) return Promise.reject(new Error("herdr-core connection is closed"));
    const id = this.#nextId++;
    const message = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    return new Promise<unknown>((resolve, reject) => {
      const timer = this.#scheduler.scheduleOnce(() => {
        this.#pending.delete(id);
        reject(new Error(`herdr-core did not answer ${method} within ${this.#timeoutMs}ms`));
      }, this.#timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      if (this.#framed) this.#sendFrame(0, HC_FRAME_KIND.data, encoder.encode(message));
      else this.#stream.write(encoder.encode(`${message}\n`));
    });
  }

  /** Registers a stream's handlers and delivers frames that arrived before this call. */
  attachStream(channel: number, handlers: HcStreamHandlers): void {
    this.#streams.set(channel, handlers);
    const early = this.#early.get(channel) ?? [];
    this.#early.delete(channel);
    for (const frame of early) this.#routeStreamFrame(channel, frame.kind, frame.payload);
  }

  detachStream(channel: number): void {
    this.#streams.delete(channel);
    this.#early.delete(channel);
  }

  sendData(channel: number, bytes: Uint8Array): void {
    this.#sendFrame(channel, HC_FRAME_KIND.data, bytes);
  }

  /** Bytes the program wrote in reply to a query: they must not take the size or count as a person typing. */
  sendAutomatic(channel: number, bytes: Uint8Array): void {
    this.#sendFrame(channel, HC_FRAME_KIND.automaticInput, bytes);
  }

  resize(channel: number, cols: number, rows: number): void {
    this.#sendFrame(channel, HC_FRAME_KIND.resize, encodeSize(cols, rows));
  }

  facts(channel: number, display: TerminalDisplay): void {
    this.#sendFrame(channel, HC_FRAME_KIND.facts, encoder.encode(JSON.stringify(display)));
  }

  closeStream(channel: number): void {
    this.#sendFrame(channel, HC_FRAME_KIND.close, new Uint8Array());
  }

  close(): void {
    if (this.#closed) return;
    this.#stream.close();
    this.#markClosed();
  }

  #sendFrame(channel: number, kind: number, payload: Uint8Array): void {
    if (this.#closed) return;
    this.#stream.write(encodeHcFrame(channel, kind, payload));
  }

  #receive(bytes: Uint8Array): void {
    if (this.#closed) return;
    if (this.#buffer.length === 0) {
      this.#buffer = bytes;
    } else {
      const combined = new Uint8Array(this.#buffer.length + bytes.length);
      combined.set(this.#buffer);
      combined.set(bytes, this.#buffer.length);
      this.#buffer = combined;
    }
    this.#pump();
  }

  #pump(): void {
    while (!this.#closed) {
      const consumed = this.#framed ? this.#pumpFrame() : this.#pumpLine();
      if (!consumed) return;
    }
  }

  /** Consumes one plain-mode line; false when the buffer does not hold a whole one. */
  #pumpLine(): boolean {
    const newline = this.#buffer.indexOf(10);
    if (newline < 0) return false;
    const line = decoder.decode(this.#buffer.subarray(0, newline)).replace(/\r$/, "");
    this.#buffer = this.#buffer.subarray(newline + 1);
    const message = parseJsonLine(line);
    if (message !== undefined) this.#onJson(message);
    return true;
  }

  /** Consumes one framed-mode frame; false when the buffer does not hold a whole one. */
  #pumpFrame(): boolean {
    const decoded = decodeHcFrame(this.#buffer);
    if (decoded === undefined) return false;
    if ("error" in decoded) {
      this.#failDueToProtocol(decoded.error);
      return false;
    }
    this.#buffer = decoded.rest;
    if (decoded.frame.channel === 0) {
      if (decoded.frame.kind === HC_FRAME_KIND.data) {
        const message = parseJsonLine(decoder.decode(decoded.frame.payload));
        if (message !== undefined) this.#onJson(message);
      }
      return true;
    }
    this.#routeStreamFrame(decoded.frame.channel, decoded.frame.kind, decoded.frame.payload);
    return true;
  }

  #routeStreamFrame(channel: number, kind: number, payload: Uint8Array): void {
    if (!this.#streams.has(channel)) {
      const early = this.#early.get(channel) ?? [];
      early.push({ kind, payload });
      this.#early.set(channel, early);
      return;
    }
    this.#onStreamFrame(channel, kind, payload);
    if (kind === HC_FRAME_KIND.data) this.#sendFrame(channel, HC_FRAME_KIND.credit, encodeCredit(payload.length));
  }

  #onStreamFrame(channel: number, kind: number, payload: Uint8Array): void {
    const handlers = this.#streams.get(channel);
    if (handlers === undefined) return;
    if (kind === HC_FRAME_KIND.data) {
      handlers.onData(payload);
      return;
    }
    if (kind === HC_FRAME_KIND.close) {
      this.#streams.delete(channel);
      handlers.onClose(parseCloseReason(payload));
    }
  }

  #onJson(message: HcJson): void {
    const id = message.id;
    const pending = typeof id === "number" ? this.#pending.get(id) : undefined;
    if (typeof id !== "number" || pending === undefined) {
      this.#onNotification?.(message);
      return;
    }
    this.#pending.delete(id);
    pending.timer.cancel();
    if (isHcJson(message.error)) {
      pending.reject(readRpcError(message.error));
      return;
    }
    if (this.#switchToFramedOnReply) {
      this.#switchToFramedOnReply = false;
      if (isHcJson(message.result) && message.result.framed === true) this.#framed = true;
    }
    pending.resolve(message.result);
  }

  #failDueToProtocol(reason: string): void {
    for (const pending of this.#pending.values()) {
      pending.timer.cancel();
      pending.reject(new Error(reason));
    }
    this.#pending.clear();
    this.close();
  }

  #markClosed(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pending.values()) {
      pending.timer.cancel();
      pending.reject(new Error("herdr-core connection closed"));
    }
    this.#pending.clear();
    for (const handlers of this.#streams.values()) handlers.onClose({ reason: "connection_closed" });
    this.#streams.clear();
    this.#early.clear();
    this.#onClosed?.();
  }
}

function readRpcError(error: HcJson): HcRpcError {
  const parsed = HcRpcErrorDataSchema.safeParse(error.data);
  const kind = parsed.success ? (parsed.data.kind ?? "error") : "error";
  return new HcRpcError(typeof error.message === "string" ? error.message : kind, kind);
}

function parseCloseReason(payload: Uint8Array): HcStreamClose {
  if (payload.length === 0) return {};
  const text = decoder.decode(payload);
  const parsed = HcCloseReasonSchema.safeParse(parseJsonLine(text));
  if (!parsed.success) return { reason: text };
  return {
    ...(parsed.data.reason == null ? {} : { reason: parsed.data.reason }),
    ...(parsed.data.exit_code == null ? {} : { exitCode: parsed.data.exit_code }),
    ...(parsed.data.signal == null ? {} : { signal: parsed.data.signal }),
  };
}
