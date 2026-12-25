import {
  type Capabilities,
  type Command,
  type Cursor,
  EVENT_METHOD,
  type EventEnvelope,
  EventEnvelopeSchema,
  err,
  expandTurn,
  HistoryResultSchema,
  type HostInfo,
  type InitializeResult,
  InitializeResultSchema,
  ItemStreamSchema,
  inputFinal,
  isExtensionMethod,
  type JsonObject,
  type JsonValue,
  knownEvent,
  mergeHistory,
  mergeStatus,
  NOTIFICATIONS,
  ok,
  type PendingInput,
  type ResetReason,
  type Result,
  SessionResetSchema,
  type SessionSnapshot,
  type SessionStatus,
  SessionStatusSchema,
  type SessionSummary,
  SessionSyncedSchema,
  SessionsChangedSchema,
  SessionsListResultSchema,
  SnapshotDraft,
  SubscribeResultSchema,
  TerminalInfoSchema,
  type TerminalInputDropped,
  TerminalInputDroppedSchema,
  type TerminalState,
  TerminalStateSchema,
  TurnResultSchema,
} from "@agent-bridge/protocol";
import {
  DEFAULT_MAX_PAYLOAD,
  type ErrorObject,
  encodeFrame,
  encodeRpc,
  FrameDecoder,
  type FrameError,
  FrameKind,
  failure,
  isErrorResponse,
  type Message,
  parsePacket,
  type RequestId,
  type Response,
  RpcErrorCode,
  request,
  success,
} from "@agent-bridge/wire";

/** Engine settings. */
export interface ClientConfig {
  /** How long a request may stay unanswered, in milliseconds. Default 30 000. */
  readonly requestTimeoutMs?: number;
  /** Largest frame payload accepted, in bytes. Default 16 MiB. */
  readonly maxFramePayload?: number;
  /** Client capabilities sent with `initialize` (via {@link ClientEngine.initialize}). */
  readonly capabilities?: Capabilities;
}

/**
 * Something the caller has to act on:
 *
 * - `send`: write these bytes to the transport (`request` is set when they carry a request);
 * - `response`: a request was answered;
 * - `timed_out`: a request was not answered in time; a late response is ignored;
 * - `input_closed`: a failed or cancelled input left the pending list without a delivered message;
 * - `session_changed`: read the new state with {@link ClientEngine.session};
 * - `resync`: subscribe to the session again: with `after` (missed events)
 *   or without (a new snapshot: the epoch changed, the bridge reset it);
 * - `synced`: a replay finished; live events follow;
 * - `status`: the transient status changed ({@link ClientEngine.status});
 * - `stream`: streamed text of an item changed ({@link ClientEngine.streamText});
 * - `list_changed`: the session list changed ({@link ClientEngine.list});
 * - `list_reset`: list the sessions again and watch from the new cursor;
 * - `host_changed`: an upstream bridge's state or capabilities changed (`hosts/changed`);
 * - `notification`: an extension notification (`_<ns>/<method>`) from the bridge;
 * - `terminal`: terminal output on a channel; `terminal_state`, `input_dropped`: terminal notifications;
 * - `protocol_error`: the bridge sent something malformed; the stream is still usable;
 * - `fatal`: the byte stream is broken; close the connection.
 */
export type ClientOutput =
  | { readonly type: "send"; readonly request?: RequestId; readonly bytes: Uint8Array }
  | { readonly type: "response"; readonly request: RequestId; readonly outcome: Result<JsonValue, ErrorObject> }
  | { readonly type: "timed_out"; readonly request: RequestId }
  | { readonly type: "input_closed"; readonly session: string; readonly input: PendingInput }
  | { readonly type: "session_changed"; readonly session: string }
  | { readonly type: "resync"; readonly session: string; readonly reason: ResetReason; readonly after?: Cursor }
  | { readonly type: "synced"; readonly session: string }
  | { readonly type: "status"; readonly session: string }
  | { readonly type: "stream"; readonly session: string; readonly item: string }
  | { readonly type: "list_changed" }
  | { readonly type: "list_reset" }
  | { readonly type: "host_changed"; readonly host: HostInfo }
  | { readonly type: "notification"; readonly method: string; readonly params?: JsonValue }
  | { readonly type: "terminal"; readonly channel: number; readonly bytes: Uint8Array }
  | { readonly type: "terminal_state"; readonly state: TerminalState }
  | { readonly type: "input_dropped"; readonly dropped: TerminalInputDropped }
  | { readonly type: "protocol_error"; readonly message: string }
  | { readonly type: "fatal"; readonly error: FrameError };

