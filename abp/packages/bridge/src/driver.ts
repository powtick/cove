import type { InstallPlan, LaunchRequest, LaunchSpec } from "@agent-bridge/adapter";
import {
  type EventEnvelope,
  type Ext,
  err,
  type Interaction,
  type Item,
  type JsonValue,
  ok,
  type RawRecord,
  type Result,
  type SessionSummary,
  type TerminalDisplay,
  type Turn,
} from "@agent-bridge/protocol";
import { exportCast, exportRawJsonl, type TermEntry } from "@agent-bridge/raw";
import type { ScreenSnapshot } from "@agent-bridge/term";

import type { BridgeEngine } from "./engine.js";
import { type Answer, OutputPump, type Route } from "./pump.js";
import type { BridgeConfig, BridgeInput, BridgeNotice, BridgeOutput, FileCursor, HookRequest, SessionHead, SessionSpec, SummaryPage, SummaryQuery, TerminalSpec, TurnPage } from "./types.js";

/** An inclusive range of sequence numbers; open ends are unbounded. */
export interface SeqRange {
  readonly from?: number;
  readonly to?: number;
}

/**
 * Where sessions live. The product picks the technology (SQLite, Postgres,
 * files…); the bridge relies on these rules, which the store suite in
 * `@agent-bridge/conformance` checks:
 *
 * 1. **Verbatim**: what is appended is read back unchanged.
 * 2. **Ordered**: per session and stream (events: per epoch), `seq`
 *    strictly increases; an append that does not increase it is rejected.
 * 3. **Append-only**: raw records and the terminal log are never rewritten
 *    or deleted; events and the projection of an older epoch may be deleted
 *    once a newer epoch began.
 * 4. **Range reads**: any `seq` range can be read back, in order.
 * 5. **Projection**: `putTurn`, `putItem`, `putInteraction` overwrite by
 *    (session, epoch, id); `readTurns` returns the latest `limit` turns below
 *    `before_pos` with their items and interactions.
 * 6. **Summaries**: `putSummary` overwrites by session id; `listSummaries`
 *    pages newest `last_activity_at` first.
 */
export interface Store {
  appendRaw(session: string, record: RawRecord): Promise<void>;
  appendEvent(session: string, envelope: EventEnvelope): Promise<void>;
  appendTerm(session: string, entry: TermEntry): Promise<void>;
  /** A new epoch starts: its events and projection are stored from now on. */
  beginEpoch(session: string, epoch: number, decoder: string): Promise<void>;
  readRaw(session: string, range?: SeqRange): Promise<RawRecord[]>;
  readEvents(session: string, epoch: number, range?: SeqRange): Promise<EventEnvelope[]>;
  readTerm(session: string, range?: SeqRange): Promise<TermEntry[]>;
  /** Where the session's streams end, the current epoch, and the file cursors. */
  head(session: string): Promise<SessionHead>;
  writeCursor(session: string, path: string, cursor: FileCursor): Promise<void>;
  putSummary(summary: SessionSummary): Promise<void>;
  listSummaries(query: SummaryQuery): Promise<SummaryPage>;
  putTurn(session: string, epoch: number, turn: Turn): Promise<void>;
  putItem(session: string, epoch: number, item: Item): Promise<void>;
  putInteraction(session: string, epoch: number, interaction: Interaction): Promise<void>;
  readTurns(session: string, epoch: number, query: { before_pos?: number; limit: number }): Promise<TurnPage>;
  /**
   * Optional: carries out several writes of one session at once, in order,
   * all of them or none (one transaction), resolving once they are stored.
   * The driver then hands it the writes of a session that one engine step
   * produced, instead of calling the methods above one by one: a store whose
   * every commit costs (a database on disk) writes a long history much
   * faster. Each write is checked by the same rules as its method.
   */
  writeBatch?(session: string, writes: readonly StoreWrite[]): Promise<void>;
}

