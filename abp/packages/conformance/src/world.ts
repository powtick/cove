/**
 * A scripted world for end-to-end checks: a {@link Bridge} with a store (a
 * {@link MemoryStore} unless the world is given other {@link WorldStores}),
 * agent files kept in memory, terminals and a launcher that record what
 * they get, a clock the test moves, deterministic session ids, and clients
 * built on the {@link ClientEngine}. No real I/O: it runs the same on Bun
 * and Node, and the capability suites, the repository's tests and the Node
 * smoke test all use it.
 */
import type { AgentDefinition, LaunchRequest } from "@agent-bridge/adapter";
import { Bridge, type BridgeConfig, BridgeEngine, type BridgeNotice, type SessionSpec, type Store, type TerminalSpec } from "@agent-bridge/bridge";
import { ClientEngine, type ClientOutput } from "@agent-bridge/client";
import {
  type Capabilities,
  type Command,
  type CommandMethod,
  type CommandParams,
  concatBytes,
  type ErrorData,
  EVENT_METHOD,
  isJsonObject,
  type JsonValue,
  jsonEqual,
  parseJson,
  rawRecordText,
  type SessionSnapshot,
  utf8Decode,
  utf8Encode,
  uuidV7,
} from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";
import { DEFAULT_MAX_PAYLOAD, FrameDecoder, FrameKind, parsePacket } from "@agent-bridge/wire";

import { MemoryStore } from "./memory-store.js";

/** A JSON-RPC error as a client sees it. */
export interface RpcFailure {
  readonly code: number;
  readonly message: string;
  readonly data?: ErrorData;
}

/** A request's outcome. */
export type Answer = { readonly ok: true; readonly value: JsonValue } | { readonly ok: false; readonly error: RpcFailure };

/** Where a {@link WorldClient} is connected: a {@link World}'s bridge, or anything else that takes client bytes (an aggregator). */
export interface ClientWorld {
  /** Takes the client's bytes, as a bridge does. */
  readonly bridge: {
    onClientConnected(conn: string): Promise<void>;
    onClientBytes(conn: string, bytes: Uint8Array): Promise<void>;
    onClientClosed(conn: string): Promise<void>;
  };
  /** The clients connected there, by connection. */
  readonly clients: Map<string, WorldClient>;
  /** Waits until everything settled. */
  settle(): Promise<void>;
}

/** Connects a client and initializes it; shared by a world and a hub. */
export async function joinClient(world: ClientWorld, client: WorldClient): Promise<WorldClient> {
  world.clients.set(client.conn, client);
  await world.bridge.onClientConnected(client.conn);
  for (const o of client.engine.initialize({ name: client.conn })) if (o.type === "send") void world.bridge.onClientBytes(client.conn, o.bytes);
  await world.settle();
  return client;
}

/** Drops a client's connection, wherever it is connected. */
export async function dropClient(client: WorldClient): Promise<void> {
  const world = client.world;
  if (world.clients.get(client.conn) !== client) return;
  world.clients.delete(client.conn);
  await world.bridge.onClientClosed(client.conn);
  await world.settle();
}

/** A client whose connection broke comes back, to `world`, on a new connection: the same client engine, with what it knew, initialized again. */
export async function rejoinClient(world: ClientWorld, client: WorldClient, conn: string): Promise<WorldClient> {
  await dropClient(client);
  return joinClient(world, new WorldClient(conn, world, {}, client.engine));
}

/** One scripted client. */
export class WorldClient {
  readonly engine: ClientEngine;
  readonly outputs: ClientOutput[] = [];
  /** Answers by request id. */
  readonly answers = new Map<number | string, Answer>();
  readonly terminal = new Map<number, string>();
  /** Bytes from the bridge, kept to read the numbered events they carried once a case asks (and not before). */
  readonly #received: Uint8Array[] = [];
  #events: { session: string; epoch: number; seq: number }[] | undefined;
  #recording = false;
  readonly #frames = new FrameDecoder(DEFAULT_MAX_PAYLOAD);

  /** A client; pass the engine of a client that lost its connection to have it come back with what it knows. */
  constructor(
    readonly conn: string,
    readonly world: ClientWorld,
    capabilities: Capabilities = {},
    engine?: ClientEngine,
  ) {
    this.engine = engine ?? new ClientEngine({ capabilities, requestTimeoutMs: 1 << 30 });
  }