/** What the answer to a request does. */
type PendingKind = "initialize" | "subscribe" | "unsubscribe" | "history" | "turn" | "list" | "watch" | "attach" | "detach" | "other";

interface Pending {
  readonly kind: PendingKind;
  /** The session the request names; `""` when it names none. */
  readonly session: string;
  readonly deadlineMs: number;
}

/** The methods whose answer does something beyond the plain `response` output. */
const PENDING_KIND: Readonly<Partial<Record<Command["method"], PendingKind>>> = {
  initialize: "initialize",
  "session/subscribe": "subscribe",
  "session/unsubscribe": "unsubscribe",
  "session/history": "history",
  "session/turn": "turn",
  "sessions/list": "list",
  "sessions/watch": "watch",
  "terminal/attach": "attach",
  "terminal/take_control": "attach",
  "terminal/detach": "detach",
};

interface SessionState {
  /** The session's snapshot, kept up to date event by event without copying the timeline. */
  draft: SnapshotDraft;
  /** Waiting for `session/synced` after a replay. */
  replaying: boolean;
  /** Told to resubscribe; events are ignored until a new snapshot or replay arrives. */
  stale: boolean;
  status?: SessionStatus;
  /** Streamed text by item: the stored version it extends, the last chunk, the text so far. */
  readonly streams: Map<string, { rev: number; chunk: number; field: "text" | "output"; text: string }>;
}

/**
 * Client-side sync engine: a state machine with no I/O. The caller owns the
 * transport and the clock: bytes from the bridge go into {@link onBytes},
 * requests into {@link command}, the time into {@link tick}. Every call
 * returns the outputs to act on. Snapshots are kept with the protocol
 * reducer (a `SnapshotDraft` per session, the rules of `applyEnvelope`):
 * compare the epoch, then the seq; a different epoch is never a duplicate.
 * An event updates the draft in place, through an index by id, so it costs
 * the same however long the timeline is; `session(id)` gives an immutable
 * snapshot, made when asked and kept until the next change. There is one way
 * to recover: drop the session's state and take a new snapshot.
 */
export class ClientEngine {
  readonly #timeoutMs: number;
  readonly #frames: FrameDecoder;
  readonly #capabilities: Capabilities;
  #nowMs = 0;
  #nextId = 1;
  readonly #pending = new Map<RequestId, Pending>();
  readonly #sessions = new Map<string, SessionState>();
  /** Terminal channel by session, while attached; a client may attach without subscribing. */
  readonly #channels = new Map<string, number>();
  #initialized: InitializeResult | undefined;
  #list: { cursor?: Cursor; summaries: Map<string, SessionSummary>; watching: boolean } = { summaries: new Map(), watching: false };

  constructor(config: ClientConfig = {}) {
    this.#timeoutMs = config.requestTimeoutMs ?? 30_000;
    this.#frames = new FrameDecoder(config.maxFramePayload ?? DEFAULT_MAX_PAYLOAD);
    this.#capabilities = config.capabilities ?? {};
  }

  /** The bridge's answer to `initialize`, once received. */
  get initialized(): InitializeResult | undefined {
    return this.#initialized;
  }

  /** The snapshot of a subscribed session, kept current. */
  session(id: string): SessionSnapshot | undefined {
    return this.#sessions.get(id)?.draft.snapshot();
  }

