// Adapter and contract tests use this in-memory server for RPC, framed streams and events without contacting a real hc.
import { concatBytes } from "@agent-bridge/protocol";

import { decodeHcFrame, decodeSize, encodeHcFrame, HC_FRAME_KIND } from "../../../src/node/terminal-hosts/herdr-core/framing.js";
import type { ByteStream } from "../../../src/platform/socket.js";
import { MIN_HC_VERSION } from "../../../src/shared/constants.js";
import type { FakeByteTransport } from "./fake-bytes.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface FakeHcTerminal {
  address: string;
  argv: readonly string[];
  cwd: string | undefined;
  env: Readonly<Record<string, string>>;
  labels: Readonly<Record<string, string>>;
  cols: number;
  rows: number;
  pid: number;
  foreground?: { pid: number; name: string; cwd: string };
  keep: boolean;
  state: "live" | "finished";
  exitCode: number | undefined;
  signal: number | string | undefined;
  reason: string | undefined;
  readonly output: Uint8Array[];
  readonly inputs: { bytes: Uint8Array; automatic: boolean }[];
  readonly signals: string[];
  readonly streams: Set<FakeHcStream>;
}

interface FakeHcStream {
  readonly connection: FakeHcConnection;
  readonly channel: number;
  readonly terminal: FakeHcTerminal;
}

interface FakeHcConnection {
  readonly stream: ByteStream;
  framed: boolean;
  buffer: Uint8Array;
  subscribed: boolean;
  closed: boolean;
  readonly channels: Map<number, FakeHcStream>;
  nextChannel: number;
}

export interface FakeHcServerOptions {
  readonly path?: string;
  readonly version?: string;
  readonly generation?: number;
  readonly features?: readonly string[];
  readonly nowMs?: () => number;
  readonly firstScreen?: boolean;
}

export class FakeHcServer {
  readonly path: string;
  readonly transport: FakeByteTransport;
  readonly terminals = new Map<string, FakeHcTerminal>();
  readonly connections = new Set<FakeHcConnection>();
  version: string;
  generation: number;
  features: readonly string[];
  terminalListResult: unknown;
  /** Each FACTS frame's terminal and decoded display in arrival order, for assertions. */
  readonly facts: { terminal: string; display: unknown }[] = [];
  /** Calls the server answered, in order, for assertions. */
  readonly calls: { method: string; params: Record<string, unknown> }[] = [];
  /** Explicit stream CLOSE frames, distinct from losing the entire connection. */
  readonly detached: string[] = [];
  readonly #runListeners = new Set<(terminal: FakeHcTerminal) => void>();
  readonly #inputListeners = new Set<(terminal: FakeHcTerminal, input: { readonly bytes: Uint8Array; readonly automatic: boolean }) => void>();
  readonly #now: () => number;
  readonly #firstScreen: boolean;
  #nextTerminal = 0;
  #nextPid = 100;
  #seq = 0;