/**
 * What a store's read rejects with when the store cannot be reached for now
 * (it is kept elsewhere, as a {@link ShippedStore} is): the driver tells the
 * engine (`history_read_failed` with `unavailable`), and a session that was
 * loading goes on recording its sources without decoding them, and tries
 * reading again later. Any other failure is a failure.
 */
export class StoreUnavailableError extends Error {
  readonly unavailable = true;

  constructor(message = "the store cannot be reached now") {
    super(message);
    this.name = "StoreUnavailableError";
  }
}

/** Whether a store failure is {@link StoreUnavailableError} (by its flag, so a copy from another bundle counts too). */
export function isStoreUnavailable(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { unavailable?: unknown }).unavailable === true;
}

/** A write the engine asks of the store: what {@link Store.writeBatch} takes. */
export type StoreWrite = Extract<BridgeOutput, { type: "store_raw" | "store_event" | "store_term" | "store_cursor" | "store_turn" | "store_item" | "store_interaction" | "begin_epoch" }>;

/** Carries out one write through the store's own method for it. */
export function applyStoreWrite(store: Store, write: StoreWrite): Promise<void> {
  switch (write.type) {
    case "store_raw":
      return store.appendRaw(write.session, write.record);
    case "store_event":
      return store.appendEvent(write.session, write.envelope);
    case "store_term":
      return store.appendTerm(write.session, write.entry);
    case "store_turn":
      return store.putTurn(write.session, write.epoch, write.turn);
    case "store_item":
      return store.putItem(write.session, write.epoch, write.item);
    case "store_interaction":
      return store.putInteraction(write.session, write.epoch, write.interaction);
    case "begin_epoch":
      return store.beginEpoch(write.session, write.epoch, write.decoder);
    case "store_cursor":
      return store.writeCursor(write.session, write.path, write.cursor);
  }
}

/** Files the agent writes, as the product can reach them. */
export interface AgentFs {
  /** Up to `length` bytes at `offset`; fewer at the end of the file; `undefined` if it does not exist. */
  read(path: string, offset: number, length: number): Promise<Uint8Array | undefined>;
  /** Size and platform identity (inode or the like); `undefined` if it does not exist. */
  stat?(path: string): Promise<{ size: number; file_id?: string } | undefined>;
  /** File names in a directory; `undefined` if it does not exist. */
  list?(path: string): Promise<string[] | undefined>;
  /** Replaces a file (configuration plans the user agreed to). */
  write(path: string, data: Uint8Array): Promise<void>;
}

/** The terminals sessions run in. */
export interface Terminals {
  write(session: string, bytes: Uint8Array): Promise<void> | void;
  display?(session: string, display: TerminalDisplay): Promise<void> | void;
  resize(session: string, cols: number, rows: number): Promise<void> | void;
}

/** Client connections. */
export interface Clients {
  /**
   * Sends bytes. Resolve once the transport has taken them and can take
   * more: the bridge measures backpressure by it, and a client that does
   * not keep up skips terminal output and gets a fresh picture later.
   */
  send(conn: string, bytes: Uint8Array): Promise<void> | void;
  close(conn: string, reason: string): Promise<void> | void;
}

/** Structured connections to agents. */
export interface AgentLinks {
  send(session: string, bytes: Uint8Array): Promise<void> | void;
}

/** Starting and stopping agents (`bridge.lifecycle@1`). */
export interface Launcher {
  /** Starts the agent in a new terminal (resolving `workspace` to a directory). */
  launch(
    session: string,
    request: LaunchRequest,
    spec: LaunchSpec,
    options: { readonly workspace?: string; readonly ext?: Ext; readonly external_auth?: boolean },
  ): Promise<{ ok: boolean; run?: string; terminal?: TerminalSpec; reason?: string }>;
  /** Ends the agent process. */
  stop(session: string): Promise<void> | void;
}

/** Uploaded files put where the agent can read them. */
export interface Attachments {
  /** The path the agent can read, or `undefined` when it cannot be staged. */
  stage(session: string, ref: string): Promise<string | undefined>;
}