  /** Restore an immutable snapshot from this same bridge before subscribing after its cursor.
   * Older requests still receive responses, but cannot change the restored session. */
  restoreSession(snapshot: SessionSnapshot): void {
    const id = snapshot.session.id;
    for (const [request, pending] of this.#pending) {
      if (pending.session === id) this.#pending.set(request, { ...pending, kind: "other" });
    }
    this.#setChannel(id, undefined);
    this.#sessions.set(id, { draft: new SnapshotDraft(snapshot), replaying: false, stale: true, streams: new Map() });
  }

  /** True after a fresh snapshot or the matching session/synced at the end of replay. */
  isSessionSynced(id: string): boolean {
    const state = this.#sessions.get(id);
    return !!state && !state.stale && !state.replaying;
  }

  /** All subscribed sessions. */
  sessions(): SessionSnapshot[] {
    return [...this.#sessions.values()].map((s) => s.draft.snapshot());
  }

  /** The latest transient status of a session (`session.status@1`). */
  status(id: string): SessionStatus | undefined {
    return this.#sessions.get(id)?.status;
  }

  /** Streamed text of an item beyond its stored version (`stream.delta@1`), if any. */
  streamText(session: string, item: string): { field: "text" | "output"; text: string } | undefined {
    const stream = this.#sessions.get(session)?.streams.get(item);
    return stream ? { field: stream.field, text: stream.text } : undefined;
  }

  /** The session list as listed and pushed (`bridge.sessions@1`), newest activity first. */
  list(): SessionSummary[] {
    return [...this.#list.summaries.values()].sort((a, b) => (a.last_activity_at < b.last_activity_at ? 1 : a.last_activity_at > b.last_activity_at ? -1 : 0));
  }

  /**
   * The frame channel of a session's terminal plane, if attached: named by
   * the answer to `session/subscribe { terminal: true }`, `terminal/attach`
   * or `terminal/take_control`; gone after `terminal/detach`,
   * `session/unsubscribe` or subscribing again without the terminal.
   */
  terminalChannel(session: string): number | undefined {
    return this.#channels.get(session);
  }

  /** Number of requests waiting for a response. */
  get pendingRequests(): number {
    return this.#pending.size;
  }

  /** Sends `initialize` with this engine's client capabilities. */
  initialize(client: { name: string; version?: string }, protocolVersions: readonly string[] = ["draft"]): ClientOutput[] {
    return this.command({
      method: "initialize",
      params: { protocol_versions: [...protocolVersions], client, ...(Object.keys(this.#capabilities).length > 0 ? { capabilities: this.#capabilities } : {}) },
    });
  }

  /** Issues a request. */
  command(command: Command): ClientOutput[] {
    return this.request(command.method, JSON.parse(JSON.stringify(command.params)) as JsonObject);
  }

  /** Issues a request for any method, extension methods (`_<ns>/<method>`) included. */
  request(method: string, params: JsonObject = {}, timeoutMs = this.#timeoutMs): ClientOutput[] {
    const id = this.#nextId++;
    const deadlineMs = this.#nowMs + timeoutMs;
    const session = typeof params.session === "string" ? params.session : "";
    const kind = PENDING_KIND[method as Command["method"]] ?? "other";
    this.#pending.set(id, { kind, session, deadlineMs });
    if (kind === "subscribe") {
      const state = this.#sessions.get(session);
      if (state) state.stale = true; // nothing applies until the answer
    }
    const message = request(id, method, JSON.parse(JSON.stringify(params)) as JsonObject);
    return [{ type: "send", request: id, bytes: encodeRpc(message) }];
  }

  /** Sends terminal input on a terminal channel. Terminal input is never sent again after a reconnect. */
  terminalInput(channel: number, bytes: Uint8Array): ClientOutput[] {
    return [{ type: "send", bytes: encodeFrame(FrameKind.TerminalInput, channel, bytes) }];
  }

  /** Advances the clock and expires overdue requests. */
  tick(nowMs: number): ClientOutput[] {
    this.#nowMs = Math.max(this.#nowMs, nowMs);
    const out: ClientOutput[] = [];
    for (const [id, pending] of this.#pending) {
      if (pending.deadlineMs <= this.#nowMs) {
        this.#pending.delete(id);
        out.push({ type: "timed_out", request: id });
      }
    }
    return out;
  }

  /** Handles bytes received from the bridge. */
  onBytes(bytes: Uint8Array): ClientOutput[] {
    const out: ClientOutput[] = [];
    const { frames, error } = this.#frames.push(bytes);
    for (const frame of frames) {
      if (frame.kind === FrameKind.Rpc) {
        const packet = parsePacket(frame.payload);
        if (!packet.ok) {
          out.push({ type: "protocol_error", message: packet.error.message });
          continue;
        }
        if (packet.value.kind === "batch") {
          out.push({ type: "protocol_error", message: "the bridge sent a batch" });
          continue;
        }
        this.#onMessage(packet.value.message, out);
      } else if (frame.kind === FrameKind.TerminalOutput) {
        out.push({ type: "terminal", channel: frame.channel, bytes: frame.payload });
      }
      // Clients do not receive terminal input; unknown kinds are skipped.
    }
    if (error) out.push({ type: "fatal", error });
    return out;
  }

  #onMessage(message: Message, out: ClientOutput[]): void {
    switch (message.kind) {
      case "response":
        return this.#onResponse(message, out);
      case "notification":
        return this.#onNotification(message.method, message.params, out);
      case "request": {
        // The bridge pings; anything else is not a client method.
        const reply =
          message.method === "ping"
            ? success(message.id, {})
            : failure(message.id, { code: RpcErrorCode.MethodNotFound, message: `method ${message.method} is not supported by this client`, data: { name: "method_not_found" } });
        out.push({ type: "send", bytes: encodeRpc(reply) });
        return;
      }
    }
  }

  #onNotification(method: string, params: unknown, out: ClientOutput[]): void {
    const parse = <T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { message: string } } }): T | undefined => {
      const parsed = schema.safeParse(params);
      if (parsed.success) return parsed.data;
      out.push({ type: "protocol_error", message: `bad ${method}: ${parsed.error.message}` });
      return undefined;
    };
    switch (method) {
      case EVENT_METHOD: {
        const envelope = parse(EventEnvelopeSchema);
        if (envelope) this.#onEvent(envelope, out);
        return;
      }
      case "session/reset": {
        const reset = parse(SessionResetSchema);
        const state = reset ? this.#sessions.get(reset.session) : undefined;
        if (!reset || !state || state.stale) return;
        state.stale = true;
        out.push({ type: "resync", session: reset.session, reason: reset.reason });
        return;
      }
      case "session/synced": {
        const synced = parse(SessionSyncedSchema);
        const state = synced ? this.#sessions.get(synced.session) : undefined;
        if (!synced || !state?.replaying) return;
        state.replaying = false;
        if (synced.cursor.epoch !== state.draft.cursor.epoch || synced.cursor.seq !== state.draft.cursor.seq) {
          state.stale = true;
          out.push({ type: "resync", session: synced.session, reason: "gap" });
          return;
        }
        out.push({ type: "synced", session: synced.session });
        return;
      }
      case "session/status": {
        const status = parse(SessionStatusSchema);
        const state = status ? this.#sessions.get(status.session) : undefined;
        if (!status || !state) return;
        state.status = mergeStatus(state.status, status);
        out.push({ type: "status", session: status.session });
        return;
      }
      case "session/item_stream": {
        const stream = parse(ItemStreamSchema);
        const state = stream ? this.#sessions.get(stream.session) : undefined;
        if (!stream || !state || state.stale) return;
        const item = state.draft.item(stream.item);
        const current = state.streams.get(stream.item);
        const expected = current && current.rev === stream.rev && current.field === stream.field ? current.chunk + 1 : 1;
        if (!item || item.rev !== stream.rev || stream.chunk !== expected) {
          // Out of step: drop the streamed text and wait for the stored version.
          if (state.streams.delete(stream.item)) out.push({ type: "stream", session: stream.session, item: stream.item });
          return;
        }
        state.streams.set(stream.item, { rev: stream.rev, chunk: stream.chunk, field: stream.field, text: (current && expected > 1 ? current.text : "") + stream.append });
        out.push({ type: "stream", session: stream.session, item: stream.item });
        return;
      }
      case "sessions/changed": {
        const changed = parse(SessionsChangedSchema);
        if (!changed || !this.#list.watching) return;
        const cursor = this.#list.cursor;
        if (!cursor || changed.cursor.epoch !== cursor.epoch || changed.cursor.seq !== cursor.seq + 1) {
          if (cursor && changed.cursor.epoch === cursor.epoch && changed.cursor.seq <= cursor.seq) return; // seen
          this.#list.watching = false;
          out.push({ type: "list_reset" });
          return;
        }
        this.#list.cursor = changed.cursor;
        for (const summary of changed.upsert ?? []) this.#list.summaries.set(summary.id, summary);
        for (const id of changed.remove ?? []) this.#list.summaries.delete(id);
        out.push({ type: "list_changed" });
        return;
      }
      case "hosts/changed": {
        const changed = parse(NOTIFICATIONS["hosts/changed"]);
        if (changed) out.push({ type: "host_changed", host: changed.host });
        return;
      }
      case "terminal/state": {
        const state = parse(TerminalStateSchema);
        if (state) out.push({ type: "terminal_state", state });
        return;
      }
      case "terminal/input_dropped": {
        const dropped = parse(TerminalInputDroppedSchema);
        if (dropped) out.push({ type: "input_dropped", dropped });
        return;
      }
      default:
        if (isExtensionMethod(method)) {
          out.push(params === undefined ? { type: "notification", method } : { type: "notification", method, params: params as JsonValue });
        }
        return; // unknown standard notifications are ignored
    }
  }

  #onResponse(response: Response, out: ClientOutput[]): void {
    if (response.id === null) {
      out.push({ type: "protocol_error", message: isErrorResponse(response) ? response.error.message : "result without id" });
      return;
    }
    const pending = this.#pending.get(response.id);
    if (!pending) return; // late (timed out) or unknown
    this.#pending.delete(response.id);
    if (!isErrorResponse(response)) {
      switch (pending.kind) {
        case "initialize": {
          const parsed = InitializeResultSchema.safeParse(response.result);
          if (parsed.success) this.#initialized = parsed.data;
          else out.push({ type: "protocol_error", message: `bad initialize result: ${parsed.error.message}` });
          break;
        }
        case "subscribe":
          this.#onSubscribed(pending.session, response.result, out);
          break;
        case "unsubscribe":
          this.#sessions.delete(pending.session);
          this.#setChannel(pending.session, undefined);
          break;
        case "attach": {
          const parsed = TerminalInfoSchema.safeParse(response.result);
          if (parsed.success) this.#setChannel(pending.session, parsed.data.channel);
          else out.push({ type: "protocol_error", message: `bad terminal info: ${parsed.error.message}` });
          break;
        }
        case "detach":
          this.#setChannel(pending.session, undefined);
          break;
        case "history":
        case "turn":
          this.#onPage(pending.kind, pending.session, response.result, out);
          break;
        case "list": {
          const parsed = SessionsListResultSchema.safeParse(response.result);
          if (parsed.success) {
            for (const summary of parsed.data.sessions) this.#list.summaries.set(summary.id, summary);
            this.#list.cursor ??= parsed.data.cursor;
            out.push({ type: "list_changed" });
          }
          break;
        }
        case "watch": {
          const result = response.result as { cursor?: Cursor; reset?: boolean } | null;
          if (result && typeof result === "object" && result.cursor) {
            this.#list.watching = true;
            this.#list.cursor = result.cursor;
            if (result.reset) out.push({ type: "list_reset" });
          }
          break;
        }
        default:
          break;
      }
    } else if (pending.kind === "subscribe") {
      const state = this.#sessions.get(pending.session);
      if (state) state.stale = true;
    }
    out.push({ type: "response", request: response.id, outcome: isErrorResponse(response) ? err(response.error) : ok(response.result) });
  }