  constructor(transport: FakeByteTransport, options: FakeHcServerOptions = {}) {
    this.transport = transport;
    this.path = options.path ?? "/fake/herdr-core/default.sock";
    this.version = options.version ?? MIN_HC_VERSION;
    this.generation = options.generation ?? 1;
    this.features = options.features ?? ["automatic_input", "size_control", "resize_notifications"];
    this.#now = options.nowMs ?? (() => 0);
    this.#firstScreen = options.firstScreen ?? true;
    transport.listen(this.path, (stream) => this.#accept(stream));
  }

  stop(): void {
    for (const connection of [...this.connections]) this.#drop(connection);
    this.transport.stop(this.path);
  }

  /** Closes every client connection and keeps the terminals, as a core restart does; the adapter reconnects. */
  dropConnections(): void {
    for (const connection of [...this.connections]) this.#drop(connection);
  }

  /** Calls back when a program starts (the terminal is in the map by then). */
  onRun(listener: (terminal: FakeHcTerminal) => void): () => void {
    this.#runListeners.add(listener);
    return () => {
      this.#runListeners.delete(listener);
    };
  }

  /** Calls back for every key or automatic reply a viewer writes. */
  onInput(listener: (terminal: FakeHcTerminal, input: { readonly bytes: Uint8Array; readonly automatic: boolean }) => void): () => void {
    this.#inputListeners.add(listener);
    return () => {
      this.#inputListeners.delete(listener);
    };
  }

  output(address: string, bytes: Uint8Array): void {
    const terminal = this.terminal(address);
    terminal.output.push(new Uint8Array(bytes));
    for (const stream of terminal.streams) this.#sendFrame(stream.connection, stream.channel, HC_FRAME_KIND.data, bytes);
  }

  exit(address: string, exitCode = 0): void {
    this.finish(address, "exited", exitCode);
  }

  finish(address: string, reason: string | undefined, exitCode?: number): void {
    const terminal = this.terminal(address);
    if (terminal.state === "finished") return;
    terminal.state = "finished";
    terminal.exitCode = exitCode;
    terminal.reason = reason;
    const info = { reason: reason ?? null, exit_code: exitCode ?? null, signal: null };
    for (const stream of [...terminal.streams]) {
      this.#sendFrame(stream.connection, stream.channel, HC_FRAME_KIND.close, encoder.encode(JSON.stringify(info)));
      this.#forgetStream(stream);
    }
    this.#emit("finished", terminal, { ...info, finished_ms: this.#now() });
  }

  /** The program ended: the event is sent first, then any last bytes, then the stream's CLOSE. */
  exitInParts(address: string, exitCode: number, lateOutput?: Uint8Array): void {
    const terminal = this.terminal(address);
    if (terminal.state === "finished") return;
    terminal.state = "finished";
    terminal.exitCode = exitCode;
    terminal.reason = "exited";
    this.#emit("finished", terminal, { reason: "exited", exit_code: exitCode, signal: null, finished_ms: this.#now() });
    if (lateOutput !== undefined) this.output(address, lateOutput);
    for (const stream of [...terminal.streams]) {
      this.#sendFrame(stream.connection, stream.channel, HC_FRAME_KIND.close, encoder.encode(JSON.stringify({ reason: "exited", exit_code: exitCode, signal: null })));
      this.#forgetStream(stream);
    }
  }

  /** herdr-app's adoption turns keep on; herdr-core therefore replaces a lost program with a shell in place. */
  keepTerminal(address: string): void {
    this.terminal(address).keep = true;
    this.#emit("keep", this.terminal(address), { keep: true });
  }

  /** The program was lost and the host put a recovery shell in the same terminal: same address, new pid. */
  replaceWithRecoveryShell(address: string): void {
    const terminal = this.terminal(address);
    terminal.pid = ++this.#nextPid;
    terminal.keep = true;
    terminal.argv = ["/bin/zsh", "-l"];
    for (const stream of [...terminal.streams]) {
      this.#sendFrame(stream.connection, stream.channel, HC_FRAME_KIND.close, encoder.encode(JSON.stringify({ reason: "connection_closed" })));
      this.#forgetStream(stream);
    }
    this.#emit("restarted", terminal, {});
  }

  lose(address: string): void {
    const terminal = this.terminal(address);
    terminal.reason = "lost";
    for (const stream of [...terminal.streams]) {
      this.#sendFrame(stream.connection, stream.channel, HC_FRAME_KIND.close, encoder.encode(JSON.stringify({ reason: "lost" })));
      this.#forgetStream(stream);
    }
    this.#emit("lost", terminal, { reason: "lost", exit_code: null, signal: null, finished_ms: null });
  }

  resize(address: string, cols: number, rows: number): void {
    const terminal = this.terminal(address);
    terminal.cols = cols;
    terminal.rows = rows;
    this.#emit("size", terminal, { cols, rows });
  }

  /** Sends `missed` with a fresh snapshot to every subscriber, as a core does to one that fell behind. */
  missed(): void {
    for (const connection of this.connections) {
      if (!connection.subscribed) continue;
      this.#sendJson(connection, { jsonrpc: "2.0", method: "missed", params: { seq: this.#seq, terminals: this.#snapshot() } });
    }
  }

  terminal(address: string): FakeHcTerminal {
    const terminal = this.terminals.get(address);
    if (terminal === undefined) throw new Error(`no fake hc terminal ${address}`);
    return terminal;
  }

  // ------------------------------------------------------------------ connections

  #accept(stream: ByteStream): void {
    const connection: FakeHcConnection = { stream, framed: false, buffer: new Uint8Array(), subscribed: false, closed: false, channels: new Map(), nextChannel: 1 };
    this.connections.add(connection);
    stream.onData((bytes) => this.#receive(connection, bytes));
    stream.onClose(() => {
      connection.closed = true;
      this.connections.delete(connection);
      for (const channel of [...connection.channels.values()]) this.#forgetStream(channel);
    });
  }

  #drop(connection: FakeHcConnection): void {
    connection.closed = true;
    this.connections.delete(connection);
    connection.stream.close();
    for (const channel of [...connection.channels.values()]) this.#forgetStream(channel);
  }