/** Configuration changes the user must agree to (folder trust, hooks). */
export interface Plans {
  /** Asks the user and applies the plan; resolves whether it was applied. */
  apply(plan: InstallPlan): Promise<boolean>;
}

/** Extension methods (`_<ns>/<method>`) the product handles. */
export interface Extensions {
  /** The result; throw `{ code, message, data? }` for an error. */
  call(conn: string, method: string, params: JsonValue | undefined): Promise<JsonValue>;
}

/** The product's clock. */
export interface Clock {
  now(): number;
}

/** What the product implements for the {@link Bridge}. */
export interface BridgeIo {
  readonly store: Store;
  readonly fs: AgentFs;
  readonly clients: Clients;
  readonly terminals?: Terminals;
  readonly links?: AgentLinks;
  readonly launcher?: Launcher;
  readonly attachments?: Attachments;
  readonly plans?: Plans;
  readonly extensions?: Extensions;
  readonly clock: Clock;
}

/** The HTTP response for a hook request. */
export interface HookHttpResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: Uint8Array;
}

/** An error's message, whatever was thrown. */
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Outputs that write to the store: a failure of one is remembered per session. */
const STORES: ReadonlySet<string> = new Set(["store_raw", "store_event", "store_term", "store_cursor", "store_turn", "store_item", "store_interaction", "begin_epoch"]);

const isStoreWrite = (o: BridgeOutput): o is StoreWrite => STORES.has(o.type);

/** A projection write: a row of a turn, an item or an interaction. */
type ProjectionRow = Extract<StoreWrite, { type: "store_turn" | "store_item" | "store_interaction" }>;

const isProjectionRow = (write: StoreWrite): write is ProjectionRow => write.type === "store_turn" || write.type === "store_item" || write.type === "store_interaction";

const NOW: Route = { kind: "now" };

/**
 * Connects a {@link BridgeEngine} to the interfaces the product implements.
 * It performs no I/O itself: each entry point feeds the engine, then carries
 * out the outputs through `Store`, `AgentFs`, `Terminals`, `Clients` and
 * `AgentLinks`, feeding results (file reads, stored history) back in.
 *
 * Outputs run in lanes. Each lane runs one output at a time, in the order the
 * engine produced them; lanes run independently of each other:
 *
 * - one lane per session for its store appends and reads, file reads and
 *   notices, so a slow session never holds up another;
 * - one lane per session for what goes to its terminal or agent connection;
 * - one lane per client connection and session for the frames about that
 *   session (in order, without waiting for other sessions), and one per
 *   connection for the rest.
 *
 * A frame that carries stored state (`client_send` with `durable`) waits
 * until its session's lane has carried out everything before it, and is
 * dropped if one of the session's stores before it failed: nothing reaches
 * a client before it is stored. The engine hears about the failure
 * (`store_failed`) at once, so frames it makes afterwards know about it.
 * Terminal output frames keep their place among a session's frames but do
 * not wait for stores.
 */
export class Bridge {
  readonly engine: BridgeEngine;
  readonly #io: BridgeIo;
  readonly #listeners = new Set<(notice: BridgeNotice) => void>();
  readonly #recorders = new Set<(input: BridgeInput) => void>();
  readonly #outputRecorders = new Set<(output: BridgeOutput) => void>();
  /** Hook requests waiting for their response (a held hook answers later). */
  readonly #hooks = new Map<string, (response: HookHttpResponse) => void>();
  readonly #pump: OutputPump<BridgeOutput>;
  #nextHook = 1;