  /** The numbered events this connection received, in order (duplicates included), as the frames carried them. */
  get events(): readonly { readonly session: string; readonly epoch: number; readonly seq: number }[] {
    if (!this.#events) {
      this.#events = [];
      for (const bytes of this.#received) this.#appendEvents(bytes);
      this.#received.length = 0;
      this.#recording = true;
    }
    return this.#events;
  }

  #appendEvents(bytes: Uint8Array): void {
    for (const frame of this.#frames.push(bytes).frames) {
      if (frame.kind !== FrameKind.Rpc) continue;
      const packet = parsePacket(frame.payload);
      const message = packet.ok && packet.value.kind === "single" ? (packet.value.message as { method?: unknown; params?: unknown }) : undefined;
      if (message?.method !== EVENT_METHOD || !isJsonObject(message.params as JsonValue)) continue;
      const { session, epoch, seq } = message.params as { session: string; epoch: number; seq: number };
      this.#events!.push({ session, epoch, seq });
    }
  }

  /** Bytes from the bridge. */
  receive(bytes: Uint8Array): void {
    if (this.#recording) this.#appendEvents(bytes);
    else this.#received.push(bytes);
    for (const o of this.engine.onBytes(bytes)) {
      this.outputs.push(o);
      if (o.type === "response") this.answers.set(o.request, o.outcome.ok ? { ok: true, value: o.outcome.value } : { ok: false, error: o.outcome.error as RpcFailure });
      if (o.type === "terminal") this.terminal.set(o.channel, (this.terminal.get(o.channel) ?? "") + utf8Decode(o.bytes));
      if (o.type === "send") void this.world.bridge.onClientBytes(this.conn, o.bytes);
    }
  }

  /** Sends a request without waiting; returns its id. */
  send(command: Command): number | string {
    const [out] = this.engine.command(command);
    if (out?.type !== "send" || out.request === undefined) throw new Error("expected a request");
    void this.world.bridge.onClientBytes(this.conn, out.bytes);
    return out.request;
  }

  /** Sends a request and waits until everything settled; returns its answer. */
  async request<M extends CommandMethod>(method: M, params: CommandParams<M>): Promise<Answer> {
    const id = this.send({ method, params } as Command);
    await this.world.settle();
    const answer = this.answers.get(id);
    if (!answer) throw new Error(`no answer to ${method}`);
    return answer;
  }

  /** Like {@link request}, but throws on an error and returns the result. */
  async call<M extends CommandMethod>(method: M, params: CommandParams<M>): Promise<JsonValue> {
    const answer = await (this.request as (m: string, p: unknown) => Promise<Answer>)(method, params);
    if (!answer.ok) throw new Error(`${method} failed: ${answer.error.data?.name ?? answer.error.code} ${answer.error.message}`);
    return answer.value;
  }

  /** The error name of a failed request (throws when it succeeded). */
  async fails<M extends CommandMethod>(method: M, params: CommandParams<M>): Promise<string> {
    const answer = await (this.request as (m: string, p: unknown) => Promise<Answer>)(method, params);
    if (answer.ok) throw new Error(`${method} succeeded: ${JSON.stringify(answer.value)}`);
    return answer.error.data?.name ?? String(answer.error.code);
  }

  /** Subscribes and returns the snapshot. */
  async subscribe(session: string, params: Partial<CommandParams<"session/subscribe">> = {}): Promise<SessionSnapshot> {
    await this.call("session/subscribe", { session, ...params });
    const snapshot = this.engine.session(session);
    if (!snapshot) throw new Error("no snapshot after subscribing");
    return snapshot;
  }

  /** Sends terminal input on a channel. */
  type(channel: number, text: string): void {
    for (const o of this.engine.terminalInput(channel, utf8Encode(text))) if (o.type === "send") void this.world.bridge.onClientBytes(this.conn, o.bytes);
  }

  /** Outputs of a type. */
  of<T extends ClientOutput["type"]>(type: T): Extract<ClientOutput, { type: T }>[] {
    return this.outputs.filter((o): o is Extract<ClientOutput, { type: T }> => o.type === type);
  }

  /** Session snapshot (throws when there is none). */
  snapshot(session: string): SessionSnapshot {
    const s = this.engine.session(session);
    if (!s) throw new Error(`no snapshot of ${session}`);
    return s;
  }
}

/** What a {@link World} keeps its sessions in: any {@link Store} that can name the sessions it holds. */
export interface WorldStore extends Store {
  /** Ids of the sessions with anything stored. */
  sessions(): string[];
}

/** Where worlds get their stores. */
export interface WorldStores {
  /** A new, empty store. */
  fresh(): WorldStore;
  /** What a product that restarted opens on the same data: another store on it, or the same one. */
  reopen(store: WorldStore): WorldStore;
}

/** Stores in memory: a restart keeps the same {@link MemoryStore}. */
export const MEMORY_STORES: WorldStores = { fresh: () => new MemoryStore(), reopen: (store) => store };

/** Options of a {@link World}. */
export interface WorldOptions {
  readonly adapters: readonly AgentDefinition[];
  /** Where the world's store comes from (default {@link MEMORY_STORES}); other worlds a case makes from this one get theirs there too. */
  readonly stores?: WorldStores;
  readonly config?: Partial<BridgeConfig>;
  /** Session ids (default: UUIDv7s from the world's clock and a counter); worlds that must not share ids get their own. */
  readonly ids?: { session(): string };
  /** Extension methods the world's product handles (list them in `config.extensions` too): method → result. */
  readonly extensions?: Readonly<Record<string, (conn: string, params: JsonValue | undefined) => JsonValue>>;
  /** Launch results: default success with a writable 80×24 terminal. */
  readonly launch?: (session: string) => { ok: boolean; run?: string; terminal?: TerminalSpec; reason?: string };
  /** The terminal size scripts open sessions at in this world, unless a start says otherwise (default: the script's own). */
  readonly size?: TerminalSize;
}

/** A terminal size. */
export interface TerminalSize {
  readonly cols: number;
  readonly rows: number;
}

/** The scripted world. */
export class World {
  readonly options: WorldOptions;
  readonly store: WorldStore;
  readonly stores: WorldStores;
  readonly files = new Map<string, Uint8Array>();
  readonly writes = new Map<string, string[]>();
  readonly resizes: { session: string; cols: number; rows: number }[] = [];
  readonly launches: { session: string; program: string; args: string[]; ext?: JsonValue; external_auth?: boolean; mode: string; request: LaunchRequest }[] = [];
  readonly stops: string[] = [];
  /** Attachments the bridge asked the product to stage, by ref, in order. */
  readonly staged: string[] = [];
  /** Refs the product cannot stage (the upload is gone, …). */
  readonly unstageable = new Set<string>();
  /** Where staged attachments land. */
  readonly stagingDir = "/path/to/repo/.uploads";
  readonly notices: BridgeNotice[] = [];
  readonly clients = new Map<string, WorldClient>();
  readonly bridge: Bridge;
  readonly home = "/path/to/user";
  readonly token = "world-token";
  /** The terminal size scripts open sessions at here, when set. */
  readonly size: TerminalSize | undefined;
  #now = Date.UTC(2026, 0, 1);
  #ids = 0;
  #machine: object = {};