  #forgetStream(stream: FakeHcStream): void {
    stream.terminal.streams.delete(stream);
    stream.connection.channels.delete(stream.channel);
  }

  #receive(connection: FakeHcConnection, bytes: Uint8Array): void {
    if (connection.closed) return;
    const combined = new Uint8Array(connection.buffer.length + bytes.length);
    combined.set(connection.buffer);
    combined.set(bytes, connection.buffer.length);
    connection.buffer = combined;
    for (;;) {
      if (connection.closed) return;
      if (!connection.framed) {
        const newline = connection.buffer.indexOf(10);
        if (newline < 0) return;
        const line = decoder.decode(connection.buffer.subarray(0, newline));
        connection.buffer = connection.buffer.subarray(newline + 1);
        if (line.trim().length === 0) continue;
        this.#onMessage(connection, JSON.parse(line));
        continue;
      }
      const decoded = decodeHcFrame(connection.buffer);
      if (decoded === undefined) return;
      if ("error" in decoded) {
        this.#drop(connection);
        return;
      }
      connection.buffer = decoded.rest;
      if (decoded.frame.channel === 0 && decoded.frame.kind === HC_FRAME_KIND.data) {
        this.#onMessage(connection, JSON.parse(decoder.decode(decoded.frame.payload)));
        continue;
      }
      this.#onStreamFrame(connection, decoded.frame.channel, decoded.frame.kind, decoded.frame.payload);
    }
  }

  #onStreamFrame(connection: FakeHcConnection, channel: number, kind: number, payload: Uint8Array): void {
    const stream = connection.channels.get(channel);
    if (stream === undefined) return;
    if (kind === HC_FRAME_KIND.data || kind === HC_FRAME_KIND.automaticInput) {
      const input = { bytes: new Uint8Array(payload), automatic: kind === HC_FRAME_KIND.automaticInput };
      stream.terminal.inputs.push(input);
      for (const listener of this.#inputListeners) listener(stream.terminal, input);
      return;
    }
    if (kind === HC_FRAME_KIND.facts) this.facts.push({ terminal: stream.terminal.address, display: JSON.parse(decoder.decode(payload)) });
    if (kind === HC_FRAME_KIND.resize) {
      const size = decodeSize(payload);
      if (size !== undefined) this.resize(stream.terminal.address, size.cols, size.rows);
      return;
    }
    if (kind === HC_FRAME_KIND.close) {
      this.detached.push(stream.terminal.address);
      this.#forgetStream(stream);
    }
  }

  #onMessage(connection: FakeHcConnection, message: unknown): void {
    if (typeof message !== "object" || message === null) return;
    const record = message as { id?: unknown; method?: unknown; params?: unknown };
    if (typeof record.method !== "string") return;
    const params = typeof record.params === "object" && record.params !== null ? (record.params as Record<string, unknown>) : {};
    this.calls.push({ method: record.method, params });
    if (record.method === "hello") {
      // The reply goes as a plain line; only then does the connection become framed.
      if (record.id !== undefined && record.id !== null) {
        this.#sendPlainJson(connection, { jsonrpc: "2.0", id: record.id, result: this.#hello(params) });
      }
      connection.framed = params.framed === true;
      return;
    }
    try {
      const result = this.#handle(connection, record.method, params);
      if (record.id !== undefined && record.id !== null) this.#reply(connection, record.id, result);
    } catch (error) {
      const kind = error instanceof FakeRpcError ? error.kind : "internal";
      const text = error instanceof Error ? error.message : String(error);
      if (record.id !== undefined && record.id !== null) {
        this.#sendJson(connection, { jsonrpc: "2.0", id: record.id, error: { code: -32000, message: text, data: { kind } } });
      }
    }
  }

  #handle(connection: FakeHcConnection, method: string, params: Record<string, unknown>): unknown {
    switch (method) {
      case "terminal.run":
        return this.#run(params);
      case "terminal.get":
      case "terminal.rm": {
        const terminal = this.terminals.get(String(params.terminal));
        if (!terminal) throw new FakeRpcError("not_found", "no such terminal");
        if (method === "terminal.get") return this.#record(terminal);
        if (terminal.state === "live") throw new FakeRpcError("live", "terminal still live");
        this.terminals.delete(terminal.address);
        return { removed: terminal.address };
      }
      case "terminal.list":
        return this.terminalListResult ?? { terminals: this.#list(params), hidden_finished: 0, machines: [] };
      case "terminal.attach":
        return this.#attach(connection, params);
      case "terminal.kill":
        return this.#kill(params);
      case "terminal.read": {
        const terminal = this.terminals.get(String(params.terminal));
        if (!terminal) throw new FakeRpcError("not_found", "no such terminal");
        return { text: new TextDecoder().decode(replayBytes(terminal)), complete: true, how: "history" };
      }
      case "events.subscribe":
        connection.subscribed = true;
        return { seq: this.#seq, terminals: this.#snapshot() };
      default:
        throw new FakeRpcError("method_not_found", `no method ${method}`);
    }
  }

  #run(params: Record<string, unknown>): unknown {
    const argv = Array.isArray(params.argv) ? params.argv.filter((a): a is string => typeof a === "string") : [];
    const labels = readLabels(params.labels);
    const size = readSize(params.size);
    const terminal: FakeHcTerminal = {
      address: `t${++this.#nextTerminal}`,
      argv,
      cwd: typeof params.cwd === "string" ? params.cwd : undefined,
      env: readEnv(params.env),
      labels,
      cols: size?.cols ?? 200,
      rows: size?.rows ?? 120,
      pid: ++this.#nextPid,
      keep: false,
      state: "live",
      exitCode: undefined,
      signal: undefined,
      reason: undefined,
      output: [],
      inputs: [],
      signals: [],
      streams: new Set(),
    };
    this.terminals.set(terminal.address, terminal);
    this.#emit("created", terminal, {});
    for (const listener of this.#runListeners) listener(terminal);
    return this.#record(terminal);
  }

  #list(params: Record<string, unknown>): unknown[] {
    const all = params.all === true;
    const labels = readLabels(params.labels);
    const out: unknown[] = [];
    for (const terminal of this.terminals.values()) {
      if (!all && terminal.state !== "live") continue;
      if (!Object.entries(labels).every(([key, value]) => terminal.labels[key] === value)) continue;
      out.push(this.#record(terminal));
    }
    return out;
  }

  #attach(connection: FakeHcConnection, params: Record<string, unknown>): unknown {
    if (!connection.framed) throw new FakeRpcError("needs_framed", "terminal.attach needs a framed connection");
    const address = typeof params.terminal === "string" ? params.terminal : "";
    const terminal = this.terminals.get(address);
    if (terminal === undefined) throw new FakeRpcError("not_found", `no terminal ${address}`);
    if (terminal.state !== "live") throw new FakeRpcError("finished", `terminal ${address} has finished`);
    const cols = typeof params.cols === "number" ? params.cols : terminal.cols;
    const rows = typeof params.rows === "number" ? params.rows : terminal.rows;
    // A passive attach (`resumed`) joins without taking the size; an active one sets it.
    if (params.resumed !== true) {
      terminal.cols = cols;
      terminal.rows = rows;
    }
    const channel = connection.nextChannel++;
    const stream: FakeHcStream = { connection, channel, terminal };
    connection.channels.set(channel, stream);
    terminal.streams.add(stream);
    if (this.#firstScreen) {
      const replay = replayBytes(terminal);
      if (replay.length > 0) this.#sendFrame(connection, channel, HC_FRAME_KIND.data, replay);
    }
    return { channel, terminal: this.#record(terminal), resize_notifications: false, automatic_input: true, size_control: true };
  }

  #kill(params: Record<string, unknown>): unknown {
    const address = typeof params.terminal === "string" ? params.terminal : "";
    const terminal = this.terminals.get(address);
    if (terminal === undefined) throw new FakeRpcError("not_found", `no terminal ${address}`);
    if (terminal.state === "live") {
      terminal.signals.push("SIGHUP", "SIGTERM", "SIGKILL");
      terminal.state = "finished";
      terminal.signal = "SIGKILL";
      terminal.reason = "killed";
      for (const stream of [...terminal.streams]) {
        this.#sendFrame(stream.connection, stream.channel, HC_FRAME_KIND.close, encoder.encode(JSON.stringify({ reason: "killed", signal: "SIGKILL" })));
        this.#forgetStream(stream);
      }
      this.#emit("finished", terminal, { reason: "killed", exit_code: null, signal: "SIGKILL", finished_ms: this.#now() });
    }
    return this.#record(terminal);
  }

  #hello(params: Record<string, unknown>): Record<string, unknown> {
    return {
      generation: this.generation,
      version: this.version,
      core: { id: "fake-core", name: "fake" },
      framed: params.framed === true,
      methods: ["terminal.run", "terminal.list", "terminal.get", "terminal.read", "terminal.attach", "terminal.kill", "terminal.rm", "events.subscribe", "hello"],
      features: [...this.features],
    };
  }

  #reply(connection: FakeHcConnection, id: unknown, result: unknown): void {
    this.#sendJson(connection, { jsonrpc: "2.0", id, result });
  }

  #sendPlainJson(connection: FakeHcConnection, message: Record<string, unknown>): void {
    connection.stream.write(encoder.encode(`${JSON.stringify(message)}\n`));
  }

  #sendJson(connection: FakeHcConnection, message: Record<string, unknown>): void {
    const text = `${JSON.stringify(message)}\n`;
    if (!connection.framed) {
      connection.stream.write(encoder.encode(text));
      return;
    }
    this.#sendFrame(connection, 0, HC_FRAME_KIND.data, encoder.encode(JSON.stringify(message)));
  }

  #sendFrame(connection: FakeHcConnection, channel: number, kind: number, payload: Uint8Array): void {
    if (connection.closed) return;
    connection.stream.write(encodeHcFrame(channel, kind, payload));
  }

  #emit(type: string, terminal: FakeHcTerminal, data: Record<string, unknown>): void {
    this.#seq += 1;
    const message = { jsonrpc: "2.0", method: "event", params: { seq: this.#seq, type, terminal: terminal.address, data } };
    for (const connection of this.connections) {
      if (connection.subscribed) this.#sendJson(connection, message);
    }
  }

  #snapshot(): unknown[] {
    return [...this.terminals.values()].filter((terminal) => terminal.state === "live").map((terminal) => this.#record(terminal));
  }

  #record(terminal: FakeHcTerminal): Record<string, unknown> {
    return {
      address: terminal.address,
      labels: { ...terminal.labels },
      argv: [...terminal.argv],
      ...(terminal.foreground && { foreground: { ...terminal.foreground, argv: [terminal.foreground.name] } }),
      cwd: terminal.cwd ?? "",
      state: terminal.state,
      created_ms: this.#now(),
      screen: "exact",
      cols: terminal.cols,
      rows: terminal.rows,
      pid: terminal.state === "live" ? terminal.pid : null,
      keep: terminal.keep,
      exit_code: terminal.exitCode ?? null,
      signal: terminal.signal ?? null,
      reason: terminal.reason ?? null,
      title: "",
    };
  }
}

class FakeRpcError extends Error {
  readonly kind: string;

  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

function readLabels(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof value === "object" && value !== null) {
    for (const [key, label] of Object.entries(value)) if (typeof label === "string") out[key] = label;
  }
  return out;
}

function readEnv(value: unknown): Record<string, string> {
  return readLabels(value);
}

function readSize(value: unknown): { cols: number; rows: number } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as { cols?: unknown; rows?: unknown };
  return typeof record.cols === "number" && typeof record.rows === "number" ? { cols: record.cols, rows: record.rows } : undefined;
}

function replayBytes(terminal: FakeHcTerminal): Uint8Array {
  return concatBytes(...terminal.output);
}