  #onSubscribed(session: string, result: JsonValue, out: ClientOutput[]): void {
    const parsed = SubscribeResultSchema.safeParse(result);
    if (!parsed.success) {
      out.push({ type: "protocol_error", message: `bad subscribe result: ${parsed.error.message}` });
      return;
    }
    const value = parsed.data;
    if (value.mode === "replay") {
      const state = this.#sessions.get(session);
      if (!state) {
        out.push({ type: "protocol_error", message: "a replay for a session without a snapshot" });
        return;
      }
      state.stale = false;
      state.replaying = true;
      this.#setChannel(session, value.terminal?.channel);
      return;
    }
    const snapshot = value.snapshot;
    if (snapshot.session.id !== session) {
      out.push({ type: "protocol_error", message: "subscribe result is for another session" });
      return;
    }
    // The first snapshot after (re)connecting is taken as is.
    const state: SessionState = { draft: new SnapshotDraft(snapshot), replaying: false, stale: false, streams: new Map(), ...(snapshot.status ? { status: snapshot.status } : {}) };
    this.#sessions.set(session, state);
    this.#setChannel(session, value.terminal?.channel);
    out.push({ type: "session_changed", session });
  }

  /** The one writer of the terminal channel: the new one, or `undefined` to drop it. */
  #setChannel(session: string, channel: number | undefined): void {
    if (channel === undefined) this.#channels.delete(session);
    else this.#channels.set(session, channel);
  }

  #onPage(kind: "history" | "turn", session: string, result: JsonValue, out: ClientOutput[]): void {
    const state = this.#sessions.get(session);
    if (!state) return;
    if (kind === "history") {
      const parsed = HistoryResultSchema.safeParse(result);
      if (!parsed.success) return void out.push({ type: "protocol_error", message: `bad history page: ${parsed.error.message}` });
      state.draft = new SnapshotDraft(mergeHistory(state.draft.snapshot(), parsed.data));
    } else {
      const parsed = TurnResultSchema.safeParse(result);
      if (!parsed.success) return void out.push({ type: "protocol_error", message: `bad turn: ${parsed.error.message}` });
      state.draft = new SnapshotDraft(expandTurn(state.draft.snapshot(), parsed.data));
    }
    out.push({ type: "session_changed", session });
  }

  #onEvent(envelope: EventEnvelope, out: ClientOutput[]): void {
    const state = this.#sessions.get(envelope.session);
    if (!state || state.stale) return; // no snapshot, or waiting for a new one
    // The event as a known one, parsed once for the reducer and here.
    const e = knownEvent(envelope.event);
    const closed = e?.type === "input_updated" && e.input.state !== "delivered" && inputFinal(e.input.state, e.input.retryable) ? e.input : undefined;
    const pending = closed && state.draft.input(closed.id);
    const result = state.draft.apply(envelope, { known: e });
    switch (result.kind) {
      case "applied": {
        if (e && (e.type === "item_updated" || e.type === "item_added") && state.streams.delete(e.item.id)) out.push({ type: "stream", session: envelope.session, item: e.item.id });
        if (closed && pending && pending.rev < closed.rev) out.push({ type: "input_closed", session: envelope.session, input: closed });
        out.push({ type: "session_changed", session: envelope.session });
        return;
      }
      case "gap":
        state.stale = true;
        // During a replay there is no partial stitching: start over from a snapshot.
        out.push(state.replaying ? { type: "resync", session: envelope.session, reason: "gap" } : { type: "resync", session: envelope.session, reason: "gap", after: state.draft.cursor });
        return;
      case "epoch_changed":
        state.stale = true;
        out.push({ type: "resync", session: envelope.session, reason: "epoch_changed" });
        return;
      case "duplicate":
        return;
    }
  }
}