  constructor(engine: BridgeEngine, io: BridgeIo) {
    this.engine = engine;
    this.#io = io;
    const store = io.store;
    this.#pump = new OutputPump<BridgeOutput>({
      route: (o) => this.#route(o),
      perform: (o, answer) => this.#perform(o, answer),
      failed: (o, reason) => this.#emit({ kind: "error", code: "io_failed", message: `${o.type}: ${reason}` }),
      storeFailed: (session, writes, reason, batched, answer) => this.#storeFailed(session, writes as StoreWrite[], reason, batched, answer),
      drained: (conn, answer) => answer(this.#feed({ type: "client_drained", conn, now_ms: this.#now() })),
      get writeBatch() {
        return store.writeBatch ? (session: string, writes: readonly BridgeOutput[]) => store.writeBatch!(session, writes as StoreWrite[]) : undefined;
      },
    });
  }

  /** Subscribes to notices: numbered events, sessions opened and closed, diagnostics, errors. Returns an unsubscribe function. */
  onEvent(listener: (notice: BridgeNotice) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Taps every input given to the engine, in order. Writing them as JSON
   * lines records a session as a fixture (`bridge.jsonl`) that the
   * conformance suite replays.
   */
  onInput(recorder: (input: BridgeInput) => void): () => void {
    this.#recorders.add(recorder);
    return () => this.#recorders.delete(recorder);
  }

  /**
   * Taps every output of the engine, in the order the engine produced them
   * (before the driver carries them out). A recording keeps the writes to the
   * agent as `expected.writes.jsonl`, which bridge replays compare.
   */
  onOutput(recorder: (output: BridgeOutput) => void): () => void {
    this.#outputRecorders.add(recorder);
    return () => this.#outputRecorders.delete(recorder);
  }

  /**
   * Starts bridging a session (again, after a restart: pass `reattach` when
   * its terminal is still alive). Resolves once the store's head is read
   * (and history read back for a session with a live source); rejects when
   * the session could not be opened.
   */
  async openSession(spec: SessionSpec): Promise<void> {
    await this.#submit(this.#feed({ type: "open_session", spec, now_ms: this.#now() }));
    if (!this.engine.sessions().includes(spec.id)) throw new Error(`session ${spec.id} could not be opened`);
  }

  /** Confirms the product holds this native session's live terminal. */
  takeOverTerminal(session: string, attached: Omit<Extract<BridgeInput, { type: "take_over_terminal" }>, "type" | "session" | "now_ms">): Promise<void> {
    return this.#submit(this.#feed({ type: "take_over_terminal", session, ...attached, now_ms: this.#now() }));
  }

  /** The agent process of a session ended. */
  closeSession(session: string, reason?: string): Promise<void> {
    return this.#submit(this.#feed(reason === undefined ? { type: "close_session", session, now_ms: this.#now() } : { type: "close_session", session, reason, now_ms: this.#now() }));
  }

  /** The product deleted a session's data. */
  forgetSession(session: string): Promise<void> {
    return this.#submit(this.#feed({ type: "forget_session", session, now_ms: this.#now() }));
  }

  /** Facts the product found out while the session runs. */
  sessionFacts(session: string, facts: Omit<Extract<BridgeInput, { type: "session_facts" }>, "type" | "session" | "now_ms">): Promise<void> {
    return this.#submit(this.#feed({ type: "session_facts", session, ...facts, now_ms: this.#now() }));
  }

  onTerminalOutput(session: string, bytes: Uint8Array): Promise<void> {
    return this.#submit(this.#feed({ type: "terminal_output", session, bytes, now_ms: this.#now() }));
  }

  onTerminalResized(session: string, cols: number, rows: number): Promise<void> {
    return this.#submit(this.#feed({ type: "terminal_resized", session, cols, rows, now_ms: this.#now() }));
  }

  /** The product's local window for the terminal has this size. */
  onTerminalViewResized(session: string, cols: number, rows: number): Promise<void> {
    return this.#submit(this.#feed({ type: "terminal_view_resized", session, cols, rows, now_ms: this.#now() }));
  }

  onScreen(session: string, snapshot: ScreenSnapshot): Promise<void> {
    return this.#submit(this.#feed({ type: "screen", session, snapshot, now_ms: this.#now() }));
  }

  /**
   * Handles a hook request. Resolves with the HTTP response: right away for
   * most hooks; for a hook the bridge holds for a remote answer, once the
   * answer (or "no decision") is there.
   */
  onHookHttp(request: HookRequest): Promise<HookHttpResponse> {
    return this.#waitForHook((hook_id) => ({ type: "hook_http", hook_id, request, now_ms: this.#now() }));
  }

  /** Deliver an event after the product has authenticated its source and matched it to this open session. */
  onSessionHook(session: string, body: Uint8Array): Promise<HookHttpResponse> {
    return this.#waitForHook((hook_id) => ({ type: "session_hook", hook_id, session, body, now_ms: this.#now() }));
  }

  #waitForHook(input: (hookId: string) => BridgeInput): Promise<HookHttpResponse> {
    const hookId = `h${this.#nextHook++}`;
    const response = new Promise<HookHttpResponse>((resolve) => this.#hooks.set(hookId, resolve));
    void this.#submit(this.#feed(input(hookId)));
    return response;
  }

  fileChanged(path: string): Promise<void> {
    return this.#submit(this.#feed({ type: "file_changed", path, now_ms: this.#now() }));
  }

  onAgentBytes(session: string, bytes: Uint8Array): Promise<void> {
    return this.#submit(this.#feed({ type: "agent_bytes", session, bytes, now_ms: this.#now() }));
  }

  onAgentClosed(session: string): Promise<void> {
    return this.#submit(this.#feed({ type: "agent_closed", session, now_ms: this.#now() }));
  }

  onClientConnected(conn: string): Promise<void> {
    return this.#submit(this.#feed({ type: "client_connected", conn, now_ms: this.#now() }));
  }

  onClientBytes(conn: string, bytes: Uint8Array): Promise<void> {
    return this.#submit(this.#feed({ type: "client_bytes", conn, bytes, now_ms: this.#now() }));
  }

  onClientClosed(conn: string): Promise<void> {
    return this.#submit(this.#feed({ type: "client_closed", conn, now_ms: this.#now() }));
  }

  /** The local user typed at the session's terminal (the product writes those keys itself). */
  onLocalInput(session: string): Promise<void> {
    return this.#submit(this.#feed({ type: "local_input", session, now_ms: this.#now() }));
  }

  /** Lets time pass. Call it regularly (every few hundred milliseconds). */
  tick(): Promise<void> {
    return this.#submit(this.#feed({ type: "tick", now_ms: this.#now() }));
  }

  /** Tells the bridge that its store can be reached again, retrying recording sessions at once instead of waiting for `tick`. */
  storeConnected(): Promise<void> {
    return this.#submit(this.#feed({ type: "store_connected", now_ms: this.#now() }));
  }

  /** Updates dynamic bridge capabilities (`lifecycle` / `import`), recomputes the cached capability set, and pushes `hosts/changed` to initialized clients when they differ. */
  updateCapabilities(update: { readonly lifecycle?: BridgeConfig["lifecycle"]; readonly import?: BridgeConfig["import"] }): Promise<void> {
    return this.#submit(this.#feed({ type: "update_capabilities", ...update, now_ms: this.#now() }));
  }

  /** Asks the user to agree to a configuration plan and applies it through `Plans`. */
  applyPlan(plan: InstallPlan): Promise<void> {
    return this.#submit(this.engine.applyPlan(plan));
  }

  /** Resolves once every output, including those of reads it led to, has been carried out. */
  idle(): Promise<void> {
    return this.#pump.idle();
  }

  #now(): number {
    return this.#io.clock.now();
  }

  #feed(input: BridgeInput): BridgeOutput[] {
    for (const recorder of this.#recorders) recorder(input);
    const outputs = this.engine.handle(input);
    for (const recorder of this.#outputRecorders) for (const o of outputs) recorder(o);
    return outputs;
  }

  /** Queues a step's outputs on their lanes; resolves once they, and what results they led to, are carried out. */
  #submit(outputs: readonly BridgeOutput[]): Promise<void> {
    return this.#pump.submit(outputs);
  }

  /**
   * The lane of an output: a session's stores, reads and notices on one; what
   * goes to its terminal or agent on another; frames per client connection
   * and session; the rest on one global lane. Hook answers and notices about
   * no session go at once.
   */
  #route(o: BridgeOutput): Route {
    switch (o.type) {
      case "hook_response":
        return NOW;
      case "notify":
        // Notices about a session follow its stores, like what clients get.
        if (o.notice.kind === "event" || o.notice.kind === "session_opened" || o.notice.kind === "session_closed") {
          return { kind: "store", session: o.notice.kind === "session_opened" ? o.notice.session.id : o.notice.session, follows: true };
        }
        return NOW;
      case "client_send":
      case "client_close": {
        const session = o.type === "client_send" ? o.session : undefined;
        const durable = o.type === "client_send" && o.durable === true && session !== undefined;
        return { kind: "client", conn: o.conn, lane: `conn:${o.conn}:${session ?? ""}`, frame: o.type === "client_send", ...(durable ? { after: session } : {}) };
      }
      case "terminal_write":
      case "terminal_display":
      case "terminal_resize":
      case "agent_send":
      case "launch":
      case "stop_agent":
        return { kind: "lane", lane: `agent:${o.session}`, ...(o.type === "terminal_write" && o.durable === true ? { after: o.session } : {}) };
      case "put_summary":
        return { kind: "store", session: o.summary.id };
      default: {
        const session = "session" in o && typeof o.session === "string" ? o.session : undefined;
        return session === undefined ? { kind: "lane", lane: "global" } : { kind: "store", session, write: isStoreWrite(o) };
      }
    }
  }

  /**
   * The store could not carry out some of a session's writes (`batched`: one
   * `writeBatch`, none of them stored). The engine hears it once per kind of
   * write: for an event, the last one, which says how far the loss goes; for
   * projection rows, every row of that kind, which it writes again.
   */
  #storeFailed(session: string, writes: readonly StoreWrite[], reason: string, batched: boolean, answer: Answer<BridgeOutput>): void {
    const kinds = [...new Set(writes.map((w) => w.type))];
    this.#emit({ kind: "error", code: "io_failed", message: batched ? `${writes.length} store writes (${kinds.join(", ")}): ${reason}` : `${writes[0]!.type}: ${reason}` });
    const last = new Map<string, StoreWrite>();
    for (const write of writes) last.set(write.type, write);
    for (const write of last.values()) {
      const rows = writes.filter((w): w is ProjectionRow => isProjectionRow(w) && w.type === write.type);
      const lost = write.type === "store_event" ? { epoch: write.envelope.epoch, seq: write.envelope.seq } : rows.length > 0 ? { rows } : {};
      answer(this.#feed({ type: "store_failed", session, output: write.type, ...lost, reason, now_ms: this.#now() }));
    }
  }

  /** Carries out one output; what the engine answers to its result goes to `answer`. Notices and hook answers are done at once. */
  #perform(o: BridgeOutput, answer: Answer<BridgeOutput>): Promise<void> | void {
    switch (o.type) {
      case "hook_response": {
        const resolve = this.#hooks.get(o.hook_id);
        this.#hooks.delete(o.hook_id);
        resolve?.({ status: o.status, headers: o.headers, body: o.body });
        return;
      }
      case "notify":
        return this.#emit(o.notice);
      default:
        return this.#carryOut(o, answer);
    }
  }

  async #carryOut(o: Exclude<BridgeOutput, { type: "hook_response" | "notify" }>, answer: Answer<BridgeOutput>): Promise<void> {
    const io = this.#io;
    const reason = messageOf;
    switch (o.type) {
      case "load_session": {
        let head: SessionHead;
        try {
          head = await io.store.head(o.session);
        } catch (error) {
          return answer(this.#feed({ type: "session_load_failed", session: o.session, reason: reason(error) }));
        }
        return answer(this.#feed({ type: "session_loaded", session: o.session, head }));
      }
      case "read_raw":
        try {
          return answer(this.#feed({ type: "raw_read", session: o.session, request: o.request, records: await io.store.readRaw(o.session, { from: o.from, to: o.to }) }));
        } catch (error) {
          return answer(this.#feed(readFailed(o.session, o.request, error)));
        }
      case "read_events":
        try {
          return answer(this.#feed({ type: "events_read", session: o.session, request: o.request, events: await io.store.readEvents(o.session, o.epoch, { from: o.from, to: o.to }) }));
        } catch (error) {
          return answer(this.#feed(readFailed(o.session, o.request, error)));
        }
      case "read_turns":
        try {
          const page = await io.store.readTurns(o.session, o.epoch, { ...(o.before_pos === undefined ? {} : { before_pos: o.before_pos }), limit: o.limit });
          return answer(this.#feed({ type: "turns_read", session: o.session, request: o.request, page }));
        } catch (error) {
          return answer(this.#feed(readFailed(o.session, o.request, error)));
        }
      case "list_summaries":
        try {
          return answer(this.#feed({ type: "summaries_listed", request: o.request, page: await io.store.listSummaries(o.query) }));
        } catch (error) {
          return answer(this.#feed({ type: "summaries_list_failed", request: o.request, reason: reason(error) }));
        }
      case "store_raw":
      case "store_event":
      case "store_term":
      case "store_turn":
      case "store_item":
      case "store_interaction":
      case "begin_epoch":
      case "store_cursor":
        await applyStoreWrite(io.store, o);
        return;
      case "put_summary":
        await io.store.putSummary(o.summary);
        return;
      case "read_file":
        try {
          const bytes = await io.fs.read(o.path, o.offset, o.length);
          return answer(this.#feed({ type: "file_read", path: o.path, offset: o.offset, bytes: bytes ?? new Uint8Array(), now_ms: this.#now() }));
        } catch (error) {
          return answer(this.#feed({ type: "file_read_failed", path: o.path, offset: o.offset, reason: reason(error), now_ms: this.#now() }));
        }
      case "stat_file":
        try {
          const stat = io.fs.stat ? await io.fs.stat(o.path) : undefined;
          if (!stat) return answer(this.#feed({ type: "file_stat_failed", path: o.path, reason: io.fs.stat ? "no such file" : "stat is not supported", now_ms: this.#now() }));
          return answer(this.#feed({ type: "file_stat", path: o.path, size: stat.size, ...(stat.file_id === undefined ? {} : { file_id: stat.file_id }), now_ms: this.#now() }));
        } catch (error) {
          return answer(this.#feed({ type: "file_stat_failed", path: o.path, reason: reason(error), now_ms: this.#now() }));
        }
      case "list_dir":
        try {
          const entries = io.fs.list ? await io.fs.list(o.path) : undefined;
          return answer(this.#feed({ type: "dir_listed", request: o.request, path: o.path, entries: entries ?? [], now_ms: this.#now() }));
        } catch (error) {
          return answer(this.#feed({ type: "dir_list_failed", request: o.request, path: o.path, reason: reason(error), now_ms: this.#now() }));
        }
      case "terminal_write":
        await required(io.terminals, "terminals").write(o.session, o.bytes);
        return;
      case "terminal_display":
        await required(io.terminals, "terminals").display?.(o.session, o.display);
        return;
      case "terminal_resize":
        await required(io.terminals, "terminals").resize(o.session, o.cols, o.rows);
        return;
      case "agent_send":
        await required(io.links, "links").send(o.session, o.bytes);
        return;
      case "launch": {
        let result: { ok: boolean; run?: string; terminal?: TerminalSpec; reason?: string };
        try {
          result = await required(io.launcher, "launcher").launch(o.session, o.request, o.spec, {
            ...(o.workspace === undefined ? {} : { workspace: o.workspace }),
            ...(o.ext ? { ext: o.ext } : {}),
            ...(o.external_auth ? { external_auth: true } : {}),
          });
        } catch (error) {
          result = { ok: false, reason: reason(error) };
        }
        return answer(
          this.#feed({
            type: "launch_result",
            session: o.session,
            ok: result.ok,
            ...(result.run === undefined ? {} : { run: result.run }),
            ...(result.terminal === undefined ? {} : { terminal: result.terminal }),
            ...(result.reason === undefined ? {} : { reason: result.reason }),
            now_ms: this.#now(),
          }),
        );
      }
      case "stop_agent":
        await required(io.launcher, "launcher").stop(o.session);
        return;
      case "stage_attachment": {
        let path: string | undefined;
        try {
          path = await required(io.attachments, "attachments").stage(o.session, o.ref);
        } catch {
          path = undefined;
        }
        return answer(this.#feed({ type: "attachment_staged", session: o.session, ref: o.ref, ...(path === undefined ? {} : { path }), now_ms: this.#now() }));
      }
      case "apply_plan": {
        try {
          const applied = await required(io.plans, "plans").apply(o.plan);
          return answer(this.#feed({ type: "plan_applied", request: o.request, ok: applied }));
        } catch (error) {
          return answer(this.#feed({ type: "plan_applied", request: o.request, ok: false, reason: reason(error) }));
        }
      }
      case "extension_call":
        try {
          const result = await required(io.extensions, "extensions").call(o.conn, o.method, o.params);
          return answer(this.#feed({ type: "extension_result", request: o.request, result }));
        } catch (error) {
          const object = typeof error === "object" && error !== null && "code" in error ? (error as JsonValue) : { code: -32603, message: reason(error) };
          return answer(this.#feed({ type: "extension_result", request: o.request, error: object }));
        }
      case "client_send":
        await io.clients.send(o.conn, o.bytes);
        return;
      case "client_close":
        await io.clients.close(o.conn, o.reason);
        return;
    }
  }

  #emit(notice: BridgeNotice): void {
    for (const listener of this.#listeners) {
      try {
        listener(notice);
      } catch {
        // A failing listener must not stop the bridge or other listeners.
      }
    }
  }
}

/** The engine's input for a failed history read: `unavailable` when the store cannot be reached for now. */
function readFailed(session: string, request: string, error: unknown): Extract<BridgeInput, { type: "history_read_failed" }> {
  return { type: "history_read_failed", session, request, reason: messageOf(error), ...(isStoreUnavailable(error) ? { unavailable: true } : {}) };
}

function required<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`no ${name} were given to the bridge`);
  return value;
}

/** Options of {@link exportSession}. */
export interface ExportOptions {
  /** Terminal size when the log has no resize entry. Default 80×24. */
  readonly cols?: number;
  readonly rows?: number;
}

/**
 * Exports a stored session in the exchange format: `raw.jsonl` (raw
 * records) and `term.cast` (the terminal log as asciicast v2, absent when
 * the session had no terminal). Works with any {@link Store}.
 */
export async function exportSession(store: Store, session: string, options: ExportOptions = {}): Promise<Result<{ "raw.jsonl": string; "term.cast"?: string }, string>> {
  try {
    const [raw, term] = await Promise.all([store.readRaw(session), store.readTerm(session)]);
    const files: { "raw.jsonl": string; "term.cast"?: string } = { "raw.jsonl": exportRawJsonl(raw) };
    if (term.length > 0) {
      const first = term.find((e) => e.kind === "resize");
      const size = first?.kind === "resize" ? first : { cols: options.cols ?? 80, rows: options.rows ?? 24 };
      files["term.cast"] = exportCast(term, { cols: size.cols, rows: size.rows, startMs: term[0]!.at_ms });
    }
    return ok(files);
  } catch (error) {
    return err(messageOf(error));
  }
}