  /** A world; pass another world's store to simulate a restart (or use {@link restart}). */
  constructor(options: WorldOptions, store?: WorldStore) {
    this.options = options;
    this.stores = options.stores ?? MEMORY_STORES;
    this.store = store ?? this.stores.fresh();
    this.size = options.size;
    const engine = new BridgeEngine({
      server: { name: "world" },
      hook_token: this.token,
      home: this.home,
      adapters: options.adapters,
      ids: options.ids ?? {
        session: () =>
          uuidV7(
            this.#now,
            Uint8Array.from({ length: 10 }, (_, i) => (++this.#ids * 31 + i) & 0xff),
          ),
      },
      transcript_poll_ms: 0,
      ...options.config,
    });
    this.bridge = new Bridge(engine, {
      store: this.store,
      fs: {
        read: async (path, offset, length) => this.files.get(path)?.slice(offset, offset + length),
        stat: async (path) => {
          const bytes = this.files.get(path);
          return bytes ? { size: bytes.length, file_id: "1" } : undefined;
        },
        list: async (dir) => {
          const trailing = dir.endsWith("/") || dir.endsWith("\\");
          const separator = dir.includes("\\") && !dir.endsWith("/") ? "\\" : "/";
          const prefix = trailing ? dir : `${dir}${separator}`;
          // Files directly in the directory, and the directories holding the others.
          const names = [...new Set([...this.files.keys()].filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length).split(/[\\/]/)[0]!))];
          return names.length > 0 ? names : undefined;
        },
        write: async (path, data) => void this.files.set(path, data),
      },
      terminals: {
        write: (session, bytes) => {
          let written = this.writes.get(session);
          if (!written) {
            written = [];
            this.writes.set(session, written);
          }
          written.push(utf8Decode(bytes));
        },
        resize: (session, cols, rows) => void this.resizes.push({ session, cols, rows }),
      },
      clients: {
        send: (conn, bytes) => this.clients.get(conn)?.receive(bytes),
        close: (conn) => void this.clients.delete(conn),
      },
      launcher: {
        launch: async (session, request, spec, opts) => {
          this.launches.push({
            session,
            program: spec.program,
            args: spec.args,
            mode: request.mode,
            request,
            ...(opts.ext ? { ext: opts.ext as JsonValue } : {}),
            ...(opts.external_auth ? { external_auth: true } : {}),
          });
          return options.launch?.(session) ?? { ok: true, run: `run-${this.launches.length}`, terminal: { writable: true, cols: 80, rows: 24 } };
        },
        stop: (session) => void this.stops.push(session),
      },
      attachments: {
        stage: async (_session, ref) => {
          this.staged.push(ref);
          return this.unstageable.has(ref) ? undefined : `${this.stagingDir}/${ref}`;
        },
      },
      extensions: {
        call: async (conn, method, params) => {
          const handler = options.extensions?.[method];
          if (!handler) throw { code: -32601, message: `no handler for ${method}`, data: { name: "method_not_found" } };
          return handler(conn, params);
        },
      },
      clock: { now: () => this.#now },
    });
    this.bridge.onEvent((n) => this.notices.push(n));
  }

  /** The clock. */
  get now(): number {
    return this.#now;
  }

  /**
   * The machine the product and the agents run on: the same object for a
   * world and every world {@link restart} makes from it. Scripts keep what
   * they know of an agent's sessions (native ids, files) by it, since a
   * restart of the product does not change the agents.
   */
  get machine(): object {
    return this.#machine;
  }

  /**
   * Another world, with a fresh store from the same {@link WorldStores}: for
   * a case that needs other settings. It bridges this world's adapters
   * unless `options` names others.
   */
  another(options: Partial<WorldOptions> = {}): World {
    return new World({ adapters: this.options.adapters, stores: this.stores, ...options });
  }

  /**
   * The product restarted: a new bridge (with this world's options, or
   * these) on this world's stored data, reopened; the agent files as they
   * are, and the clock and the session id generator going on from where they
   * were. This world's bridge is not used again.
   */
  restart(options: Partial<WorldOptions> = {}): World {
    const next = new World({ ...this.options, ...options }, this.stores.reopen(this.store));
    for (const [path, bytes] of this.files) next.files.set(path, bytes);
    for (const [id, spec] of this.specs) next.specs.set(id, spec);
    next.#now = this.#now;
    next.#ids = this.#ids;
    next.#machine = this.#machine;
    return next;
  }

  /** Moves the clock, ticking at least every 5 seconds like a product would (clients answer pings meanwhile). */
  async advance(ms: number): Promise<void> {
    let left = ms;
    while (left > 0) {
      const step = Math.min(left, 5_000);
      this.#now += step;
      left -= step;
      await this.bridge.tick();
      await this.settle();
    }
  }

  /** Waits until every output and its follow-ups ran. */
  async settle(): Promise<void> {
    // Everything is promise-based: draining the bridge's work and the microtask queue is enough.
    for (let i = 0; i < 5; i++) {
      await this.bridge.idle();
      for (let j = 0; j < 10; j++) await Promise.resolve();
    }
    await this.bridge.idle();
  }

  /** Opens a session. */
  async open(spec: Partial<SessionSpec> & { id: string; agent: string }): Promise<string> {
    const full: SessionSpec = { source: "terminal", ...spec };
    this.specs.set(spec.id, full);
    await this.bridge.openSession(full);
    await this.settle();
    return spec.id;
  }

  /** The specs the product opened sessions with here, by id (what it keeps to open them again after a restart). */
  readonly specs = new Map<string, SessionSpec>();

  /** Connects and initializes a client. */
  async connect(conn: string, capabilities: Capabilities = {}): Promise<WorldClient> {
    return joinClient(this, new WorldClient(conn, this, capabilities));
  }

  /** A client's connection drops (its bridge and this world's are the same, or not). */
  async disconnect(client: WorldClient): Promise<void> {
    await dropClient(client);
  }

  /**
   * A client whose connection broke comes back, to this world's bridge, on
   * a new connection: the same client engine, with the snapshots and
   * cursors it had, initialized again. The old connection is closed.
   */
  async reconnect(client: WorldClient, conn: string): Promise<WorldClient> {
    return rejoinClient(this, client, conn);
  }

  /** Sends a hook request (as the agent would) and returns the HTTP status and body. */
  async hook(agent: string, payload: object, session?: string): Promise<{ status: number; body: JsonValue | undefined }> {
    const result = await this.hookLater(agent, payload, session);
    await this.settle();
    return result;
  }

  /** Sends a hook request without waiting for the answer (a hook the bridge may hold). */
  hookLater(agent: string, payload: object, session?: string): Promise<{ status: number; body: JsonValue | undefined }> {
    return this.bridge
      .onHookHttp({
        headers: { "X-ABP-Token": this.token, "X-ABP-Agent": agent, ...(session === undefined ? {} : { "X-ABP-Session": session }) },
        body: utf8Encode(JSON.stringify(payload)),
      })
      .then((r) => {
        const text = utf8Decode(r.body);
        const answer = { status: r.status, body: text === "" ? undefined : (JSON.parse(text) as JsonValue) };
        this.hookAnswers.push({ ...(session === undefined ? {} : { session }), payload: payload as JsonValue, ...answer });
        return answer;
      });
  }

  /** The answers to every hook request so far, in the order they came, with the request's payload. */
  readonly hookAnswers: { session?: string; payload: JsonValue; status: number; body: JsonValue | undefined }[] = [];

  /**
   * Whether the hook request an interaction rests on (a raw record of its
   * source) was answered with a decision: the bridge answered that very
   * interaction through its held hook.
   */
  async hookDecided(session: string, interaction: { readonly source: { readonly records?: readonly number[] | undefined } }): Promise<boolean> {
    const records = new Set(interaction.source.records ?? []);
    const hooks = (await this.store.readRaw(session)).filter((r) => r.channel === "hook" && records.has(r.seq));
    const payloads = hooks.flatMap((r) => {
      const text = rawRecordText(r);
      if (text === undefined) return [];
      const parsed = parseJson(text);
      return parsed.ok ? [parsed.value] : [];
    });
    return this.hookAnswers.some((a) => a.session === session && a.body !== undefined && payloads.some((p) => jsonEqual(p, a.payload)));
  }

  /** Appends lines to an agent file and reports the change. */
  async append(path: string, ...lines: (object | string)[]): Promise<void> {
    const text = `${lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n")}\n`;
    this.files.set(path, concatBytes(this.files.get(path) ?? new Uint8Array(), utf8Encode(text)));
    await this.bridge.fileChanged(path);
    await this.settle();
  }

  /** Terminal output from the program. */
  async output(session: string, text: string): Promise<void> {
    await this.bridge.onTerminalOutput(session, utf8Encode(text));
    await this.settle();
  }

  /** A screen snapshot from the product's emulator. */
  async screen(session: string, screen: ScreenSnapshot): Promise<void> {
    await this.bridge.onScreen(session, screen);
    await this.settle();
  }

  /** Text typed into a session's terminal so far (by the bridge). */
  typed(session: string): string {
    return (this.writes.get(session) ?? []).join("");
  }

  /** Error notices so far, by code. */
  errors(): string[] {
    return this.notices.flatMap((n) => (n.kind === "error" ? [n.code] : []));
  }

  /** Diagnostics so far, by code. */
  diagnostics(): string[] {
    return this.notices.flatMap((n) => (n.kind === "diagnostic" ? [n.diagnostic.code] : []));
  }
}

/** Whether a JSON value is an object with `key`. */
export function field(value: JsonValue | undefined, key: string): JsonValue | undefined {
  return isJsonObject(value) ? value[key] : undefined;
}
