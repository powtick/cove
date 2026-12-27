/**
 * The aggregator as a pure state machine: several upstream bridges shown to
 * clients as one bridge.
 *
 * - To clients it is a bridge: `initialize`, the merged session list and its
 *   pushes, `hosts/list` and `hosts/changed`, session methods.
 * - To each upstream it is a client. It keeps one connection of its own per
 *   upstream (the control link: it watches the upstream's list and holds the
 *   mirror's subscriptions), and opens, per client connection and as needed,
 *   one more (a leg) that carries that client's session methods,
 *   subscriptions and terminals. The upstream keeps doing everything that is
 *   per connection (filters, folding, replays, client capabilities, terminal
 *   channels); the aggregator forwards, renumbers terminal channels per
 *   client connection, and names connections the way the client knows them.
 * - It rewrites no session ids, cursors or events. It checks no permissions.
 *
 * Connecting to upstreams is the product's: the engine outputs `link_open`
 * and the product answers `link_opened` or `link_closed`. Time comes in as
 * `nowMs`; nothing here reads a clock.
 */
import {
  abpError,
  CatchUp,
  type CatchUpIo,
  ClientFront,
  compareSummaries,
  type FrontClient,
  filterEvent,
  fitPage,
  frontClient,
  headAfter,
  historyFromPage,
  invalidParams,
  itemField,
  itemFieldText,
  itemMeta,
  jsonBytes,
  pageToken,
  parsePageToken,
  RpcError,
  resetReasonFor,
  type SessionHead,
  ShippedRecordSchema,
  type ShippedWrite,
  StoreOpenParamsSchema,
  type StoreRead,
  type StoreReadResult,
  StoreReadResultSchema,
  StoreReadSchema,
  type SummaryPage,
  sliceItemContent,
  snapshotFromPage,
  Timeline,
  type TurnPage,
  turnFromPage,
} from "@agent-bridge/bridge";
import {
  AbpErrorCode,
  type Capabilities,
  type Command,
  type Cursor,
  canonicalJson,
  EVENT_METHOD,
  type EventEnvelope,
  type ExtPatch,
  type Host,
  type HostInfo,
  type Interaction,
  type Item,
  isExtensionMethod,
  isJsonObject,
  type JsonObject,
  type JsonValue,
  jsonEqual,
  type KnownEvent,
  type Limits,
  mergeStatus,
  PROTOCOL_VERSION,
  type RawRecord,
  type ResetReason,
  type Session,
  type SessionSnapshot,
  type SessionStatus,
  type SessionSummary,
  type SubscribeFilter,
  type Turn,
  timestampFromMillis,
  utf8Encode,
} from "@agent-bridge/protocol";
import {
  DEFAULT_MAX_PAYLOAD,
  type ErrorObject,
  encodeFrame,
  encodeRpc,
  FrameDecoder,
  FrameKind,
  failure,
  HEADER_LEN,
  isErrorResponse,
  type Message,
  notification,
  parsePacket,
  type RequestId,
  request as rpcRequest,
  success,
} from "@agent-bridge/wire";

import {
  applyPendingMetaToSession,
  applyPendingMetaToSummary,
  type HostedOp,
  HostedState,
  type MetaPatchParams,
  mergePendingMeta,
  PENDING_META_CURSOR,
  type PendingMeta,
  pendingMetaOf,
  pendingMetaParams,
  pendingMetaRevOf,
  shippedOf,
  writesToStore,
} from "./hosted.js";
import { after, inScope, listToken, parseListToken, unionCapabilities, unreachableState, unreachableSummary } from "./list.js";
import { baseEnvelope, MirrorSession, readBase, snapshotBase, timelineBase, timelineFromBase } from "./mirror.js";
import type { AggregatorInput, AggregatorNotice, AggregatorOptions, AggregatorOutput, MirrorScope, UpstreamConfig } from "./types.js";

type HostStatus = "connecting" | "connected" | "unreachable" | "incompatible";

/** A client connection. */
interface Down extends FrontClient {
  version: string;
  client: JsonValue;
  watching: boolean;
  /** Its legs, by upstream host id. */
  readonly legs: Map<string, Leg>;
  /** Its subscriptions, by session. */
  readonly subs: Map<string, DownSub>;
  /** Its terminal channels. */
  readonly channels: Map<number, Chan>;
  /** The channel of each session it is attached to. */
  readonly channelOf: Map<string, number>;
  nextChannel: number;
  /** Terminal bytes sent since it last drained. */
  inflight: number;
  /** Its terminal output is skipped until it drains. */
  behind: boolean;
}

/** A client's terminal channel and the upstream channel it maps to. */
interface Chan {
  readonly channel: number;
  readonly session: string;
  readonly host: string;
  /** The upstream channel on the leg; absent while there is none (the upstream is gone). */
  up: number | undefined;
  link: string | undefined;
  /** Input frames the client sent on it. */
  frames: number;
  /** Input frames sent before the current upstream channel began: the upstream numbers from 1 again. */
  upBase: number;
  /** Output was skipped: it gets a new picture once the client drained. */
  stale: boolean;
  /** Why input cannot reach the terminal now. */
  dead: string | undefined;
  /** The client controls the terminal (through its leg), at this size. */
  control: boolean;
  cols: number | undefined;
  rows: number | undefined;
  /** Output held until the client is told the channel (a hosted subscription's answer), and its size. */
  held?: Uint8Array[] | undefined;
  heldBytes?: number;
}

/** Request ids and liveness belong to each upstream connection separately. */
interface LinkState {
  nextId: number;
  lastRxMs: number;
  lastTxMs: number;
  pingId: number | undefined;
}

/** Consume the answer to our own ping before dispatching any other RPC. */
function linkMessage(link: LinkState, payload: Uint8Array): Message | undefined {
  const packet = parsePacket(payload);
  if (!packet.ok || packet.value.kind !== "single") return;
  const message = packet.value.message;
  if (message.kind === "response" && message.id === link.pingId) {
    link.pingId = undefined;
    return;
  }
  return message;
}

/** A connection to an upstream carrying one client's calls. */
interface Leg extends LinkState {
  readonly link: string;
  readonly host: string;
  readonly conn: string;
  state: "opening" | "initializing" | "ready";
  pingIntervalMs: number;
  readonly frames: FrameDecoder;
  /** The upstream's id of this connection, from its `initialize` result. */
  upConn: string | undefined;
  readonly queue: Uint8Array[];
  readonly pending: Map<number, LegPending>;
  /** Client channel by upstream channel. */
  readonly upChannels: Map<number, number>;
}

type LegPending =
  | { readonly kind: "initialize" }
  | { readonly kind: "forward"; readonly downId: RequestId; readonly method: string; readonly session?: string; readonly fanout?: FanOut }
  | { readonly kind: "repicture"; readonly session: string; readonly channel: number; readonly retake?: { readonly cols?: number; readonly rows?: number } }
  /** The terminal of a hosted session's subscription: attached first, then the subscription is answered from the store with its channel. */
  | { readonly kind: "hosted_attach"; readonly downId: RequestId; readonly session: string; readonly params: Record<string, unknown> }
  /** Nobody waits for the answer. */
  | { readonly kind: "quiet" };

/** One call sent to several upstreams (`sessions/import` without `host`). */
interface FanOut {
  readonly id: RequestId;
  left: number;
  imported: number;
  skipped: number;
  errors: ErrorObject[];
}

/** A client's subscription, as far as the aggregator follows it. */
interface DownSub {
  readonly session: string;
  readonly host: string;
  /** Through its leg (the upstream serves it), or held by the mirror. */
  via: "leg" | "mirror";
  /** The last event it got. */
  cursor: Cursor | undefined;
  /** Waiting for the answer to its `session/subscribe`. */
  pending: boolean;
  readonly filter: SubscribeFilter | undefined;
  /** Its snapshot came from the mirror while the upstream was unreachable. */
  overlaid: boolean;
  /** How a subscription the mirror holds catches up: while it waits for a mirror read, live events wait. */
  readonly catchUp: CatchUp<SnapshotRead>;
  /** The terminal attached for a hosted session's subscription, for its answer. */
  terminal?: JsonObject | undefined;
}

/** A mirror snapshot being read for a client. */
type SnapshotRead = Extract<Read, { kind: "snapshot" }>;

/** One upstream bridge. */
interface Up extends LinkState {
  host: Host;
  readonly id: string;
  readonly mirror: MirrorScope | undefined;
  status: HostStatus;
  link: string | undefined;
  frames: FrameDecoder;
  readonly pending: Map<number, CtlPending>;
  protocolVersion: string | undefined;
  capabilities: Capabilities | undefined;
  /** The limits it reported on the aggregator's own connection. */
  limits: Limits | undefined;
  /** The store link shares this interval because `store/open` carries no limits. */
  pingIntervalMs: number;
  lastSeenMs: number | undefined;
  retryAtMs: number | undefined;
  backoffMs: number;
  /** Every session summary of the upstream, as it last told. */
  readonly copy: Map<string, SessionSummary>;
  /** Its sessions were pushed as unreachable: the next full listing pushes them all again. */
  overlaid: boolean;
  /** When it went away (what unreachable summaries say). */
  lostAt: string;
  /** Where the upstream's own list stream stands. */
  listCursor: Cursor | undefined;
  /** A full listing under way. */
  resync: Resync | undefined;
  /** When to list again after a listing failed. */
  resyncAtMs: number | undefined;
  resyncs: number;
  /** Mirrored sessions. */
  readonly sessions: Map<string, MirrorSession>;
  /** Sessions to subscribe for the mirror, most recent first. */
  readonly queue: string[];
  /** Sessions whose older history is copied in the background. */
  readonly backfills: string[];
  subscribing: number;
  backfilling: number;
  removed: boolean;
  /** The aggregator keeps its store: it ships its writes over a store link, and its sessions are read here. */
  readonly hosted: boolean;
  /** The store link of a hosted upstream, while there is one. */
  store: StoreLink | undefined;
  storeRetryAtMs: number | undefined;
  storeBackoffMs: number;
  /** Numbers of what the hosted bridge asked, in order; ship ops not done yet (a summary read waits for those before it). */
  opSeq: number;
  readonly unfinished: Set<number>;
  /** Summary reads of the hosted bridge waiting for what it shipped before them. */
  readonly summaryReads: { readonly seq: number; readonly link: string; readonly id: RequestId; readonly read: StoreRead }[];
  /** Hosted sessions the upstream deleted: what it ships for them is acknowledged and dropped (until the aggregator restarts). */
  readonly forgotten: Set<string>;
}

/** The store link of a hosted upstream: its bridge's `ShippedStore` asks, the aggregator answers. */
interface StoreLink extends LinkState {
  readonly link: string;
  readonly frames: FrameDecoder;
  /** `store/open` was answered. */
  open: boolean;
}

interface Resync {
  readonly generation: number;
  readonly prev: Map<string, SessionSummary>;
  readonly next: Map<string, SessionSummary>;
  readonly touched: Set<string>;
}

type CtlPending =
  | { readonly kind: "initialize" }
  | { readonly kind: "watch" }
  | { readonly kind: "list"; readonly generation: number }
  | { readonly kind: "subscribe"; readonly session: string }
  | { readonly kind: "history"; readonly session: string; readonly epoch: number }
  /** A hosted session watched for what is not stored: its status and streamed text. */
  | { readonly kind: "watch_session"; readonly session: string }
  /** Offline metadata changes reconciled to a reconnected hosted bridge. */
  | { readonly kind: "set_meta"; readonly session: string; readonly rev: number }
  | { readonly kind: "quiet" };

/** A store read or an extension call waiting for its answer. */
type Read =
  | { readonly kind: "restore"; readonly host: string }
  | { readonly kind: "load"; readonly session: string; readonly epoch: number; readonly from: number }
  | {
      readonly kind: "snapshot";
      readonly conn: string;
      readonly id: RequestId;
      readonly session: string;
      readonly cursor: Cursor;
      readonly tail: number;
      readonly fold: boolean;
      readonly reset: ResetReason | undefined;
    }
  | { readonly kind: "replay"; readonly conn: string; readonly id: RequestId; readonly session: string; readonly after: number; readonly to: number }
  | { readonly kind: "history"; readonly conn: string; readonly id: RequestId; readonly session: string; readonly itemBefore?: number; readonly filter?: SubscribeFilter; readonly fold: boolean }
  | { readonly kind: "turn"; readonly conn: string; readonly id: RequestId; readonly session: string; readonly turn: string }
  | {
      readonly kind: "content_item";
      readonly conn: string;
      readonly id: RequestId;
      readonly session: string;
      readonly item: string;
      readonly field: string;
      readonly offset: number;
      readonly length: number;
      readonly raw: JsonObject;
    }
  | {
      readonly kind: "content_raw";
      readonly conn: string;
      readonly id: RequestId;
      readonly session: string;
      readonly item: Item;
      readonly field: string;
      readonly offset: number;
      readonly length: number;
    }
  | { readonly kind: "probe"; readonly session: string; readonly epoch: number; readonly lo: number; readonly hi: number; readonly at: number; readonly best: number }
  /** A hosted session's head. */
  | { readonly kind: "hosted_head"; readonly session: string }
  /** A hosted session's events read back into its timeline, `from` to `to` of `last`. */
  | { readonly kind: "hosted_load"; readonly session: string; readonly epoch: number; readonly from: number; readonly to: number; readonly last: number }
  /** A read the hosted bridge asked for on its store link. */
  | { readonly kind: "node"; readonly host: string; readonly link: string; readonly id: RequestId; readonly session?: string };

const unreachable = (host: string): RpcError => abpError("host_unreachable", `host ${host} cannot be reached`, { retryable: true });

/** Waits before a mirror starts over after a store failure: doubling from the first to the longest. */
const MIRROR_RETRY_MIN_MS = 1_000;
const MIRROR_RETRY_MAX_MS = 60_000;
/** Store failures of a mirrored session this long ago no longer count. */
const MIRROR_FAILURES_FORGOTTEN_MS = 10 * 60_000;

/** Methods that only read: answered from a hosted store, or from a mirror while the upstream is away. */
const MIRROR_READS = new Set(["session/subscribe", "session/history", "session/turn", "item/content"]);
/** Methods whose answer names a session the upstream holds from now on. */
const NAMES_SESSION = new Set(["session/create", "session/fork", "session/resume", "session/adopt"]);

/**
 * The aggregator engine. `handle` takes one input and returns the outputs
 * the product carries out, in order; bad input becomes an `error` notice or
 * a JSON-RPC error, never an exception.
 */
export class AggregatorEngine {
  readonly #options: AggregatorOptions;
  readonly #versions: readonly string[];
  readonly #maxPayload: number;
  readonly #pingIntervalMs: number;
  readonly #pingTimeoutMs: number;
  readonly #extensions: ReadonlySet<string>;
  readonly #ups = new Map<string, Up>();
  readonly #downs = new Map<string, Down>();
  /** Which link is what. */
  readonly #links = new Map<string, { readonly kind: "ctl"; readonly up: Up } | { readonly kind: "leg"; readonly leg: Leg } | { readonly kind: "store"; readonly up: Up }>();
  /** The upstream of each session. */
  readonly #sessionHost = new Map<string, string>();
  /** Mirrored sessions, by id. */
  readonly #mirrors = new Map<string, MirrorSession>();
  /** Client connection by the upstream's id of its leg: `<host>\0<upstream conn>`. */
  readonly #legConns = new Map<string, string>();
  readonly #reads = new Map<string, Read>();
  /** Hosted sessions by the request of their op under way (found also once the session is forgotten). */
  readonly #hostedBusy = new Map<string, MirrorSession>();
  readonly #extCalls = new Map<string, { readonly conn: string; readonly id: RequestId }>();
  #caps: Capabilities | undefined;
  #nextLink = 1;
  #nextRequest = 1;
  #nowMs = 0;
  #listEpoch = 0;
  #listSeq = 0;
  #out: AggregatorOutput[] = [];
  readonly #front: ClientFront<Down>;
  /** Terminal input a client's bytes could not pass on, sent back as `terminal/input_dropped` once all their frames are handled. */
  readonly #dropped: { channel: number; from: number; to: number; reason: string }[] = [];

  constructor(options: AggregatorOptions) {
    this.#options = options;
    this.#versions = options.protocolVersions ?? [PROTOCOL_VERSION];
    this.#maxPayload = options.maxFramePayload ?? DEFAULT_MAX_PAYLOAD;
    this.#pingIntervalMs = options.pingIntervalMs ?? 25_000;
    this.#pingTimeoutMs = options.pingTimeoutMs ?? 60_000;
    this.#extensions = new Set(options.extensions ?? []);
    this.#front = new ClientFront<Down>(
      {
        send: (d, message) => this.#send(d, message),
        close: (d, reason) => this.#closeClient(d, reason),
        request: (d, id, command, params) => this.#answering(d, id, () => this.#clientRequest(d, id, command, params)),
        extension: (d, id, method, params) => this.#answering(d, id, () => this.#extension(d, id, method, params)),
        terminalInput: (d, channel, payload) => this.#terminalInput(d, channel, payload),
        received: (d) => {
          for (const range of this.#dropped.splice(0)) this.#send(d, notification("terminal/input_dropped", range));
        },
        initialized: (d, version, p) => {
          d.version = version;
          d.client = p.client as unknown as JsonValue;
          return {
            server: this.#options.server,
            ...(this.#options.host ? { host: this.#options.host } : {}),
            capabilities: this.#capabilities(),
            limits: this.#limits(),
          };
        },
      },
      { versions: this.#versions, pingIntervalMs: this.#pingIntervalMs, pingTimeoutMs: this.#pingTimeoutMs },
    );
  }

  // ------------------------------------------------------------------ queries

  /** The upstreams, as `hosts/list` reports them. */
  hosts(): HostInfo[] {
    return [...this.#ups.values()].map((up) => this.#hostInfo(up));
  }

  /** The upstream host id of a session, if the aggregator knows the session. */
  hostOf(session: string): string | undefined {
    return this.#sessionHost.get(session);
  }

  /** The link carrying a client's calls to an upstream, if it has one. */
  legLink(conn: string, host: string): string | undefined {
    return this.#downs.get(conn)?.legs.get(host)?.link;
  }

  /** The aggregator's own link to an upstream, while it has one. */
  controlLink(host: string): string | undefined {
    return this.#ups.get(host)?.link;
  }

  /** Where a mirrored session stands in the mirror, if it is mirrored and has a timeline. */
  mirrorCursor(session: string): Cursor | undefined {
    return this.#mirrors.get(session)?.tl?.cursor;
  }

  /** A fresh id for a store read. */
  #nextRead(): string {
    return `r${this.#nextRequest++}`;
  }

  // ------------------------------------------------------------------ inputs

  handle(input: AggregatorInput): AggregatorOutput[] {
    this.#out = [];
    if ("nowMs" in input) {
      this.#nowMs = Math.max(this.#nowMs, input.nowMs);
      if (this.#listEpoch === 0) this.#listEpoch = Math.max(1, Math.floor(input.nowMs));
    }
    this.#dispatch(input);
    const out = this.#out;
    this.#out = [];
    return out;
  }

  #dispatch(input: AggregatorInput): void {
    switch (input.type) {
      case "add_upstream":
        return this.#addUpstream(input.upstream);
      case "remove_upstream":
        return this.#removeUpstream(input.host);
      case "link_opened":
        return this.#linkOpened(input.link);
      case "link_bytes":
        return this.#linkBytes(input.link, input.bytes);
      case "link_closed":
        return this.#linkClosed(input.link, input.reason ?? "closed");
      case "client_connected":
        return this.#clientConnected(input.conn);
      case "client_bytes":
        return this.#clientBytes(input.conn, input.bytes);
      case "client_closed":
        return this.#clientClosed(input.conn);
      case "client_drained":
        return this.#clientDrained(input.conn);
      case "summaries_listed":
        return this.#summariesListed(input.request, input.page);
      case "session_loaded":
        return this.#sessionLoaded(input.session, input.head);
      case "events_read":
        return this.#eventsRead(input.request, input.events);
      case "turns_read":
        return this.#turnsRead(input.request, input.page);
      case "raw_read":
        return this.#rawRead(input.request, input.records);
      case "read_failed":
        return this.#readFailed(input.request, input.reason);
      case "store_failed":
        return this.#storeFailed(input.session, input.output, input.reason);
      case "extension_result":
        return this.#extensionResult(input.request, input.result, input.error);
      case "hosted_head_read":
        return this.#hostedHeadRead(input.request, input.head);
      case "hosted_written":
        return this.#hostedWritten(input.session, input.request);
      case "hosted_write_failed":
        return this.#hostedWriteFailed(input.session, input.request, input.reason);
      case "hosted_read_done":
        return this.#nodeReadDone(input.request, input.result);
      case "retry_upstream":
        return this.#retryUpstream(input.host);
      case "tick":
        return this.#tick();
    }
  }

  // ------------------------------------------------------------------ upstreams

  #linkState(): LinkState {
    return { nextId: 1, lastRxMs: this.#nowMs, lastTxMs: this.#nowMs, pingId: undefined };
  }

  #upstreamInterval(limits: JsonValue | undefined): number {
    const interval = isJsonObject(limits) ? limits.ping_interval_ms : undefined;
    return typeof interval === "number" && interval > 0 ? Math.min(this.#pingIntervalMs, interval) : this.#pingIntervalMs;
  }

  #addUpstream(config: UpstreamConfig): void {
    const id = config.host.id;
    if (this.#ups.has(id)) return this.#error("invalid_input", `upstream ${id} is already added`);
    const hosted = config.hosted === true;
    // A hosted upstream's sessions are in the aggregator's store already: no mirror besides.
    const mirror = hosted || config.mirror === false || config.mirror === undefined ? undefined : config.mirror === true ? {} : config.mirror;
    const up: Up = {
      ...this.#linkState(),
      host: config.host,
      id,
      mirror,
      status: "connecting",
      link: undefined,
      frames: new FrameDecoder(this.#maxPayload),
      pending: new Map(),
      protocolVersion: undefined,
      capabilities: undefined,
      limits: undefined,
      pingIntervalMs: this.#pingIntervalMs,
      lastSeenMs: undefined,
      retryAtMs: undefined,
      backoffMs: this.#options.reconnectMinMs ?? 1_000,
      copy: new Map(),
      overlaid: false,
      lostAt: timestampFromMillis(this.#nowMs),
      listCursor: undefined,
      resync: undefined,
      resyncAtMs: undefined,
      resyncs: 0,
      sessions: new Map(),
      queue: [],
      backfills: [],
      subscribing: 0,
      backfilling: 0,
      removed: false,
      hosted,
      store: undefined,
      storeRetryAtMs: undefined,
      storeBackoffMs: this.#options.reconnectMinMs ?? 1_000,
      opSeq: 0,
      unfinished: new Set(),
      summaryReads: [],
      forgotten: new Set(),
    };
    this.#ups.set(id, up);
    this.#caps = undefined;
    this.#hostChanged(up);
    // A mirror's or a hosted upstream's sessions are listed from the store until the upstream answers.
    if (mirror || hosted) this.#restore(up, undefined);
    else this.#connect(up);
  }

  #removeUpstream(id: string): void {
    const up = this.#ups.get(id);
    if (!up) return this.#error("invalid_input", `no upstream ${id}`);
    up.removed = true;
    if (up.link) this.#closeCtl(up, "upstream removed");
    if (up.store) this.#storeLost(up, "upstream removed", false);
    for (const d of this.#downs.values()) {
      const leg = d.legs.get(id);
      if (leg) this.#legLost(d, leg, "upstream removed", false);
      for (const sub of [...d.subs.values()]) if (sub.host === id) this.#resetSub(d, sub, "gap");
    }
    const removed = [...up.copy.keys()];
    for (const session of removed) {
      this.#sessionHost.delete(session);
      this.#mirrors.delete(session);
    }
    for (const session of up.sessions.keys()) if (this.#mirrors.get(session)?.host === id) this.#mirrors.delete(session);
    this.#ups.delete(id);
    this.#caps = undefined;
    if (removed.length > 0) this.#listChanged({ remove: removed });
  }

  #connect(up: Up): void {
    const link = `L${this.#nextLink++}`;
    up.link = link;
    up.frames = new FrameDecoder(this.#maxPayload);
    up.pending.clear();
    up.lastRxMs = this.#nowMs;
    up.lastTxMs = this.#nowMs;
    up.pingId = undefined;
    up.retryAtMs = undefined;
    this.#links.set(link, { kind: "ctl", up });
    this.#out.push({ type: "link_open", link, host: up.host });
    if (up.hosted && !up.store) this.#connectStore(up);
  }

  #closeCtl(up: Up, reason: string): void {
    if (!up.link) return;
    this.#links.delete(up.link);
    this.#out.push({ type: "link_close", link: up.link, reason });
    up.link = undefined;
  }

  #linkSend(target: Up | Leg | StoreLink, data: Message | Uint8Array): void {
    if (!target.link) return;
    target.lastTxMs = this.#nowMs;
    this.#out.push({ type: "link_send", link: target.link, bytes: data instanceof Uint8Array ? data : encodeRpc(data) });
  }

  #ctlRequest(up: Up, pending: CtlPending, method: string, params: JsonObject): void {
    const id = up.nextId++;
    up.pending.set(id, pending);
    this.#linkSend(up, rpcRequest(id, method, params));
  }

  #linkOpened(link: string): void {
    const entry = this.#links.get(link);
    if (!entry) return;
    if (entry.kind === "store") {
      // The bridge's side opens it with `store/open`.
      if (entry.up.store) entry.up.store.lastRxMs = this.#nowMs;
      return;
    }
    if (entry.kind === "ctl") {
      const up = entry.up;
      up.lastRxMs = this.#nowMs;
      this.#ctlRequest(up, { kind: "initialize" }, "initialize", {
        protocol_versions: [...this.#versions],
        client: { name: this.#options.server.name, ...(this.#options.server.version === undefined ? {} : { version: this.#options.server.version }) },
        capabilities: { "session.status@1": {}, "stream.delta@1": {} },
      });
      return;
    }
    const leg = entry.leg;
    const d = this.#downs.get(leg.conn);
    if (!d) return;
    leg.state = "initializing";
    leg.lastRxMs = this.#nowMs;
    const id = leg.nextId++;
    leg.pending.set(id, { kind: "initialize" });
    this.#linkSend(leg, rpcRequest(id, "initialize", { protocol_versions: [d.version], client: d.client, ...(Object.keys(d.caps).length > 0 ? { capabilities: d.caps as JsonObject } : {}) }));
  }

  /** The product says a link closed. */
  #linkClosed(link: string, reason: string): void {
    const entry = this.#links.get(link);
    if (!entry) return;
    if (entry.kind === "store") return this.#storeLost(entry.up, reason, true);
    if (entry.kind === "ctl") return this.#upstreamLost(entry.up, reason, true);
    const leg = entry.leg;
    const d = this.#downs.get(leg.conn);
    if (d) this.#legLost(d, leg, reason, true);
    else this.#links.delete(link);
  }

  #linkBytes(link: string, bytes: Uint8Array): void {
    const entry = this.#links.get(link);
    if (!entry) return;
    if (entry.kind === "store") return this.#storeBytes(entry.up, bytes);
    if (entry.kind === "ctl") return this.#ctlBytes(entry.up, bytes);
    return this.#legBytes(entry.leg, bytes);
  }

  #ctlBytes(up: Up, bytes: Uint8Array): void {
    up.lastRxMs = this.#nowMs;
    up.lastSeenMs = this.#nowMs;
    const { frames, error } = up.frames.push(bytes);
    for (const frame of frames) {
      if (frame.kind !== FrameKind.Rpc) continue;
      const message = linkMessage(up, frame.payload);
      if (!message) continue;
      if (message.kind === "request") {
        this.#linkSend(
          up,
          message.method === "ping"
            ? success(message.id, {})
            : failure(message.id, { code: AbpErrorCode.MethodNotFound, message: `${message.method} is not a client method`, data: { name: "method_not_found" } }),
        );
        continue;
      }
      if (message.kind === "response") this.#ctlResponse(up, message);
      else this.#ctlNotification(up, message.method, message.params as JsonValue | undefined);
      if (!up.link) return; // the link was closed meanwhile
    }
    if (error) this.#upstreamLost(up, `broken stream: ${error.kind}`, false);
  }

  #ctlResponse(up: Up, message: Extract<Message, { kind: "response" }>): void {
    if (typeof message.id !== "number") return;
    const pending = up.pending.get(message.id);
    if (!pending) return;
    up.pending.delete(message.id);
    const result = isErrorResponse(message) ? undefined : message.result;
    const error = isErrorResponse(message) ? message.error : undefined;
    switch (pending.kind) {
      case "initialize":
        return this.#ctlInitialized(up, result, error);
      case "watch":
        if (isJsonObject(result) && isCursor(result.cursor)) up.listCursor = result.cursor;
        return;
      case "list":
        return this.#ctlListed(up, pending.generation, result, error);
      case "subscribe":
        return this.#mirrorSubscribed(up, pending.session, result, error);
      case "history":
        return this.#mirrorHistoryCopied(up, pending.session, pending.epoch, result, error);
      case "watch_session":
        return this.#hostedWatched(up, pending.session, result);
      case "set_meta":
        return this.#hostedMetaSynced(up, pending.session, pending.rev, error);
      case "quiet":
        return;
    }
  }

  #ctlInitialized(up: Up, result: JsonValue | undefined, error: ErrorObject | undefined): void {
    if (error || !isJsonObject(result)) {
      const name = isJsonObject(error?.data) ? error.data.name : undefined;
      if (name === "unsupported_version") return this.#incompatible(up, "no common protocol version");
      return this.#upstreamLost(up, error?.message ?? "bad initialize result", false);
    }
    const host = isJsonObject(result.host) && typeof result.host.id === "string" ? (result.host as unknown as Host) : undefined;
    if (host && host.id !== up.id) return this.#incompatible(up, `the bridge is host ${host.id}, not ${up.id}`);
    up.protocolVersion = typeof result.protocol_version === "string" ? result.protocol_version : undefined;
    up.capabilities = isJsonObject(result.capabilities) ? (result.capabilities as Capabilities) : {};
    up.limits = isJsonObject(result.limits) ? (result.limits as unknown as Limits) : undefined;
    up.pingIntervalMs = this.#upstreamInterval(result.limits);
    if (host) up.host = host;
    up.status = "connected";
    up.backoffMs = this.#options.reconnectMinMs ?? 1_000;
    this.#caps = undefined;
    this.#hostChanged(up);
    this.#ctlRequest(up, { kind: "watch" }, "sessions/watch", { watch: true });
    if (up.hosted) this.#hostedConnected(up);
    else this.#startResync(up);
    // Clients that kept their terminal through the mirror get a new picture.
    for (const d of this.#downs.values()) {
      for (const chan of d.channels.values()) {
        const sub = d.subs.get(chan.session);
        if (chan.host === up.id && chan.up === undefined && sub?.via === "mirror") this.#repicture(d, chan);
      }
    }
  }

  #incompatible(up: Up, why: string): void {
    this.#closeCtl(up, why);
    up.status = "incompatible";
    up.retryAtMs = this.#nowMs + (this.#options.reconnectMaxMs ?? 30_000);
    this.#error("incompatible_host", `${up.id}: ${why}`);
    this.#hostChanged(up);
  }

  /** The control link is gone: the upstream is unreachable until it connects again. */
  #upstreamLost(up: Up, reason: string, closed: boolean): void {
    if (up.link) {
      this.#links.delete(up.link);
      if (!closed) this.#out.push({ type: "link_close", link: up.link, reason });
    }
    up.link = undefined;
    up.pending.clear();
    up.resync = undefined;
    up.resyncAtMs = undefined;
    up.listCursor = undefined;
    const wasConnected = up.status === "connected";
    if (up.status !== "incompatible") up.status = "unreachable";
    if (wasConnected) {
      up.lostAt = timestampFromMillis(this.#nowMs);
      up.overlaid = true;
      const upsert = [...up.copy.values()].map((s) => this.#shown(up, s));
      if (upsert.length > 0) this.#listChanged({ upsert });
    }
    for (const d of this.#downs.values()) {
      const leg = d.legs.get(up.id);
      if (leg) this.#legLost(d, leg, "host_unreachable", false, true);
    }
    for (const m of up.sessions.values()) {
      if (m.hosted) {
        // Its timeline is the store's; only what was watched or in flight on the link is gone.
        m.hosted.watched = false;
        m.hosted.metaInFlight = undefined;
        m.hosted.metaDeferred = false;
        m.hosted.metaRetryAtMs = undefined;
        m.hosted.metaFailures = 0;
        this.#wakeMetaWaiters(m.hosted);
        continue;
      }
      if (m.phase === "subscribing" || m.phase === "replaying" || m.phase === "live") m.phase = "idle";
      m.backfilling = false;
    }
    up.queue.length = 0;
    up.backfills.length = 0;
    up.subscribing = 0;
    up.backfilling = 0;
    if (!up.removed) {
      up.retryAtMs = this.#nowMs + up.backoffMs;
      up.backoffMs = Math.min(up.backoffMs * 2, this.#options.reconnectMaxMs ?? 30_000);
    }
    this.#hostChanged(up);
  }

  #hostInfo(up: Up): HostInfo {
    return {
      host: up.host,
      status: up.status,
      ...(up.lastSeenMs === undefined ? {} : { last_seen_at: timestampFromMillis(up.lastSeenMs) }),
      ...(up.protocolVersion === undefined ? {} : { protocol_version: up.protocolVersion }),
      ...(up.capabilities === undefined ? {} : { capabilities: up.capabilities }),
      mirror: up.mirror !== undefined,
      ...(up.hosted ? { hosted: true } : {}),
    };
  }

  #hostChanged(up: Up): void {
    const info = this.#hostInfo(up);
    this.#notify({ kind: "host_changed", host: info });
    let bytes: Uint8Array | undefined;
    for (const d of this.#downs.values()) {
      if (!d.initialized) continue;
      bytes ??= encodeRpc(notification("hosts/changed", { host: info as unknown as JsonObject }));
      this.#sendBytes(d, bytes);
    }
  }

  // ------------------------------------------------------------------ the list

  /** A summary as clients see it: unreachable upstreams' sessions say nothing can be told. */
  #shown(up: Up, summary: SessionSummary): SessionSummary {
    return up.status === "connected" ? summary : unreachableSummary(summary, up.lostAt);
  }

  #listCursor(): Cursor {
    return { epoch: this.#listEpoch || 1, seq: this.#listSeq };
  }

  #listChanged(change: { upsert?: SessionSummary[]; remove?: string[] }): void {
    if ((change.upsert?.length ?? 0) === 0 && (change.remove?.length ?? 0) === 0) return;
    this.#listSeq++;
    const params = {
      cursor: this.#listCursor(),
      ...(change.upsert && change.upsert.length > 0 ? { upsert: change.upsert } : {}),
      ...(change.remove && change.remove.length > 0 ? { remove: change.remove } : {}),
    };
    let bytes: Uint8Array | undefined;
    for (const d of this.#downs.values()) {
      if (!d.watching) continue;
      bytes ??= encodeRpc(notification("sessions/changed", params as unknown as JsonObject));
      this.#sendBytes(d, bytes);
    }
  }

  /** Lists the whole upstream again; the differences go out when it is done. */
  #startResync(up: Up): void {
    up.resyncAtMs = undefined;
    const generation = ++up.resyncs;
    up.resync = { generation, prev: new Map(up.copy), next: new Map(), touched: new Set() };
    this.#ctlRequest(up, { kind: "list", generation }, "sessions/list", { archived: "all", limit: 500 });
  }

  #ctlListed(up: Up, generation: number, result: JsonValue | undefined, error: ErrorObject | undefined): void {
    const resync = up.resync;
    if (!resync || resync.generation !== generation) return;
    if (error || !isJsonObject(result) || !Array.isArray(result.sessions)) {
      // The upstream could not list (its store failed): try again from the start, a little later.
      up.resync = undefined;
      up.resyncAtMs = this.#nowMs + (this.#options.reconnectMinMs ?? 1_000);
      return;
    }
    for (const row of result.sessions as unknown as SessionSummary[]) {
      if (resync.touched.has(row.id)) continue;
      resync.next.set(row.id, row);
      this.#sessionHost.set(row.id, up.id);
    }
    if (typeof result.next === "string") {
      this.#ctlRequest(up, { kind: "list", generation }, "sessions/list", { archived: "all", limit: 500, before: result.next });
      return;
    }
    this.#finishResync(up, resync);
  }

  #finishResync(up: Up, resync: Resync): void {
    up.resync = undefined;
    const final = new Map(resync.next);
    for (const id of resync.touched) {
      const row = up.copy.get(id);
      if (row) final.set(id, row);
      else final.delete(id);
    }
    const upsert: SessionSummary[] = [];
    const remove: string[] = [];
    for (const [id, row] of final) {
      if (resync.touched.has(id)) continue;
      const prev = resync.prev.get(id);
      if (up.overlaid || prev === undefined || !jsonEqual(prev, row)) upsert.push(row);
    }
    for (const id of resync.prev.keys()) if (!final.has(id) && !resync.touched.has(id)) remove.push(id);
    up.copy.clear();
    for (const [id, row] of final) {
      up.copy.set(id, row);
      this.#sessionHost.set(id, up.id);
    }
    for (const id of remove) this.#forgetSession(up, id);
    up.overlaid = false;
    if (upsert.length > 0 || remove.length > 0) this.#listChanged({ upsert, remove });
    if (up.mirror) {
      for (const row of upsert) this.#out.push({ type: "put_summary", summary: row });
      this.#mirrorAll(up);
    }
  }

  /** A session the upstream deleted (or that is gone after a full listing). */
  #forgetSession(up: Up, session: string): void {
    if (this.#sessionHost.get(session) === up.id) this.#sessionHost.delete(session);
    if (!up.mirror && !up.hosted) return;
    if (up.hosted) up.forgotten.add(session);
    const m = up.sessions.get(session);
    if (m?.hosted) this.#hostedForget(up, m);
    up.sessions.delete(session);
    this.#mirrors.delete(session);
    this.#out.push({ type: "mirror_forget", session });
    for (const d of this.#downs.values()) {
      const sub = d.subs.get(session);
      if (sub?.via === "mirror") d.subs.delete(session);
    }
  }

  #ctlNotification(up: Up, method: string, params: JsonValue | undefined): void {
    const p = isJsonObject(params) ? params : {};
    switch (method) {
      case "sessions/changed":
        return this.#upstreamChanged(up, p);
      case "hosts/changed":
        return this.#upstreamHostChanged(up, p);
      case EVENT_METHOD:
        return this.#mirrorEvent(up, p as unknown as EventEnvelope);
      case "session/reset":
        return this.#mirrorReset(up, String(p.session));
      case "session/synced":
        return this.#mirrorSynced(up, String(p.session));
      case "session/status": {
        const m = this.#mirrors.get(String(p.session));
        if (!m || m.host !== up.id) return;
        m.status = mergeStatus(m.status, p as unknown as SessionStatus);
        return this.#mirrorTransient(m, "session/status", "session.status@1", p);
      }
      case "session/item_stream": {
        const m = this.#mirrors.get(String(p.session));
        if (m && m.host === up.id) this.#mirrorTransient(m, "session/item_stream", "stream.delta@1", p);
        return;
      }
      default:
        if (isExtensionMethod(method)) return this.#extensionNotification(up, method, params);
        return;
    }
  }

  #upstreamHostChanged(up: Up, params: JsonObject): void {
    if (up.status !== "connected") return;
    const hostInfo = isJsonObject(params.host) ? params.host : undefined;
    if (!hostInfo) return;
    const caps = isJsonObject(hostInfo.capabilities) ? (hostInfo.capabilities as Capabilities) : undefined;
    if (!caps) return;
    const host = isJsonObject(hostInfo.host) && typeof hostInfo.host.id === "string" && hostInfo.host.id === up.id ? (hostInfo.host as unknown as Host) : undefined;
    if (jsonEqual(up.capabilities, caps) && (!host || jsonEqual(up.host, host))) return;
    up.capabilities = caps;
    if (host) up.host = host;
    this.#caps = undefined;
    this.#hostChanged(up);
  }

  #upstreamChanged(up: Up, params: JsonObject): void {
    const cursor = isCursor(params.cursor) ? params.cursor : undefined;
    if (!cursor) return;
    if (up.hosted) {
      // Its list is the store's, kept by the summaries it ships; only a session it deleted comes from here.
      const remove = Array.isArray(params.remove) ? params.remove.filter((r): r is string => typeof r === "string" && this.#sessionHost.get(r) === up.id) : [];
      for (const id of remove) {
        up.copy.delete(id);
        this.#forgetSession(up, id);
      }
      if (remove.length > 0) this.#listChanged({ remove });
      return;
    }
    const known = up.listCursor;
    let gap = false;
    if (known && (cursor.epoch !== known.epoch || cursor.seq !== known.seq + 1)) {
      if (cursor.epoch === known.epoch && cursor.seq <= known.seq) return; // seen
      gap = true;
    }
    up.listCursor = cursor;
    const upsert = Array.isArray(params.upsert) ? (params.upsert as unknown as SessionSummary[]) : [];
    const remove = Array.isArray(params.remove) ? params.remove.filter((r): r is string => typeof r === "string") : [];
    for (const row of upsert) {
      up.copy.set(row.id, row);
      up.resync?.touched.add(row.id);
      this.#sessionHost.set(row.id, up.id);
    }
    for (const id of remove) {
      up.copy.delete(id);
      up.resync?.touched.add(id);
      this.#forgetSession(up, id);
    }
    this.#listChanged({ upsert: upsert.map((s) => this.#shown(up, s)), remove });
    if (up.mirror) {
      for (const row of upsert) {
        this.#out.push({ type: "put_summary", summary: row });
        if (!up.resync) this.#mirrorNew(up, row);
      }
      this.#pumpMirror(up);
    }
    // Changes were missed: list the upstream again.
    if (gap) this.#startResync(up);
  }

  // ------------------------------------------------------------------ clients

  #clientConnected(conn: string): void {
    if (this.#downs.has(conn)) return this.#error("invalid_input", `client ${conn} is already connected`, { conn });
    this.#downs.set(conn, {
      ...frontClient(conn, this.#nowMs, this.#maxPayload),
      version: PROTOCOL_VERSION,
      client: {},
      watching: false,
      legs: new Map(),
      subs: new Map(),
      channels: new Map(),
      channelOf: new Map(),
      nextChannel: 1,
      inflight: 0,
      behind: false,
    });
  }

  #clientClosed(conn: string): void {
    const d = this.#downs.get(conn);
    if (!d) return;
    this.#dropClient(d);
  }

  #dropClient(d: Down): void {
    this.#downs.delete(d.conn);
    // Hosted sessions nobody watches any more need nothing from the link.
    for (const sub of d.subs.values()) {
      const m = this.#mirrors.get(sub.session);
      const up = m?.hosted ? this.#ups.get(m.host) : undefined;
      if (up && m) this.#hostedWatch(up, m);
    }
    for (const leg of d.legs.values()) {
      this.#links.delete(leg.link);
      if (leg.upConn !== undefined) this.#legConns.delete(`${leg.host}\0${leg.upConn}`);
      this.#out.push({ type: "link_close", link: leg.link, reason: "client closed" });
    }
    d.legs.clear();
  }

  #closeClient(d: Down, reason: string): void {
    this.#dropClient(d);
    this.#out.push({ type: "client_close", conn: d.conn, reason });
  }

  #clientDrained(conn: string): void {
    const d = this.#downs.get(conn);
    if (!d) return;
    d.inflight = 0;
    if (!d.behind) return;
    d.behind = false;
    for (const chan of d.channels.values()) if (chan.stale && chan.up !== undefined) this.#repicture(d, chan);
  }

  #clientBytes(conn: string, bytes: Uint8Array): void {
    const d = this.#downs.get(conn);
    if (!d) return this.#error("unknown_conn", `no client ${conn}`, { conn });
    this.#dropped.length = 0;
    this.#front.received(d, bytes, this.#nowMs);
  }

  #terminalInput(d: Down, channel: number, payload: Uint8Array): void {
    const dropped = this.#dropped;
    const chan = d.channels.get(channel);
    if (!chan) return;
    const frame = ++chan.frames;
    const leg = chan.link === undefined ? undefined : d.legs.get(chan.host);
    if (chan.up === undefined || !leg || leg.link !== chan.link) {
      const reason = chan.dead ?? "host_unreachable";
      const last = dropped.at(-1);
      if (last && last.channel === channel && last.reason === reason && last.to + 1 === frame) last.to = frame;
      else dropped.push({ channel, from: frame, to: frame, reason });
      return;
    }
    this.#legSendBytes(leg, encodeFrame(FrameKind.TerminalInput, chan.up, payload));
  }

  /** Runs a request's handler; an error it throws is the answer. */
  #answering(d: Down, id: RequestId, handle: () => void): void {
    try {
      handle();
    } catch (error) {
      if (error instanceof RpcError) return this.#front.fail(d, id, error);
      throw error;
    }
  }

  /** A request past the client front. */
  #clientRequest(d: Down, id: RequestId, command: Command, params: JsonValue | undefined): void {
    const { method } = command;
    const p = command.params as Record<string, unknown>;
    const raw = (isJsonObject(params) ? params : {}) as JsonObject;
    switch (method) {
      case "sessions/list":
        return this.#list(d, id, p);
      case "sessions/watch": {
        d.watching = p.watch === true;
        const cursor = this.#listCursor();
        const asked = p.after as Cursor | undefined;
        return this.#reply(d, id, { cursor, reset: asked !== undefined && (asked.epoch !== cursor.epoch || asked.seq !== cursor.seq) });
      }
      case "hosts/list":
        return this.#reply(d, id, { hosts: this.hosts() as unknown as JsonValue[] });
      case "session/create":
        return this.#byHost(d, id, method, p.host as string | undefined, raw, "bridge.lifecycle@1");
      case "sessions/import":
        return this.#import(d, id, p.host as string | undefined, raw);
      default:
        return this.#sessionMethod(d, id, method, p, raw);
    }
  }

  /**
   * The limits a client gets: what the upstreams enforce is the smallest of
   * the reachable ones' (the aggregator's own settings when none is
   * reachable); a frame is also no larger than the aggregator takes; the
   * pings are the aggregator's own, on this connection.
   */
  #limits(): Limits {
    const reachable = [...this.#ups.values()].flatMap((up) => (up.status === "connected" && up.limits ? [up.limits] : []));
    const least = (key: "max_frame_payload" | "max_input_bytes" | "max_ext_bytes", own: number) =>
      reachable.length === 0 ? own : Math.min(...reachable.map((l) => (typeof l[key] === "number" ? l[key] : Number.POSITIVE_INFINITY)));
    return {
      max_frame_payload: Math.min(this.#maxPayload, least("max_frame_payload", this.#maxPayload)),
      max_input_bytes: least("max_input_bytes", this.#options.maxInputBytes ?? 256 * 1024),
      ping_interval_ms: this.#pingIntervalMs,
      ping_timeout_ms: this.#pingTimeoutMs,
      max_ext_bytes: least("max_ext_bytes", this.#options.maxExtBytes ?? 16 * 1024),
    };
  }

  #capabilities(): Capabilities {
    if (this.#caps) return this.#caps;
    const caps = unionCapabilities([...this.#ups.values()].flatMap((up) => (up.capabilities ? [up.capabilities] : [])));
    // Some host keeps its store here: its sessions are read from the aggregator, also while it is away.
    if ([...this.#ups.values()].some((up) => up.hosted)) caps["bridge.hosted_store@1"] = {};
    this.#caps = caps;
    return caps;
  }

  #list(d: Down, id: RequestId, p: Record<string, unknown>): void {
    const host = p.host as string | undefined;
    if (host !== undefined && !this.#ups.has(host)) throw invalidParams(`no host ${host}`);
    const limit = (p.limit as number | undefined) ?? 50;
    const archived = (p.archived as string | undefined) ?? "active";
    const workspace = p.workspace as string | undefined;
    const before = p.before === undefined ? undefined : parseListToken(p.before as string);
    if (p.before !== undefined && !before) throw invalidParams("bad page token");
    const rows: SessionSummary[] = [];
    for (const up of host === undefined ? this.#ups.values() : [this.#ups.get(host)!]) {
      for (const summary of up.copy.values()) {
        if (workspace !== undefined && summary.workspace?.id !== workspace) continue;
        if (archived === "active" && summary.archived_at !== undefined) continue;
        if (archived === "archived" && summary.archived_at === undefined) continue;
        if (before && !after(summary, before)) continue;
        rows.push(this.#shown(up, summary));
      }
    }
    rows.sort(compareSummaries);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const next = rows.length > limit && last ? listToken({ at: last.last_activity_at, id: last.id }) : undefined;
    this.#reply(d, id, { sessions: page as unknown as JsonValue[], ...(next === undefined ? {} : { next }), cursor: this.#listCursor() as unknown as JsonObject });
  }

  /** A bridge method routed by its `host` parameter (`session/create`). */
  #byHost(d: Down, id: RequestId, method: string, host: string | undefined, raw: JsonObject, capability: string): void {
    const up = this.#pickHost(host, capability);
    this.#forward(d, up, id, method, undefined, raw);
  }

  /** The upstream a call names, or the only one that can take it. */
  #pickHost(host: string | undefined, capability: string): Up {
    if (host !== undefined) {
      const up = this.#ups.get(host);
      if (!up) throw invalidParams(`no host ${host}`);
      if (up.status !== "connected") throw unreachable(host);
      return up;
    }
    const able = this.#able(capability);
    const connected = able.filter((up) => up.status === "connected");
    if (connected.length === 1 && able.length === 1) return connected[0]!;
    if (connected.length === 0) throw unreachable(able.map((up) => up.id).join(", "));
    throw invalidParams("several hosts can take this call: name one with `host`");
  }

  /** The upstreams that offer a capability; none is `capability_missing`. */
  #able(capability: string): Up[] {
    const able = [...this.#ups.values()].filter((up) => up.capabilities !== undefined && Object.hasOwn(up.capabilities, capability));
    if (able.length === 0) throw abpError("capability_missing", `no host offers ${capability}`, { capability });
    return able;
  }

  #import(d: Down, id: RequestId, host: string | undefined, raw: JsonObject): void {
    if (host !== undefined) return this.#byHost(d, id, "sessions/import", host, raw, "bridge.import@1");
    const able = this.#able("bridge.import@1");
    const connected = able.filter((up) => up.status === "connected");
    if (connected.length === 0) throw unreachable(able.map((up) => up.id).join(", "));
    // Every host that can import does; the counts add up.
    const fanout: FanOut = { id, left: connected.length, imported: 0, skipped: 0, errors: [] };
    for (const up of connected) this.#forward(d, up, id, "sessions/import", undefined, raw, fanout);
  }

  #sessionMethod(d: Down, id: RequestId, method: string, p: Record<string, unknown>, raw: JsonObject): void {
    const session = p.session as string;
    const host = this.#sessionHost.get(session);
    const up = host === undefined ? undefined : this.#ups.get(host);
    if (!up) throw abpError("unknown_session", `no session ${session}`);
    if (up.hosted) return this.#hostedMethod(d, id, method, up, session, p, raw);
    if (up.status !== "connected") {
      if (method === "session/unsubscribe") {
        d.subs.delete(session);
        this.#voidChannel(d, session);
        return this.#reply(d, id, {});
      }
      if (method === "terminal/detach") {
        this.#voidChannel(d, session);
        return this.#reply(d, id, {});
      }
      if (up.mirror && MIRROR_READS.has(method)) {
        const m = this.#mirrors.get(session);
        if (m && !m.broken) return this.#fromMirror(d, id, method, m, p, raw);
      }
      throw unreachable(up.id);
    }
    if (method === "session/subscribe") {
      this.#mirrorWanted(up, session);
      this.#voidChannel(d, session);
      d.subs.set(session, {
        session,
        host: up.id,
        via: "leg",
        cursor: (p.after as Cursor | undefined) ?? undefined,
        pending: true,
        filter: p.filter as SubscribeFilter | undefined,
        overlaid: false,
        catchUp: new CatchUp(),
      });
    } else if (method === "session/unsubscribe") {
      d.subs.delete(session);
      this.#voidChannel(d, session);
    } else if (method === "terminal/detach") {
      this.#voidChannel(d, session);
    }
    this.#forward(d, up, id, method, session, raw);
  }

  // ------------------------------------------------------------------ legs

  #legFor(d: Down, up: Up): Leg {
    const known = d.legs.get(up.id);
    if (known) return known;
    const link = `L${this.#nextLink++}`;
    const leg: Leg = {
      ...this.#linkState(),
      link,
      host: up.id,
      conn: d.conn,
      state: "opening",
      pingIntervalMs: this.#pingIntervalMs,
      frames: new FrameDecoder(this.#maxPayload),
      upConn: undefined,
      queue: [],
      pending: new Map(),
      upChannels: new Map(),
    };
    d.legs.set(up.id, leg);
    this.#links.set(link, { kind: "leg", leg });
    this.#out.push({ type: "link_open", link, host: up.host });
    return leg;
  }

  #forward(d: Down, up: Up, downId: RequestId, method: string, session: string | undefined, params: JsonObject, fanout?: FanOut): void {
    const leg = this.#legFor(d, up);
    const id = leg.nextId++;
    leg.pending.set(id, { kind: "forward", downId, method, ...(session === undefined ? {} : { session }), ...(fanout ? { fanout } : {}) });
    this.#legSendBytes(leg, encodeRpc(rpcRequest(id, method, params)));
  }

  #legSendBytes(leg: Leg, bytes: Uint8Array): void {
    if (leg.state === "ready") this.#linkSend(leg, bytes);
    else leg.queue.push(bytes);
  }

  /**
   * A leg is gone (its link closed, or its upstream went away). Calls on it
   * fail with `host_unreachable`; its terminal channels stop; subscriptions
   * through it are reset, or held by the mirror when the upstream itself is
   * gone and mirrored. `closed`: the product already closed the link.
   */
  #legLost(d: Down, leg: Leg, reason: string, closed: boolean, upstreamGone = false): void {
    d.legs.delete(leg.host);
    this.#links.delete(leg.link);
    if (leg.upConn !== undefined) this.#legConns.delete(`${leg.host}\0${leg.upConn}`);
    if (!closed) this.#out.push({ type: "link_close", link: leg.link, reason });
    for (const pending of leg.pending.values()) {
      if (pending.kind === "hosted_attach") {
        this.#hostedAttached(d, leg, pending, undefined, unreachable(leg.host).object);
        continue;
      }
      if (pending.kind !== "forward") continue;
      if (pending.method === "session/subscribe" && pending.session !== undefined) {
        const sub = d.subs.get(pending.session);
        if (sub?.pending) d.subs.delete(pending.session);
      }
      this.#answerForward(d, pending, undefined, unreachable(leg.host).object);
    }
    leg.pending.clear();
    for (const chan of d.channels.values()) {
      if (chan.link !== leg.link) continue;
      chan.up = undefined;
      chan.link = undefined;
      chan.dead = "host_unreachable";
      chan.control = false;
    }
    const up = this.#ups.get(leg.host);
    for (const sub of [...d.subs.values()]) {
      if (sub.host !== leg.host || sub.via !== "leg") continue;
      const m = this.#mirrors.get(sub.session);
      if (upstreamGone && up?.mirror && m?.tl && !m.broken && sub.cursor && !sub.pending) {
        sub.via = "mirror";
        this.#mirrorTakeOver(d, sub, m);
      } else {
        this.#resetSub(d, sub, "gap");
      }
    }
  }

  #legBytes(leg: Leg, bytes: Uint8Array): void {
    leg.lastRxMs = this.#nowMs;
    const up = this.#ups.get(leg.host);
    if (up) up.lastSeenMs = this.#nowMs;
    const d = this.#downs.get(leg.conn);
    if (!d) return;
    const { frames, error } = leg.frames.push(bytes);
    for (const frame of frames) {
      if (frame.kind === FrameKind.TerminalOutput) {
        this.#terminalOutput(d, leg, frame.channel, frame.payload);
        continue;
      }
      if (frame.kind !== FrameKind.Rpc) continue;
      const message = linkMessage(leg, frame.payload);
      if (!message) continue;
      if (message.kind === "request") {
        const reply =
          message.method === "ping"
            ? success(message.id, {})
            : failure(message.id, { code: AbpErrorCode.MethodNotFound, message: `${message.method} is not a client method`, data: { name: "method_not_found" } });
        this.#legSendBytes(leg, encodeRpc(reply));
      } else if (message.kind === "response") {
        this.#legResponse(d, leg, message);
      } else {
        this.#legNotification(d, leg, message.method, message.params as JsonValue | undefined, frame.payload);
      }
      if (!d.legs.has(leg.host) || d.legs.get(leg.host) !== leg) return;
    }
    if (error) this.#legLost(d, leg, `broken stream: ${error.kind}`, false);
  }

  #legResponse(d: Down, leg: Leg, message: Extract<Message, { kind: "response" }>): void {
    if (typeof message.id !== "number") return;
    const pending = leg.pending.get(message.id);
    if (!pending) return;
    leg.pending.delete(message.id);
    const error = isErrorResponse(message) ? message.error : undefined;
    const result = isErrorResponse(message) ? undefined : message.result;
    switch (pending.kind) {
      case "initialize": {
        if (error || !isJsonObject(result)) return this.#legLost(d, leg, error?.message ?? "bad initialize result", false);
        const connection = isJsonObject(result.connection) ? result.connection.id : undefined;
        if (typeof connection === "string") {
          leg.upConn = connection;
          this.#legConns.set(`${leg.host}\0${connection}`, d.conn);
        }
        leg.pingIntervalMs = this.#upstreamInterval(result.limits);
        leg.state = "ready";
        for (const bytes of leg.queue.splice(0)) this.#linkSend(leg, bytes);
        return;
      }
      case "repicture": {
        const chan = d.channels.get(pending.channel);
        if (!chan || chan.session !== pending.session || !isJsonObject(result) || typeof result.channel !== "number") return;
        if (chan.up !== undefined && chan.link === leg.link) leg.upChannels.delete(chan.up);
        chan.up = result.channel;
        chan.link = leg.link;
        chan.upBase = chan.frames;
        chan.stale = false;
        chan.dead = undefined;
        leg.upChannels.set(result.channel, chan.channel);
        if (pending.retake) {
          // Its answer names the channel the client has; the `terminal/state` that follows tells the client.
          this.#legSendBytes(leg, encodeRpc(rpcRequest(leg.nextId++, "terminal/take_control", { session: chan.session, ...pending.retake })));
        }
        return;
      }
      case "forward":
        return this.#forwardAnswered(d, leg, pending, result, error);
      case "hosted_attach":
        return this.#hostedAttached(d, leg, pending, result, error);
      case "quiet":
        return;
    }
  }

  #forwardAnswered(d: Down, leg: Leg, pending: Extract<LegPending, { kind: "forward" }>, result: JsonValue | undefined, error: ErrorObject | undefined): void {
    const session = pending.session;
    if (error) {
      if (pending.method === "session/subscribe" && session !== undefined && d.subs.get(session)?.pending) d.subs.delete(session);
      return this.#answerForward(d, pending, undefined, error);
    }
    let value = result ?? null;
    switch (pending.method) {
      case "session/subscribe":
        if (session !== undefined && isJsonObject(value)) value = this.#subscribeAnswered(d, leg, session, value);
        break;
      case "terminal/attach":
      case "terminal/take_control":
        if (session !== undefined && isJsonObject(value)) value = this.#mapTerminalInfo(d, leg, session, value) ?? value;
        break;
      default:
        if (NAMES_SESSION.has(pending.method) && isJsonObject(value) && isJsonObject(value.session) && typeof value.session.id === "string") {
          this.#sessionHost.set(value.session.id, leg.host);
        }
        break;
    }
    this.#answerForward(d, pending, value, undefined);
  }

  /** The answer to a subscription: its snapshot's status and its terminal named the way the client knows them, and its cursor kept. */
  #subscribeAnswered(d: Down, leg: Leg, session: string, value: JsonObject): JsonObject {
    const sub = d.subs.get(session);
    const out: JsonObject = { ...value };
    if (sub?.pending) {
      sub.pending = false;
      if (value.mode === "snapshot" && isJsonObject(value.snapshot) && isCursor(value.snapshot.cursor)) sub.cursor = value.snapshot.cursor;
    }
    if (isJsonObject(value.snapshot) && isJsonObject(value.snapshot.status)) out.snapshot = { ...value.snapshot, status: this.#mapStatus(leg.host, value.snapshot.status) };
    if (isJsonObject(value.terminal)) {
      const info = this.#mapTerminalInfo(d, leg, session, value.terminal);
      if (info) out.terminal = info;
      else delete out.terminal;
    }
    return out;
  }

  #answerForward(d: Down, pending: Extract<LegPending, { kind: "forward" }>, result: JsonValue | undefined, error: ErrorObject | undefined): void {
    const fanout = pending.fanout;
    if (!fanout) {
      return this.#send(d, error ? failure(pending.downId, error) : success(pending.downId, result ?? null), pending.session);
    }
    fanout.left--;
    if (error) fanout.errors.push(error);
    else if (isJsonObject(result)) {
      fanout.imported += typeof result.imported === "number" ? result.imported : 0;
      fanout.skipped += typeof result.skipped === "number" ? result.skipped : 0;
    }
    if (fanout.left > 0) return;
    // Succeeds when some host imported or skipped something, or none failed.
    const succeeded = fanout.imported > 0 || fanout.skipped > 0 || fanout.errors.length === 0;
    this.#send(d, succeeded ? success(fanout.id, { imported: fanout.imported, skipped: fanout.skipped }) : failure(fanout.id, fanout.errors[0]!));
  }

  #legNotification(d: Down, leg: Leg, method: string, params: JsonValue | undefined, payload: Uint8Array): void {
    const p = isJsonObject(params) ? params : {};
    switch (method) {
      case EVENT_METHOD: {
        const session = typeof p.session === "string" ? p.session : undefined;
        const sub = session === undefined ? undefined : d.subs.get(session);
        if (sub && sub.via === "leg" && typeof p.epoch === "number" && typeof p.seq === "number") sub.cursor = { epoch: p.epoch, seq: p.seq };
        return this.#sendBytes(d, encodeFrame(FrameKind.Rpc, 0, payload), session);
      }
      case "session/reset": {
        const session = typeof p.session === "string" ? p.session : undefined;
        const sub = session === undefined ? undefined : d.subs.get(session);
        if (sub && sub.via === "leg") sub.cursor = undefined;
        return this.#sendBytes(d, encodeFrame(FrameKind.Rpc, 0, payload), session);
      }
      case "session/status":
        if (isJsonObject(p.typing) && typeof p.typing.conn === "string") return this.#send(d, notification(method, this.#mapStatus(leg.host, p)), p.session as string);
        return this.#sendBytes(d, encodeFrame(FrameKind.Rpc, 0, payload), p.session as string | undefined);
      case "terminal/state": {
        const channel = typeof p.channel === "number" ? leg.upChannels.get(p.channel) : undefined;
        if (channel === undefined) return;
        const chan = d.channels.get(channel);
        if (chan) this.#noteControl(leg, chan, p);
        return this.#send(d, notification(method, { ...p, channel, ...(isJsonObject(p.controller) ? { controller: this.#mapController(leg.host, p.controller) } : {}) }));
      }
      case "terminal/input_dropped": {
        const channel = typeof p.channel === "number" ? leg.upChannels.get(p.channel) : undefined;
        const chan = channel === undefined ? undefined : d.channels.get(channel);
        if (!chan || typeof p.from !== "number" || typeof p.to !== "number") return;
        return this.#send(d, notification(method, { ...p, channel: chan.channel, from: p.from + chan.upBase, to: p.to + chan.upBase }));
      }
      case "sessions/changed":
      case "hosts/changed":
        return; // the aggregator's own list and hosts are what clients get
      default:
        // `session/synced`, `session/item_stream`, an extension notification to this connection, or one this version does not know.
        return this.#sendBytes(d, encodeFrame(FrameKind.Rpc, 0, payload), typeof p.session === "string" ? p.session : undefined);
    }
  }

  #terminalOutput(d: Down, leg: Leg, upChannel: number, payload: Uint8Array): void {
    const channel = leg.upChannels.get(upChannel);
    const chan = channel === undefined ? undefined : d.channels.get(channel);
    if (!chan) return;
    if (chan.held) {
      // The client does not know the channel yet: held, or skipped for a new picture when it is too much.
      chan.heldBytes = (chan.heldBytes ?? 0) + payload.length;
      if (chan.heldBytes > (this.#options.terminalHighWater ?? 1 << 20)) {
        chan.held = [];
        chan.heldBytes = 0;
        chan.stale = true;
      } else {
        chan.held.push(encodeFrame(FrameKind.TerminalOutput, chan.channel, payload));
      }
      return;
    }
    if (d.behind) {
      chan.stale = true;
      return;
    }
    this.#out.push({ type: "client_send", conn: d.conn, bytes: encodeFrame(FrameKind.TerminalOutput, chan.channel, payload), session: chan.session });
    d.lastTxMs = this.#nowMs;
    d.inflight += payload.length;
    if (d.inflight > (this.#options.terminalHighWater ?? 1 << 20)) d.behind = true;
  }

  /** A client channel for an upstream channel on a leg; the session's previous channel is void. */
  #mapTerminalInfo(d: Down, leg: Leg, session: string, info: JsonObject): JsonObject | undefined {
    if (typeof info.channel !== "number") return info;
    const controller: JsonObject = isJsonObject(info.controller) ? { controller: this.#mapController(leg.host, info.controller) } : {};
    // The channel the client already has (`terminal/take_control` while attached).
    const known = leg.upChannels.get(info.channel);
    const chan = known === undefined ? undefined : d.channels.get(known);
    if (known !== undefined && chan?.session === session) {
      this.#noteControl(leg, chan, info);
      return { ...info, channel: known, ...controller };
    }
    this.#voidChannel(d, session);
    if (d.nextChannel > 0xffff) return undefined;
    const channel = d.nextChannel++;
    const created: Chan = { channel, session, host: leg.host, up: info.channel, link: leg.link, frames: 0, upBase: 0, stale: false, dead: undefined, control: false, cols: undefined, rows: undefined };
    this.#noteControl(leg, created, info);
    d.channels.set(channel, created);
    d.channelOf.set(session, channel);
    leg.upChannels.set(info.channel, channel);
    return { ...info, channel, ...controller };
  }

  /** Whether the client holds the terminal, and its size, from a `TerminalInfo` or `terminal/state` about its channel. */
  #noteControl(leg: Leg, chan: Chan, info: JsonObject): void {
    const controller = isJsonObject(info.controller) ? info.controller : undefined;
    chan.control = controller?.kind === "client" && leg.upConn !== undefined && controller.conn === leg.upConn;
    if (typeof info.cols === "number") chan.cols = info.cols;
    if (typeof info.rows === "number") chan.rows = info.rows;
  }

  #voidChannel(d: Down, session: string): void {
    const channel = d.channelOf.get(session);
    if (channel === undefined) return;
    d.channelOf.delete(session);
    const chan = d.channels.get(channel);
    d.channels.delete(channel);
    if (chan?.up !== undefined && chan.link !== undefined) d.legs.get(chan.host)?.upChannels.delete(chan.up);
  }

  /** Asks the upstream for a new picture of a channel (after skipped output, or once it is back): the client keeps its channel. */
  #repicture(d: Down, chan: Chan): void {
    const up = this.#ups.get(chan.host);
    if (up?.status !== "connected") return;
    const leg = this.#legFor(d, up);
    const id = leg.nextId++;
    // Attaching again gives control back to the local side: a client that held it takes it again, at its size.
    const retake = chan.control ? { ...(chan.cols === undefined ? {} : { cols: chan.cols }), ...(chan.rows === undefined ? {} : { rows: chan.rows }) } : undefined;
    leg.pending.set(id, { kind: "repicture", session: chan.session, channel: chan.channel, ...(retake ? { retake } : {}) });
    chan.stale = false;
    this.#legSendBytes(leg, encodeRpc(rpcRequest(id, "terminal/attach", { session: chan.session })));
  }

  /** A connection id on an upstream, as the client knows it: a connection the aggregator made for it becomes its own. */
  #mapConn(host: string, conn: string): string {
    return this.#legConns.get(`${host}\0${conn}`) ?? conn;
  }

  /** A connection id in a controller, as the client knows it. */
  #mapController(host: string, controller: JsonObject): JsonObject {
    if (typeof controller.conn !== "string") return controller;
    const conn = this.#mapConn(host, controller.conn);
    return conn === controller.conn ? controller : { ...controller, conn };
  }

  #mapStatus(host: string, status: JsonObject): JsonObject {
    if (!isJsonObject(status.typing) || typeof status.typing.conn !== "string") return status;
    const conn = this.#mapConn(host, status.typing.conn);
    return conn === status.typing.conn ? status : { ...status, typing: { ...status.typing, conn } };
  }

  // ------------------------------------------------------------------ extensions

  #extension(d: Down, id: RequestId, method: string, params: JsonValue | undefined): void {
    const p = isJsonObject(params) ? params : {};
    const raw = p;
    if (typeof p.host === "string") {
      const up = this.#ups.get(p.host);
      if (!up) throw invalidParams(`no host ${p.host}`);
      if (up.status !== "connected") throw unreachable(up.id);
      return this.#forward(d, up, id, method, undefined, raw);
    }
    if (typeof p.session === "string") {
      const host = this.#sessionHost.get(p.session);
      const up = host === undefined ? undefined : this.#ups.get(host);
      if (!up) throw abpError("unknown_session", `no session ${p.session}`);
      if (up.status !== "connected") throw unreachable(up.id);
      return this.#forward(d, up, id, method, p.session, raw);
    }
    if (this.#extensions.has(method)) {
      const request = `x${this.#nextRequest++}`;
      this.#extCalls.set(request, { conn: d.conn, id });
      this.#out.push({ type: "extension_call", request, conn: d.conn, method, ...(params === undefined ? {} : { params }) });
      return;
    }
    throw new RpcError(AbpErrorCode.MethodNotFound, `unknown method ${method}`, { name: "method_not_found" });
  }

  #extensionResult(request: string, result: JsonValue | undefined, error: JsonValue | undefined): void {
    const call = this.#extCalls.get(request);
    if (!call) return;
    this.#extCalls.delete(request);
    const d = this.#downs.get(call.conn);
    if (!d) return;
    if (error !== undefined) {
      const e =
        isJsonObject(error) && typeof error.code === "number" && typeof error.message === "string"
          ? (error as unknown as ErrorObject)
          : { code: AbpErrorCode.Internal, message: "extension failed", data: { name: "internal" } };
      return this.#send(d, failure(call.id, e));
    }
    this.#send(d, success(call.id, result ?? null));
  }

  /** An extension notification from an upstream: to the subscribers of the session it names, else only to the product. */
  #extensionNotification(up: Up, method: string, params: JsonValue | undefined): void {
    const session = isJsonObject(params) && typeof params.session === "string" ? params.session : undefined;
    if (session === undefined) {
      this.#notify({ kind: "extension", host: up.id, method, ...(params === undefined ? {} : { params }) });
      return;
    }
    let bytes: Uint8Array | undefined;
    for (const d of this.#downs.values()) {
      if (!d.subs.has(session)) continue;
      bytes ??= encodeRpc(notification(method, params as JsonObject));
      this.#sendBytes(d, bytes, session);
    }
  }

  // ------------------------------------------------------------------ the mirror: keeping it

  /** Lists a mirror's stored summaries, page by page, then connects. */
  #restore(up: Up, before: string | undefined): void {
    const request = this.#nextRead();
    this.#reads.set(request, { kind: "restore", host: up.id });
    this.#out.push({ type: "list_summaries", request, query: { host: up.id, limit: 500, ...(before === undefined ? {} : { before }) } });
  }

  #summariesListed(request: string, page: SummaryPage): void {
    const read = this.#reads.get(request);
    if (read?.kind !== "restore") return;
    this.#reads.delete(request);
    const up = this.#ups.get(read.host);
    if (!up || up.removed) return;
    const upsert: SessionSummary[] = [];
    for (const summary of page.summaries) {
      if (up.copy.has(summary.id)) continue;
      up.copy.set(summary.id, summary);
      this.#sessionHost.set(summary.id, up.id);
      upsert.push(this.#shown(up, summary));
      this.#mirrorNew(up, summary);
      if (up.hosted && up.status === "connected") this.#hostedCheckMeta(up, summary.id);
    }
    up.overlaid = true;
    if (upsert.length > 0) this.#listChanged({ upsert });
    if (page.next !== undefined) return this.#restore(up, page.next);
    if (!up.link) this.#connect(up);
  }

  /** A session the mirror's scope covers gets a mirror. */
  #mirrorNew(up: Up, summary: SessionSummary): void {
    if (!up.mirror || up.sessions.has(summary.id) || !inScope(summary, up.mirror, this.#nowMs)) return;
    const m = new MirrorSession(summary.id, up.id);
    up.sessions.set(summary.id, m);
    this.#mirrors.set(summary.id, m);
    if (up.status === "connected" && !up.resync) up.queue.push(summary.id);
  }

  /** A client subscribes to a session the mirror left out only because the upstream never opened it: it is mirrored now, first. */
  #mirrorWanted(up: Up, session: string): void {
    if (!up.mirror || up.sessions.has(session)) return;
    const summary = up.copy.get(session);
    if (!summary || !inScope(summary, { ...up.mirror, unopened: true }, this.#nowMs)) return;
    const m = new MirrorSession(session, up.id);
    up.sessions.set(session, m);
    this.#mirrors.set(session, m);
    up.queue.unshift(session);
    this.#pumpMirror(up);
  }

  /** After a full listing: every mirrored session is subscribed again, the most recent first. */
  #mirrorAll(up: Up): void {
    for (const summary of up.copy.values()) this.#mirrorNew(up, summary);
    const order = [...up.sessions.values()]
      .filter((m) => m.phase === "new" || m.phase === "idle")
      .map((m) => ({ m, summary: up.copy.get(m.id) }))
      .sort((a, b) => (a.summary && b.summary ? compareSummaries(a.summary, b.summary) : a.summary ? -1 : 1));
    up.queue.length = 0;
    for (const { m } of order) up.queue.push(m.id);
    this.#pumpMirror(up);
  }

  /** Starts mirror subscriptions, up to the concurrency limit. */
  #pumpMirror(up: Up): void {
    const limit = this.#options.mirrorConcurrency ?? 4;
    while (up.status === "connected" && up.subscribing < limit && up.queue.length > 0) {
      const m = up.sessions.get(up.queue.shift()!);
      if (!m || m.broken || (m.phase !== "new" && m.phase !== "idle")) continue;
      up.subscribing++;
      this.#withMirror(m, () => (m.restart ? this.#reloadHead(up, m) : this.#mirrorSubscribe(up, m)));
    }
    while (up.status === "connected" && up.backfilling < limit && up.backfills.length > 0) {
      const m = up.sessions.get(up.backfills.shift()!);
      if (!m || m.broken || !m.tl || m.backfill === undefined || m.backfilling || m.phase !== "live") continue;
      m.backfilling = true;
      up.backfilling++;
      this.#ctlRequest(up, { kind: "history", session: m.id, epoch: m.tl.epoch }, "session/history", {
        session: m.id,
        before: m.backfill,
        turns: this.#options.mirrorPageTurns ?? 50,
        epoch: m.tl.epoch,
      });
    }
  }

  /** Counts a mirror's subscription as finished (its answer came, or it stopped). */
  #doneSubscribing(up: Up): void {
    up.subscribing = Math.max(0, up.subscribing - 1);
  }

  #mirrorSubscribe(up: Up, m: MirrorSession): void {
    if (up.status !== "connected" || !up.link) {
      this.#doneSubscribing(up);
      return;
    }
    m.phase = "subscribing";
    const id = up.nextId++;
    up.pending.set(id, { kind: "subscribe", session: m.id });
    // After a store failure the mirror starts over from a snapshot.
    const after: JsonObject = m.tl && !m.restart ? { after: m.tl.cursor as unknown as JsonObject } : {};
    this.#linkSend(up, rpcRequest(id, "session/subscribe", { session: m.id, tail_turns: this.#options.tailTurns ?? 20, ...after }));
  }

  /** Before starting over after a store failure: where the stored streams really end (writes after the failure may have landed). */
  #reloadHead(up: Up, m: MirrorSession): void {
    m.phase = "loading";
    m.headOnly = true;
    m.waiting.push(() => this.#mirrorSubscribe(up, m));
    this.#out.push({ type: "load_session", session: m.id });
  }

  /** The upstream answered the mirror's subscription: a replay of what it missed, or a snapshot that becomes its new base. */
  #mirrorSubscribed(up: Up, session: string, result: JsonValue | undefined, error: ErrorObject | undefined): void {
    const m = up.sessions.get(session);
    if (m?.phase !== "subscribing") return;
    if (error || !isJsonObject(result)) {
      m.phase = "idle";
      this.#doneSubscribing(up);
      return this.#pumpMirror(up);
    }
    if (result.mode === "replay") {
      m.phase = "replaying";
      return;
    }
    if (!isJsonObject(result.snapshot)) return;
    const snapshot = result.snapshot as unknown as SessionSnapshot;
    this.#rebase(up, m, snapshot, (result.reset as ResetReason | undefined) ?? "gap");
    this.#doneSubscribing(up);
    this.#pumpMirror(up);
  }

  /** A snapshot is the mirror's new base: stored at its cursor, its rows into the projection; older history is copied later. */
  #rebase(up: Up, m: MirrorSession, snapshot: SessionSnapshot, reason: ResetReason): void {
    const { epoch, seq } = snapshot.cursor;
    const hadTimeline = m.tl !== undefined;
    // The first thing stored in its epoch: every projection row of the epoch comes after it.
    const first = epoch > m.epochStored || m.lastStored === 0;
    if (epoch > m.epochStored) {
      this.#out.push({ type: "begin_epoch", session: m.id, epoch, decoder: "mirror" });
      m.epochStored = epoch;
      m.lastStored = 0;
    }
    const base = snapshotBase(snapshot, first);
    m.needBase = !(epoch === m.epochStored && seq > m.lastStored);
    if (!m.needBase) {
      this.#out.push({ type: "store_event", session: m.id, envelope: baseEnvelope(base, snapshot.cursor) });
      m.lastStored = seq;
    }
    for (const turn of snapshot.turns) this.#out.push({ type: "store_turn", session: m.id, epoch, turn });
    for (const item of snapshot.items) this.#out.push({ type: "store_item", session: m.id, epoch, item });
    for (const interaction of snapshot.interactions) this.#out.push({ type: "store_interaction", session: m.id, epoch, interaction });
    m.tl = timelineFromBase(base, snapshot.cursor, { replayMax: this.#options.replayMax ?? 500 });
    m.baseFirst = first && !m.needBase;
    m.restart = false;
    for (const item of snapshot.items) m.tl.items.set(item.id, itemMeta(item));
    m.base = seq;
    m.turnPos.clear();
    m.noteTurns(snapshot.turns);
    m.status = snapshot.status;
    m.phase = "live";
    m.backfill = snapshot.has_more_before ? snapshot.before : undefined;
    m.copied = m.backfill === undefined;
    if (m.backfill !== undefined) up.backfills.push(m.id);
    // Clients the mirror held cannot continue across a new base.
    for (const d of this.#downs.values()) {
      const sub = d.subs.get(m.id);
      if (sub?.via === "mirror" && (hadTimeline || sub.cursor)) this.#resetSub(d, sub, reason === "rewound" ? "rewound" : reason);
    }
  }

  /** An event of a mirrored session from the control link: stored unchanged, then passed to the clients the mirror holds. */
  #mirrorEvent(up: Up, envelope: EventEnvelope): void {
    const m = this.#mirrors.get(envelope.session);
    // A hosted session's events come from what its bridge ships, not from the link.
    if (!m || m.hosted || m.host !== up.id || !m.tl || (m.phase !== "replaying" && m.phase !== "live")) return;
    const tl = m.tl;
    if (envelope.epoch !== tl.epoch || envelope.seq > tl.seq + 1) {
      // Not the next one: subscribe again from where the mirror stands; the upstream replays or sends a snapshot.
      return this.#resubscribe(up, m);
    }
    if (envelope.seq <= tl.seq) return;
    const store = envelope.seq > m.lastStored;
    if (store && !m.needBase) {
      this.#out.push({ type: "store_event", session: m.id, envelope });
      m.lastStored = envelope.seq;
    }
    tl.replay(envelope);
    const known = tl.known(envelope);
    if (known) this.#storeRows(m, envelope.epoch, known);
    if (known && (known.type === "turn_started" || known.type === "turn_updated")) m.noteTurns([known.turn]);
    if (store && m.needBase) {
      // The snapshot's seq was stored already (writes after a failure landed): the state after this event is the base.
      this.#out.push({ type: "store_event", session: m.id, envelope: baseEnvelope(timelineBase(tl), tl.cursor) });
      m.lastStored = envelope.seq;
      m.base = envelope.seq;
      m.needBase = false;
    }
    // Every subscriber without a filter gets the same frame: encode it once.
    let shared: Uint8Array | undefined;
    for (const d of this.#downs.values()) {
      const sub = d.subs.get(m.id);
      if (sub?.via !== "mirror" || sub.catchUp.waiting) continue;
      if (sub.filter === undefined) shared ??= encodeRpc(notification(EVENT_METHOD, envelope as unknown as JsonObject));
      this.#feed(d, sub, envelope, known, shared);
    }
  }

  #storeRows(m: MirrorSession, epoch: number, event: KnownEvent): void {
    switch (event.type) {
      case "turn_started":
      case "turn_updated":
        return void this.#out.push({ type: "store_turn", session: m.id, epoch, turn: event.turn });
      case "item_added":
      case "item_updated":
        return void this.#out.push({ type: "store_item", session: m.id, epoch, item: event.item });
      case "interaction_opened":
      case "interaction_updated":
        return void this.#out.push({ type: "store_interaction", session: m.id, epoch, interaction: event.interaction });
      default:
        return;
    }
  }

  #mirrorReset(up: Up, session: string): void {
    const m = this.#mirrors.get(session);
    if (!m || m.hosted || m.host !== up.id || (m.phase !== "replaying" && m.phase !== "live")) return;
    // The upstream started over (a new epoch, lost events): subscribe again; its snapshot becomes the new base.
    this.#resubscribe(up, m);
  }

  /** Subscribes a mirror to its session again: the upstream replays from where the mirror stands, or sends a snapshot. */
  #resubscribe(up: Up, m: MirrorSession): void {
    m.phase = "idle";
    up.subscribing++;
    this.#mirrorSubscribe(up, m);
  }

  #mirrorSynced(up: Up, session: string): void {
    const m = this.#mirrors.get(session);
    if (!m || m.hosted || m.host !== up.id || m.phase !== "replaying") return;
    m.phase = "live";
    this.#doneSubscribing(up);
    // Clients that took the copy's snapshot while the upstream was away start over, to see the real state.
    for (const d of this.#downs.values()) {
      const sub = d.subs.get(m.id);
      if (sub?.via === "mirror" && sub.overlaid) this.#resetSub(d, sub, "gap");
    }
    // Read back from the store: copy only the history older than what the store has.
    if (!m.copied && m.backfill === undefined && m.tl) this.#findCopied(up, m);
    this.#pumpMirror(up);
  }

  /**
   * How far back a mirror read back from its store copied history. Under a
   * base that was the first thing stored in its epoch the copied turns have
   * no hole, so the oldest one is found by halving: a page of one turn
   * below a position says whether any turn is stored below it. Copying
   * goes on from there. Otherwise (the base was taken again within an
   * epoch) all of it is copied again.
   */
  #findCopied(up: Up, m: MirrorSession): void {
    const tl = m.tl!;
    let oldest = Number.POSITIVE_INFINITY;
    for (const pos of m.turnPos.values()) oldest = Math.min(oldest, pos);
    for (const turn of tl.turns.values()) oldest = Math.min(oldest, turn.pos);
    if (!Number.isFinite(oldest) || oldest <= 0) {
      m.copied = true;
      return;
    }
    if (!m.baseFirst) return this.#copyFrom(up, m, oldest);
    this.#probe(m, { epoch: tl.epoch, lo: 1, hi: oldest, at: oldest, best: oldest });
  }

  #probe(m: MirrorSession, search: { epoch: number; lo: number; hi: number; at: number; best: number }): void {
    const request = this.#nextRead();
    this.#reads.set(request, { kind: "probe", session: m.id, ...search });
    this.#out.push({ type: "read_turns", session: m.id, request, epoch: search.epoch, before_pos: search.at, limit: 1 });
  }

  #probed(read: Extract<Read, { kind: "probe" }>, page: TurnPage | undefined): void {
    const m = this.#mirrors.get(read.session);
    const up = m && this.#ups.get(m.host);
    if (!m || !up || !m.tl || m.tl.epoch !== read.epoch) return;
    if (!page) return this.#copyFrom(up, m, read.best);
    let { lo, hi, best } = read;
    const below = page.turns.reduce((max, t) => Math.max(max, t.pos), -1);
    if (below >= 0) {
      hi = read.at;
      best = below;
    } else if (read.at === read.hi && read.at === read.best) {
      // Nothing stored below the oldest turn known: copying starts there.
      return this.#copyFrom(up, m, read.best);
    } else {
      lo = read.at + 1;
    }
    if (lo >= hi) return this.#copyFrom(up, m, best);
    this.#probe(m, { epoch: read.epoch, lo, hi, at: Math.floor((lo + hi) / 2), best });
  }

  /** Copies the history older than `pos`, in the background. */
  #copyFrom(up: Up, m: MirrorSession, pos: number): void {
    if (!m.tl) return;
    m.backfill = pageToken(m.tl.epoch, pos);
    up.backfills.push(m.id);
    this.#pumpMirror(up);
  }

  /** A page of older history copied into the mirror's projection; rows the mirror has newer versions of are kept. */
  #mirrorHistoryCopied(up: Up, session: string, epoch: number, result: JsonValue | undefined, error: ErrorObject | undefined): void {
    const m = up.sessions.get(session);
    up.backfilling = Math.max(0, up.backfilling - 1);
    if (!m) return this.#pumpMirror(up);
    m.backfilling = false;
    if (error || !isJsonObject(result) || !m.tl || m.tl.epoch !== epoch || m.phase !== "live") {
      m.backfill = undefined;
      return this.#pumpMirror(up);
    }
    const tl = m.tl;
    const turns = (result.turns ?? []) as unknown as Turn[];
    for (const turn of turns) if (!tl.turns.has(turn.id)) this.#out.push({ type: "store_turn", session: m.id, epoch, turn });
    for (const item of (result.items ?? []) as unknown as Item[]) {
      const known = tl.items.get(item.id);
      if (known && known.rev >= item.rev) continue;
      this.#out.push({ type: "store_item", session: m.id, epoch, item });
      // The rest of a turn the snapshot held only in part: known like the items that came with it.
      if (tl.turns.has(item.turn)) tl.items.set(item.id, itemMeta(item));
    }
    for (const interaction of (result.interactions ?? []) as unknown as Interaction[]) {
      const known = tl.interactions.get(interaction.id);
      if (!known || known.rev < interaction.rev) this.#out.push({ type: "store_interaction", session: m.id, epoch, interaction });
    }
    m.noteTurns(turns);
    m.backfill = result.has_more_before === true && typeof result.before === "string" ? result.before : undefined;
    if (m.backfill !== undefined) up.backfills.push(m.id);
    else m.copied = true;
    this.#pumpMirror(up);
  }

  /** Transient notifications of a mirrored session go to the clients the mirror holds that asked for them. */
  #mirrorTransient(m: MirrorSession, method: string, capability: string, params: JsonObject): void {
    for (const d of this.#downs.values()) {
      const sub = d.subs.get(m.id);
      if (sub?.via !== "mirror" || sub.catchUp.waiting || !Object.hasOwn(d.caps, capability)) continue;
      this.#send(d, notification(method, method === "session/status" ? this.#mapStatus(m.host, params) : params), m.id);
    }
  }

  // ------------------------------------------------------------------ the mirror: reading back

  /** Runs `then` once the mirrored session's stored state was read back. */
  #withMirror(m: MirrorSession, then: () => void): void {
    if (m.phase === "new") {
      m.phase = "loading";
      m.waiting.push(then);
      this.#out.push({ type: "load_session", session: m.id });
      return;
    }
    if (m.phase === "loading") return void m.waiting.push(then);
    then();
  }

  #sessionLoaded(session: string, head: SessionHead): void {
    const m = this.#mirrors.get(session);
    if (m?.phase !== "loading") return;
    m.epochStored = head.epoch;
    m.lastStored = head.event_seq;
    if (m.headOnly) {
      m.headOnly = false;
      return this.#loadDone(m);
    }
    if (head.epoch === 0 || head.event_seq === 0) return this.#loadDone(m);
    m.loaded = [];
    this.#loadWindow(m, head.epoch, head.event_seq);
  }

  /** Reads stored events back, newest window first, until the base is among them. */
  #loadWindow(m: MirrorSession, epoch: number, to: number): void {
    const from = Math.max(1, to - (this.#options.historyPage ?? 500) + 1);
    const request = this.#nextRead();
    this.#reads.set(request, { kind: "load", session: m.id, epoch, from });
    this.#out.push({ type: "read_events", session: m.id, request, epoch, from, to });
  }

  #loadRead(read: Extract<Read, { kind: "load" }>, events: readonly EventEnvelope[]): void {
    const m = this.#mirrors.get(read.session);
    if (m?.phase !== "loading") return;
    m.loaded = [...events.filter((e) => e.epoch === read.epoch), ...m.loaded];
    const baseAt = findLastIndex(m.loaded, (e) => readBase(e) !== undefined);
    if (baseAt < 0 && read.from > 1) return this.#loadWindow(m, read.epoch, read.from - 1);
    if (baseAt < 0) {
      this.#error("mirror_unreadable", `the mirror of ${m.id} has no base`, { session: m.id });
      return this.#loadDone(m);
    }
    const baseEnv = m.loaded[baseAt]!;
    const base = readBase(baseEnv)!;
    const tl = timelineFromBase(base, { epoch: baseEnv.epoch, seq: baseEnv.seq }, { replayMax: this.#options.replayMax ?? 500 });
    m.base = baseEnv.seq;
    m.baseFirst = base.first;
    m.turnPos.clear();
    m.noteTurns(base.turns);
    for (const e of m.loaded.slice(baseAt + 1)) {
      if (e.seq <= tl.seq) continue;
      tl.replay(e);
      const known = tl.known(e);
      if (known && (known.type === "turn_started" || known.type === "turn_updated")) m.noteTurns([known.turn]);
    }
    m.tl = tl;
    this.#loadDone(m);
  }

  #loadDone(m: MirrorSession): void {
    m.loaded = [];
    m.phase = "idle";
    for (const then of m.waiting.splice(0)) then();
  }

  /** A read answered from the mirror while the session's upstream is unreachable. */
  #fromMirror(d: Down, id: RequestId, method: string, m: MirrorSession, p: Record<string, unknown>, raw: JsonObject): void {
    this.#withMirror(m, () => {
      try {
        if (!this.#downs.has(d.conn)) return;
        const up = this.#ups.get(m.host);
        if (!m.tl) throw unreachable(m.host);
        // Back meanwhile: the upstream answers.
        if (up?.status === "connected") return this.#sessionMethod(d, id, method, p, raw);
        if (method === "session/subscribe") return this.#mirrorSubscribeDown(d, id, m, p);
        if (method === "session/history") return this.#mirrorHistoryDown(d, id, m, p);
        if (method === "item/content") return this.#mirrorContentDown(d, id, up!, m, p, raw);
        return this.#mirrorTurnDown(d, id, m, p);
      } catch (error) {
        if (error instanceof RpcError) return this.#send(d, failure(id, error.object), m.id);
        throw error;
      }
    });
  }

  #requireSession(m: MirrorSession, capability: string): void {
    if (!Object.hasOwn(m.tl!.session.capabilities, capability)) throw abpError("capability_missing", `the session does not offer ${capability}`, { capability });
  }

  #mirrorSubscribeDown(d: Down, id: RequestId, m: MirrorSession, p: Record<string, unknown>, terminal?: JsonObject): void {
    const tl = m.tl!;
    if (p.filter) this.#requireSession(m, "sync.filter@1");
    if (p.fold) this.#requireSession(m, "history.fold@1");
    // A hosted session's subscription keeps the terminal it attached for it.
    if (!terminal) this.#voidChannel(d, m.id);
    const up = this.#ups.get(m.host);
    const sub: DownSub = {
      session: m.id,
      host: m.host,
      via: "mirror",
      cursor: undefined,
      pending: false,
      filter: p.filter as SubscribeFilter | undefined,
      overlaid: up?.status !== "connected",
      catchUp: new CatchUp(),
      ...(terminal ? { terminal } : {}),
    };
    d.subs.set(m.id, sub);
    const asked = p.after as Cursor | undefined;
    const tail = (p.tail_turns as number | undefined) ?? this.#options.tailTurns ?? 20;
    const fold = p.fold === true;
    const replayMax = this.#options.replayMax ?? 500;
    // A cursor below the base cannot be replayed: the events before it are not all kept. Otherwise the usual reasons.
    const reset =
      asked === undefined
        ? undefined
        : asked.epoch === tl.epoch && asked.seq < m.replayFrom
          ? "cursor_expired"
          : resetReasonFor(asked, tl, { replayMax, ...(m.lostSeq === undefined ? {} : { lostSeq: m.lostSeq }) });
    const io = this.#mirrorCatchUpIo(d, sub, m, id);
    if (asked === undefined || reset !== undefined) return sub.catchUp.snapshot(io, { kind: "snapshot", conn: d.conn, id, session: m.id, cursor: tl.cursor, tail, fold, reset });
    sub.catchUp.replay(io, asked);
  }

  /** What a client's catch-up does on a mirror: its reads, its answers, its events. */
  #mirrorCatchUpIo(d: Down, sub: DownSub, m: MirrorSession, id: RequestId): CatchUpIo<SnapshotRead> {
    const tl = () => m.tl!;
    return {
      get tl() {
        return tl();
      },
      get olderTurns() {
        return m.turnPos.size > 0;
      },
      filtered: sub.filter !== undefined,
      ...(m.hosted ? { lost: (seq: number) => m.lostSeq !== undefined && seq < m.lostSeq } : {}),
      plan: (reset, like) => ({ kind: "snapshot", conn: d.conn, id, session: m.id, cursor: tl().cursor, tail: like?.tail ?? this.#options.tailTurns ?? 20, fold: like?.fold ?? false, reset }),
      readTurns: (plan) => {
        const request = this.#nextRead();
        this.#reads.set(request, plan);
        this.#out.push({ type: "read_turns", session: m.id, request, epoch: tl().epoch, limit: plan.tail });
        return request;
      },
      readEvents: (from, to) => {
        const request = this.#nextRead();
        this.#reads.set(request, { kind: "replay", conn: d.conn, id, session: m.id, after: from - 1, to });
        this.#out.push({ type: "read_events", session: m.id, request, epoch: tl().epoch, from, to });
        return request;
      },
      snapshot: (page, plan, emptyBefore) => this.#mirrorSnapshotReply(d, sub, m, plan, page, emptyBefore),
      replay: (after) => {
        sub.cursor = after;
        const terminal = sub.terminal;
        sub.terminal = undefined;
        this.#send(d, success(id, { mode: "replay", cursor: tl().cursor as unknown as JsonObject, ...(terminal ? { terminal } : {}) }), m.id, true);
        this.#releaseHeld(d, m.id);
      },
      event: (envelope, known) => this.#feed(d, sub, envelope, known),
      synced: () => this.#send(d, notification("session/synced", { session: m.id, cursor: tl().cursor as unknown as JsonObject }), m.id, true),
    };
  }

  #mirrorSnapshotReply(d: Down, sub: DownSub, m: MirrorSession, read: Extract<Read, { kind: "snapshot" }>, page: TurnPage, emptyBefore?: number): void {
    const tl = m.tl!;
    const up = this.#ups.get(m.host);
    const away = up?.status !== "connected";
    const baseSession = m.hosted?.pendingMeta ? applyPendingMetaToSession(tl.session, m.hosted.pendingMeta) : tl.session;
    const session = away ? { ...baseSession, state: unreachableState(baseSession.state, up?.lostAt ?? baseSession.state.since) } : baseSession;
    const snapshot = snapshotFromPage(page, {
      session,
      cursor: read.cursor,
      open: tl.openInteractions(),
      inputs: tl.openInputs(),
      ...(m.status && Object.hasOwn(d.caps, "session.status@1") ? { status: this.#mapStatus(m.host, m.status as unknown as JsonObject) as unknown as SessionStatus } : {}),
      ...(sub.filter ? { filter: sub.filter } : {}),
      fold: read.fold,
      ...(emptyBefore === undefined ? {} : { emptyBefore }),
      maxBytes: Math.floor(this.#maxPayload / 2),
    });
    sub.cursor = read.cursor;
    sub.overlaid = away;
    const terminal = sub.terminal;
    sub.terminal = undefined;
    this.#send(d, success(read.id, { mode: "snapshot", snapshot: snapshot as unknown as JsonObject, ...(read.reset ? { reset: read.reset } : {}), ...(terminal ? { terminal } : {}) }), m.id, true);
    this.#releaseHeld(d, m.id);
  }

  #mirrorHistoryDown(d: Down, id: RequestId, m: MirrorSession, p: Record<string, unknown>): void {
    const tl = m.tl!;
    if (p.epoch !== tl.epoch) throw abpError("epoch_changed", "the timeline has a new epoch: subscribe again");
    const token = parsePageToken(p.before as string);
    if (!token || token.epoch !== tl.epoch) throw invalidParams("bad page token");
    if (p.fold) this.#requireSession(m, "history.fold@1");
    if (p.filter) this.#requireSession(m, "sync.filter@1");
    const request = this.#nextRead();
    this.#reads.set(request, {
      kind: "history",
      conn: d.conn,
      id,
      session: m.id,
      fold: p.fold === true,
      ...(p.filter ? { filter: p.filter as SubscribeFilter } : {}),
      ...(token.itemBefore === undefined ? {} : { itemBefore: token.itemBefore }),
    });
    this.#out.push({ type: "read_turns", session: m.id, request, epoch: tl.epoch, before_pos: token.beforePos, limit: (p.turns as number | undefined) ?? this.#options.historyPageTurns ?? 20 });
  }

  #mirrorTurnDown(d: Down, id: RequestId, m: MirrorSession, p: Record<string, unknown>): void {
    const tl = m.tl!;
    this.#requireSession(m, "history.fold@1");
    if (p.epoch !== tl.epoch) throw abpError("epoch_changed", "the timeline has a new epoch");
    const turn = p.turn as string;
    const pos = tl.turns.get(turn)?.pos ?? m.turnPos.get(turn);
    if (pos === undefined) throw abpError("unknown_turn", `no turn ${turn}`);
    const request = this.#nextRead();
    this.#reads.set(request, { kind: "turn", conn: d.conn, id, session: m.id, turn });
    this.#out.push({ type: "read_turns", session: m.id, request, epoch: tl.epoch, before_pos: pos + 1, limit: 1 });
  }

  #mirrorContentDown(d: Down, id: RequestId, up: Up, m: MirrorSession, p: Record<string, unknown>, raw: JsonObject): void {
    const tl = m.tl!;
    this.#requireSession(m, "item.full_content@1");
    const itemId = p.item as string;
    const meta = tl.items.get(itemId);
    if (!meta) {
      if (!m.hosted) throw unreachable(up.id);
      throw abpError("unknown_item", `no item ${itemId}`);
    }
    const pos = tl.turns.get(meta.turn)?.pos ?? m.turnPos.get(meta.turn);
    if (pos === undefined) {
      if (!m.hosted) throw unreachable(up.id);
      throw abpError("unknown_item", `no item ${itemId}`);
    }
    const max = Math.min(1 << 20, Math.floor(this.#maxPayload / 2));
    const request = this.#nextRead();
    this.#reads.set(request, {
      kind: "content_item",
      conn: d.conn,
      id,
      session: m.id,
      item: itemId,
      field: p.field as string,
      offset: (p.offset as number | undefined) ?? 0,
      length: Math.min((p.length as number | undefined) ?? max, max),
      raw,
    });
    this.#out.push({ type: "read_turns", session: m.id, request, epoch: tl.epoch, before_pos: pos + 1, limit: 1 });
  }

  #mirrorContentItem(d: Down, m: MirrorSession, read: Extract<Read, { kind: "content_item" }>, page: TurnPage): void {
    const up = this.#ups.get(m.host);
    const item = page.items.find((i) => i.id === read.item);
    if (!item) return this.#send(d, failure(read.id, abpError("unknown_item", `no item ${read.item}`).object), m.id);
    const value = itemField(item, read.field);
    if (value === undefined) return this.#send(d, failure(read.id, invalidParams(`the item has no field ${read.field}`).object), m.id);
    if (typeof value === "object" && value !== null && (value as { truncated?: string }).truncated === "agent") {
      return this.#send(d, failure(read.id, abpError("truncated_by_agent", "the agent kept only this much").object), m.id);
    }
    const records = item.source.records ?? [];
    if (typeof value === "object" && value !== null && (value as { truncated?: string }).truncated === "bridge" && records.length > 0) {
      if (m.hosted && this.#options.contentDecoder) {
        const from = Math.min(...records);
        const to = Math.max(...records);
        const request = this.#nextRead();
        this.#reads.set(request, {
          kind: "content_raw",
          conn: d.conn,
          id: read.id,
          session: m.id,
          item,
          field: read.field,
          offset: read.offset,
          length: read.length,
        });
        this.#out.push({ type: "read_raw", session: m.id, request, from, to });
        return;
      }
      if (up?.status === "connected") return this.#forward(d, up, read.id, "item/content", m.id, read.raw);
      return this.#send(d, failure(read.id, unreachable(m.host).object), m.id);
    }
    const result = sliceItemContent(itemFieldText(value), read.offset, read.length);
    this.#send(d, success(read.id, result as unknown as JsonObject), m.id, true);
  }

  #rawRead(request: string, records: readonly RawRecord[]): void {
    const read = this.#reads.get(request);
    if (read?.kind !== "content_raw") return;
    this.#reads.delete(request);
    const d = this.#downs.get(read.conn);
    const m = this.#mirrors.get(read.session);
    if (!d || !m?.tl) return;
    const found = this.#options.contentDecoder?.(m.tl.session, read.item, records);
    const value = found ? itemField(found, read.field) : undefined;
    if (value === undefined) return this.#send(d, failure(read.id, abpError("store_failed", "the original could not be recovered from the raw records").object), m.id);
    const result = sliceItemContent(itemFieldText(value), read.offset, read.length);
    this.#send(d, success(read.id, result as unknown as JsonObject), m.id, true);
  }

  #turnsRead(request: string, page: TurnPage): void {
    const read = this.#reads.get(request);
    if (!read) return;
    this.#reads.delete(request);
    if (read.kind === "probe") return this.#probed(read, page);
    if (read.kind !== "snapshot" && read.kind !== "history" && read.kind !== "turn" && read.kind !== "content_item") return;
    const d = this.#downs.get(read.conn);
    const m = this.#mirrors.get(read.session);
    if (!d || !m?.tl) return;
    if (read.kind === "snapshot") {
      const sub = d.subs.get(m.id);
      if (sub) sub.catchUp.turnsRead(this.#mirrorCatchUpIo(d, sub, m, read.id), request, page);
      return;
    }
    if (read.kind === "history") {
      const result = historyFromPage(page, {
        epoch: m.tl.epoch,
        maxBytes: Math.floor(this.#maxPayload / 2),
        ...(read.itemBefore === undefined ? {} : { itemBefore: read.itemBefore }),
        ...(read.filter ? { filter: read.filter } : {}),
        fold: read.fold,
      });
      return this.#send(d, success(read.id, result as unknown as JsonObject), m.id, true);
    }
    if (read.kind === "content_item") return this.#mirrorContentItem(d, m, read, page);
    const turn = turnFromPage(page, read.turn);
    if (!turn) return this.#send(d, failure(read.id, abpError("unknown_turn", `no turn ${read.turn}`).object), m.id);
    this.#send(d, success(read.id, turn as unknown as JsonObject), m.id, true);
  }

  #eventsRead(request: string, events: readonly EventEnvelope[]): void {
    const read = this.#reads.get(request);
    if (!read) return;
    this.#reads.delete(request);
    if (read.kind === "load") return this.#loadRead(read, events);
    if (read.kind === "hosted_load") return this.#hostedLoadRead(read, events);
    if (read.kind !== "replay") return;
    const d = this.#downs.get(read.conn);
    const m = this.#mirrors.get(read.session);
    const sub = d?.subs.get(read.session);
    if (d && m?.tl && sub) sub.catchUp.eventsRead(this.#mirrorCatchUpIo(d, sub, m, read.id), request, events);
  }

  #readFailed(request: string, reason: string): void {
    const read = this.#reads.get(request);
    if (!read) return;
    this.#reads.delete(request);
    switch (read.kind) {
      case "restore": {
        const up = this.#ups.get(read.host);
        if (up && !up.link && !up.removed) this.#connect(up);
        return;
      }
      case "load": {
        const m = this.#mirrors.get(read.session);
        if (m?.phase !== "loading") return;
        this.#error("mirror_unreadable", `the mirror of ${m.id} could not be read: ${reason}`, { session: m.id });
        return this.#loadDone(m);
      }
      case "probe":
        return this.#probed(read, undefined);
      case "hosted_head":
        return this.#hostedHeadFailed(read.session, reason);
      case "hosted_load":
        return this.#hostedLoadFailed(read.session, reason);
      case "node":
        return this.#nodeReadFailed(read, request, reason);
      default: {
        const d = this.#downs.get(read.conn);
        if (!d) return;
        const sub = d.subs.get(read.session);
        if (sub?.catchUp.failed(request)) d.subs.delete(read.session);
        this.#send(d, failure(read.id, abpError("store_failed", reason, { retryable: true }).object), read.session);
      }
    }
  }

  /**
   * A mirror write failed. Its clients start over; the mirror stops
   * following the session and, after a wait that doubles each time, starts
   * over from a new snapshot (after reading where the store really ends).
   * One incident counts once (the writes queued with the failed one fail
   * too); after `mirrorRetries` incidents in a row it stops mirroring the
   * session until the aggregator restarts, and says so.
   */
  #storeFailed(session: string, output: string, reason: string): void {
    const m = this.#mirrors.get(session);
    if (!m) return this.#error("mirror_store_failed", `${output} of ${session}: ${reason}`, { session });
    if (m.broken || m.retryAtMs !== undefined) return;
    if (this.#nowMs - m.lastFailureMs > MIRROR_FAILURES_FORGOTTEN_MS) m.failures = 0;
    m.failures++;
    m.lastFailureMs = this.#nowMs;
    for (const d of this.#downs.values()) {
      const sub = d.subs.get(session);
      if (sub?.via === "mirror") this.#resetSub(d, sub, "gap");
    }
    const up = this.#ups.get(m.host);
    if (up && (m.phase === "subscribing" || m.phase === "replaying" || (m.phase === "loading" && m.headOnly))) this.#doneSubscribing(up);
    if (m.phase !== "loading" || m.headOnly) m.phase = "idle";
    m.headOnly = false;
    const retries = this.#options.mirrorRetries ?? 5;
    if (m.failures > retries) {
      m.broken = true;
      return this.#error("mirror_stopped", `the mirror of ${session} stopped after ${m.failures} store failures in a row (last: ${output}: ${reason}); it starts again when the aggregator restarts`, {
        session,
      });
    }
    const wait = Math.min(MIRROR_RETRY_MIN_MS * 2 ** (m.failures - 1), MIRROR_RETRY_MAX_MS);
    m.retryAtMs = this.#nowMs + wait;
    m.restart = true;
    this.#error("mirror_store_failed", `${output} of ${session}: ${reason}; starting over from a new snapshot in ${wait} ms (${m.failures} of ${retries})`, { session });
  }

  // ------------------------------------------------------------------ the mirror: its clients

  /** A client whose leg went away is held by the mirror: what it missed of the mirror's events follows. */
  #mirrorTakeOver(d: Down, sub: DownSub, m: MirrorSession): void {
    const tl = m.tl!;
    const cursor = sub.cursor!;
    if (cursor.epoch !== tl.epoch || cursor.seq < m.replayFrom) return this.#resetSub(d, sub, "gap");
    if (cursor.seq >= tl.seq) return;
    const missed = tl.recent.filter((e) => e.seq > cursor.seq);
    if (missed[0]?.seq !== cursor.seq + 1) return this.#resetSub(d, sub, "gap");
    for (const envelope of missed) this.#feed(d, sub, envelope, tl.known(envelope));
  }

  /** Passes an event to a client the mirror holds; a client that cannot continue gets a reset. `shared` is the frame already encoded, for a fan-out to several subscribers. */
  #feed(d: Down, sub: DownSub, envelope: EventEnvelope, known: KnownEvent | undefined, shared?: Uint8Array): void {
    const cursor = sub.cursor;
    if (!cursor || cursor.epoch !== envelope.epoch) return this.#resetSub(d, sub, "epoch_changed");
    if (envelope.seq <= cursor.seq) return;
    if (envelope.seq !== cursor.seq + 1) return this.#resetSub(d, sub, "gap");
    const event = filterEvent(envelope.event, known, sub.filter);
    const bytes = event === envelope.event && shared !== undefined ? shared : encodeRpc(notification(EVENT_METHOD, { ...envelope, event } as unknown as JsonObject));
    this.#sendBytes(d, bytes, envelope.session, true);
    sub.cursor = { epoch: envelope.epoch, seq: envelope.seq };
  }

  /** Tells a client to start the session over, and forgets its subscription. */
  #resetSub(d: Down, sub: DownSub, reason: ResetReason): void {
    d.subs.delete(sub.session);
    const epoch = this.#mirrors.get(sub.session)?.tl?.epoch ?? sub.cursor?.epoch;
    if (epoch === undefined || epoch < 1) return;
    this.#send(d, notification("session/reset", { session: sub.session, epoch, reason }), sub.session);
  }

  // ------------------------------------------------------------------ hosted upstreams: the store link

  /** Asks the product for a hosted upstream's store link; its bridge's side opens it with `store/open`. */
  #connectStore(up: Up): void {
    const link = `L${this.#nextLink++}`;
    up.store = { ...this.#linkState(), link, frames: new FrameDecoder(this.#maxPayload), open: false };
    up.storeRetryAtMs = undefined;
    this.#links.set(link, { kind: "store", up });
    this.#out.push({ type: "link_open", link, host: up.host, kind: "store" });
  }

  /**
   * The store link is gone. What its bridge asked and was not done yet is
   * dropped (it ships again on the next link, and what was stored meanwhile
   * is acknowledged then); the aggregator asks for a new link after a wait.
   */
  #storeLost(up: Up, reason: string, closed: boolean): void {
    const sl = up.store;
    if (!sl) return;
    this.#links.delete(sl.link);
    if (!closed) this.#out.push({ type: "link_close", link: sl.link, reason });
    up.store = undefined;
    for (const m of up.sessions.values()) {
      const h = m.hosted;
      if (!h) continue;
      if (h.parts?.link === sl.link) h.parts = undefined;
      for (let i = h.ops.length - 1; i >= 0; i--) {
        const op = h.ops[i]!;
        if ((op.kind !== "ship" && op.kind !== "read") || op.link !== sl.link) continue;
        h.ops.splice(i, 1);
        up.unfinished.delete(op.seq);
      }
    }
    for (let i = up.summaryReads.length - 1; i >= 0; i--) if (up.summaryReads[i]!.link === sl.link) up.summaryReads.splice(i, 1);
    if (up.removed) return;
    up.storeRetryAtMs = this.#nowMs + up.storeBackoffMs;
    up.storeBackoffMs = Math.min(up.storeBackoffMs * 2, this.#options.reconnectMaxMs ?? 30_000);
  }

  #storeSend(up: Up, sl: StoreLink, message: Message): void {
    if (up.store !== sl) return;
    this.#linkSend(sl, message);
  }

  #storeBytes(up: Up, bytes: Uint8Array): void {
    const sl = up.store;
    if (!sl) return;
    sl.lastRxMs = this.#nowMs;
    const { frames, error } = sl.frames.push(bytes);
    for (const frame of frames) {
      if (frame.kind !== FrameKind.Rpc) continue;
      const message = linkMessage(sl, frame.payload);
      if (message?.kind !== "request") continue;
      try {
        this.#storeRequest(up, sl, message.id, message.method, message.params as JsonValue | undefined);
      } catch (error) {
        if (!(error instanceof RpcError)) throw error;
        this.#storeSend(up, sl, failure(message.id, error.object));
      }
      if (up.store !== sl) return;
    }
    if (error) this.#storeLost(up, `broken stream: ${error.kind}`, false);
  }

  /** A request of the hosted bridge's side; an error it throws is the answer. */
  #storeRequest(up: Up, sl: StoreLink, id: RequestId, method: string, params: JsonValue | undefined): void {
    if (method === "ping") return this.#storeSend(up, sl, success(id, {}));
    if (method === "store/open") {
      const p = StoreOpenParamsSchema.safeParse(params);
      if (!p.success) throw invalidParams(`bad store/open: ${p.error.message}`);
      const version = p.data.protocol_versions.find((v) => this.#versions.includes(v));
      const refuse = (error: RpcError, why: string) => {
        this.#storeSend(up, sl, failure(id, error.object));
        this.#error("incompatible_host", `${up.id}: ${why}`, { link: sl.link });
        this.#storeLost(up, why, false);
      };
      if (p.data.host !== undefined && p.data.host !== up.id) return refuse(invalidParams(`this store link is for host ${up.id}`), `the store link is for ${up.id}, not ${p.data.host}`);
      if (version === undefined) return refuse(abpError("unsupported_version", "no common protocol version", { supported: [...this.#versions] }), "no common protocol version on the store link");
      sl.open = true;
      up.storeBackoffMs = this.#options.reconnectMinMs ?? 1_000;
      return this.#storeSend(up, sl, success(id, { protocol_version: version }));
    }
    if (!sl.open) throw abpError("not_initialized", "the store link was not opened with store/open");
    if (method === "store/ship") {
      const record = ShippedRecordSchema.safeParse(isJsonObject(params) ? params.record : undefined);
      if (!record.success) throw invalidParams(`bad store/ship: ${record.error.message}`);
      return this.#storeShip(up, sl, id, record.data);
    }
    if (method === "store/read") {
      const read = StoreReadSchema.safeParse(params);
      if (!read.success) throw invalidParams(`bad store/read: ${read.error.message}`);
      const seq = ++up.opSeq;
      if (read.data.kind === "summaries") {
        up.summaryReads.push({ seq, link: sl.link, id, read: read.data });
        return this.#runSummaryReads(up);
      }
      if (up.forgotten.has(read.data.session)) throw abpError("unknown_session", "the session was deleted");
      const m = this.#hostedSession(up, read.data.session);
      m.hosted!.ops.push({ kind: "read", seq, link: sl.link, id, read: read.data });
      return this.#hostedNext(up, m);
    }
    throw new RpcError(AbpErrorCode.MethodNotFound, `unknown method ${method}`, { name: "method_not_found" });
  }

  /** A record the hosted bridge shipped: queued for its session, stored in order (the parts of a batch together). */
  #storeShip(up: Up, sl: StoreLink, id: RequestId, record: ReturnType<typeof ShippedRecordSchema.parse>): void {
    const owner = this.#sessionHost.get(record.session);
    if (owner !== undefined && owner !== up.id) throw invalidParams(`session ${record.session} belongs to host ${owner}`);
    // Deleted: acknowledged, never stored again.
    if (up.forgotten.has(record.session)) return this.#storeSend(up, sl, success(id, {}));
    this.#sessionHost.set(record.session, up.id);
    const m = this.#hostedSession(up, record.session);
    const h = m.hosted!;
    if (h.parts && h.parts.link !== sl.link) h.parts = undefined;
    const parts = h.parts ?? { link: sl.link, ids: [], records: [] };
    parts.ids.push(id);
    parts.records.push(record);
    if (record.more) {
      h.parts = parts;
      return;
    }
    h.parts = undefined;
    const seq = ++up.opSeq;
    up.unfinished.add(seq);
    h.ops.push({ kind: "ship", seq, link: sl.link, ids: parts.ids, records: parts.records });
    this.#hostedNext(up, m);
  }

  /** Summary reads whose shipped records before them are all stored. */
  #runSummaryReads(up: Up): void {
    let first = Number.POSITIVE_INFINITY;
    for (const seq of up.unfinished) first = Math.min(first, seq);
    while (up.summaryReads.length > 0 && up.summaryReads[0]!.seq < first) {
      const r = up.summaryReads.shift()!;
      const request = this.#nextRead();
      this.#reads.set(request, { kind: "node", host: up.id, link: r.link, id: r.id });
      this.#out.push({ type: "hosted_read", request, read: r.read });
    }
  }

  // ------------------------------------------------------------------ hosted upstreams: storing in order

  /**
   * The upstream deleted a hosted session. What it shipped for it and is
   * not stored is acknowledged and dropped (the session is gone, and the
   * machine should not keep it), reads of it fail, clients waiting for its
   * timeline are answered; records shipped for it later are acknowledged and
   * dropped too. A write under way finishes, and is acknowledged then.
   */
  #hostedForget(up: Up, m: MirrorSession): void {
    const h = m.hosted!;
    h.forgotten = true;
    h.parts = undefined;
    h.pendingMeta = undefined;
    h.metaInFlight = undefined;
    h.metaDeferred = false;
    h.metaRetryAtMs = undefined;
    h.metaFailures = 0;
    this.#wakeMetaWaiters(h);
    for (const op of h.ops.splice(0)) this.#hostedDrop(up, m, op);
    if (m.phase === "loading") {
      m.phase = "new";
      m.tl = undefined;
      for (const then of m.waiting.splice(0)) then();
    }
    if (h.busy?.op.kind === "load") h.busy = undefined;
    this.#runSummaryReads(up);
  }

  /** An op of a session that is gone: a ship is acknowledged without being stored, a read or offline meta call fails. */
  #hostedDrop(up: Up, m: MirrorSession, op: HostedOp): void {
    up.unfinished.delete(op.seq);
    if (op.kind === "ship") return this.#shipAcked(up, op);
    if (op.kind === "read" && up.store?.link === op.link) return this.#storeSend(up, up.store, failure(op.id, abpError("unknown_session", "the session was deleted").object));
    if (op.kind === "meta") this.#finishMetaOp(m, op, abpError("unknown_session", "the session was deleted"));
  }

  /** The aggregator's record of a hosted session (created when first named). */
  #hostedSession(up: Up, session: string): MirrorSession {
    const known = up.sessions.get(session);
    if (known?.hosted) return known;
    const m = new MirrorSession(session, up.id, new HostedState());
    up.sessions.set(session, m);
    this.#mirrors.set(session, m);
    return m;
  }

  /** Carries out a hosted session's next op, once its head is known; ops a session has already are acknowledged at once. */
  #hostedNext(up: Up, m: MirrorSession): void {
    const h = m.hosted!;
    for (;;) {
      if (h.busy || h.headLoading || h.retryAtMs !== undefined || h.forgotten) return;
      if (h.head === undefined) {
        h.headLoading = true;
        const request = this.#nextRead();
        this.#reads.set(request, { kind: "hosted_head", session: m.id });
        this.#out.push({ type: "hosted_head", session: m.id, request });
        return;
      }
      const op = h.ops.shift();
      if (!op) return;
      switch (op.kind) {
        case "ship": {
          // Stored before (an acknowledgement that was lost, a restart on either side): acknowledged again, not stored twice.
          if (op.records.at(-1)!.n <= h.shipped) {
            this.#shipAcked(up, op);
            up.unfinished.delete(op.seq);
            this.#runSummaryReads(up);
            continue;
          }
          let writes = writesToStore(op.records, h.head);
          if (h.pendingMeta) {
            const meta = h.pendingMeta;
            writes = writes.map((w) => (w.type === "put_summary" ? { ...w, summary: applyPendingMetaToSummary(w.summary, meta) } : w));
          }
          const request = this.#nextRead();
          h.busy = { op, request, writes };
          this.#hostedBusy.set(request, m);
          this.#out.push({ type: "hosted_write", session: m.id, request, writes });
          return;
        }
        case "read": {
          const request = this.#nextRead();
          h.busy = { op, request };
          this.#hostedBusy.set(request, m);
          this.#reads.set(request, { kind: "node", host: up.id, link: op.link, id: op.id, session: m.id });
          this.#out.push({ type: "hosted_read", session: m.id, request, read: op.read });
          return;
        }
        case "load":
          h.busy = { op, request: "" };
          return this.#hostedLoad(up, m);
        case "meta": {
          const baseSummary = up.copy.get(m.id);
          const baseSession = m.tl && m.tl.seq > 0 ? m.tl.session : undefined;
          const baseArchivedAt = baseSession ? baseSession.archived_at : baseSummary?.archived_at;
          const nextMeta = mergePendingMeta(h.pendingMeta, h.metaRev, op.params, baseArchivedAt, op.at);
          const writes: ShippedWrite[] = [];
          if (baseSummary) writes.push({ type: "put_summary", summary: this.#summaryWithPendingMeta(baseSummary, baseSession, nextMeta) });
          writes.push({ type: "store_cursor", session: m.id, path: PENDING_META_CURSOR, cursor: { offset: nextMeta.rev, ident: JSON.stringify(nextMeta) } });
          const request = this.#nextRead();
          h.busy = { op, request, writes, nextMeta };
          this.#hostedBusy.set(request, m);
          this.#out.push({ type: "hosted_write", session: m.id, request, writes });
          return;
        }
        case "clear_meta": {
          if (!h.pendingMeta || h.pendingMeta.rev !== op.rev) continue;
          const writes: ShippedWrite[] = [{ type: "store_cursor", session: m.id, path: PENDING_META_CURSOR, cursor: { offset: Math.max(h.metaRev, op.rev) } }];
          const request = this.#nextRead();
          h.busy = { op, request, writes };
          this.#hostedBusy.set(request, m);
          this.#out.push({ type: "hosted_write", session: m.id, request, writes });
          return;
        }
        case "check_meta": {
          if (h.pendingMeta && up.status === "connected") this.#hostedPushMeta(up, m);
          else if (!h.pendingMeta) this.#wakeMetaWaiters(h);
          continue;
        }
      }
    }
  }

  /** An op is done: the next one. */
  #hostedDone(up: Up, m: MirrorSession, op: HostedOp): void {
    const h = m.hosted!;
    h.busy = undefined;
    up.unfinished.delete(op.seq);
    this.#runSummaryReads(up);
    this.#hostedNext(up, m);
  }

  /** Acknowledges a stored batch: every request that carried a part of it, on the link they came on. */
  #shipAcked(up: Up, op: Extract<HostedOp, { kind: "ship" }>): void {
    const sl = up.store;
    if (!sl || sl.link !== op.link) return;
    for (const id of op.ids) this.#storeSend(up, sl, success(id, {}));
  }

  #hostedHeadRead(request: string, head: SessionHead): void {
    const read = this.#reads.get(request);
    if (read?.kind !== "hosted_head") return;
    this.#reads.delete(request);
    const m = this.#mirrors.get(read.session);
    const up = m && this.#ups.get(m.host);
    if (!m?.hosted || !up) return;
    m.hosted.headLoading = false;
    m.hosted.head = head;
    m.hosted.shipped = shippedOf(head);
    m.hosted.pendingMeta = pendingMetaOf(head);
    m.hosted.metaRev = Math.max(m.hosted.metaRev, pendingMetaRevOf(head));
    this.#hostedNext(up, m);
  }

  #hostedHeadFailed(session: string, reason: string): void {
    const m = this.#mirrors.get(session);
    if (!m?.hosted) return;
    m.hosted.headLoading = false;
    this.#hostedRetry(m, `reading where ${session} ends: ${reason}`);
  }

  /** A store failure of a hosted session: reported, and tried again after a wait that doubles each time, its head read again first. */
  #hostedRetry(m: MirrorSession, what: string): void {
    const h = m.hosted!;
    h.failures++;
    h.head = undefined;
    const wait = Math.min(MIRROR_RETRY_MIN_MS * 2 ** (h.failures - 1), MIRROR_RETRY_MAX_MS);
    h.retryAtMs = this.#nowMs + wait;
    this.#error("hosted_store_failed", `${what}; trying again in ${wait} ms`, { session: m.id });
  }

  #hostedWritten(session: string, request: string): void {
    const m = this.#hostedBusy.get(request) ?? this.#mirrors.get(session);
    this.#hostedBusy.delete(request);
    const h = m?.hosted;
    const up = m && this.#ups.get(m.host);
    if (!m || !h || !up || h.busy?.request !== request) return;
    const { op, writes, nextMeta } = h.busy;
    if (op.kind === "ship") {
      if (h.forgotten) {
        this.#shipAcked(up, op);
        return this.#hostedDone(up, m, op);
      }
      const before = h.head!;
      h.head = writes!.reduce(headAfter, before);
      h.shipped = op.records.at(-1)!.n;
      h.failures = 0;
      this.#shipAcked(up, op);
      this.#hostedApplied(up, m, before, writes!);
      if (h.pendingMeta && h.metaDeferred && up.status === "connected") {
        h.metaDeferred = false;
        this.#hostedPushMeta(up, m);
      }
      return this.#hostedDone(up, m, op);
    }
    if (op.kind === "meta") {
      if (h.forgotten) {
        this.#finishMetaOp(m, op, abpError("unknown_session", "the session was deleted"));
        return this.#hostedDone(up, m, op);
      }
      const before = h.head!;
      h.head = writes!.reduce(headAfter, before);
      h.failures = 0;
      h.pendingMeta = nextMeta!;
      h.metaRev = Math.max(h.metaRev, nextMeta!.rev);
      h.metaDeferred = false;
      h.metaRetryAtMs = undefined;
      h.metaFailures = 0;
      this.#hostedApplied(up, m, before, writes!);
      for (const d of this.#downs.values()) {
        const sub = d.subs.get(m.id);
        if (sub?.via === "mirror") this.#resetSub(d, sub, "gap");
      }
      this.#finishMetaOp(m, op, undefined);
      if (up.status === "connected") this.#hostedPushMeta(up, m);
      return this.#hostedDone(up, m, op);
    }
    if (op.kind === "clear_meta") {
      if (!h.forgotten && h.head) h.head = writes!.reduce(headAfter, h.head);
      h.failures = 0;
      if (h.pendingMeta?.rev === op.rev) {
        h.pendingMeta = undefined;
        h.metaDeferred = false;
        h.metaFailures = 0;
        h.metaRetryAtMs = undefined;
        this.#wakeMetaWaiters(h);
      }
      return this.#hostedDone(up, m, op);
    }
  }

  #hostedWriteFailed(session: string, request: string, reason: string): void {
    const m = this.#hostedBusy.get(request) ?? this.#mirrors.get(session);
    this.#hostedBusy.delete(request);
    const h = m?.hosted;
    if (!m || !h || h.busy?.request !== request) return;
    const op = h.busy.op;
    const up = this.#ups.get(m.host);
    if (h.forgotten) {
      if (!up) return;
      this.#hostedDrop(up, m, op);
      return this.#hostedDone(up, m, op);
    }
    if (op.kind === "meta") {
      h.head = undefined;
      this.#finishMetaOp(m, op, abpError("store_failed", reason, { retryable: true }), true);
      if (up) return this.#hostedDone(up, m, op);
      h.busy = undefined;
      return;
    }
    h.ops.unshift(op);
    h.busy = undefined;
    this.#hostedRetry(m, `storing what ${m.host} shipped for ${session}: ${reason}`);
  }

  /** What a stored batch changes for clients: the list (its summary), and the session's timeline and subscribers when it is loaded. */
  #hostedApplied(up: Up, m: MirrorSession, before: SessionHead, writes: readonly ShippedWrite[]): void {
    const upsert: SessionSummary[] = [];
    let decoder = before.decoder;
    for (const w of writes) {
      if (w.type === "put_summary") {
        // Offline edits can reach the store before the host ships its first summary.
        if (!up.copy.has(w.summary.id) && m.hosted!.pendingMeta) this.#hostedPushMeta(up, m);
        up.copy.set(w.summary.id, w.summary);
        this.#sessionHost.set(w.summary.id, up.id);
        upsert.push(this.#shown(up, w.summary));
        continue;
      }
      if (w.type === "begin_epoch") {
        const reason: ResetReason = decoder !== undefined && decoder !== w.decoder ? "epoch_changed" : "rewound";
        decoder = w.decoder;
        const tl = m.tl;
        if (m.phase !== "live" || !tl || w.epoch <= tl.epoch) continue;
        tl.beginEpoch(w.epoch);
        m.lostSeq = undefined;
        m.turnPos.clear();
        for (const d of this.#downs.values()) {
          const sub = d.subs.get(m.id);
          // A pending subscription detects the new epoch when its store read returns and answers with a fresh snapshot.
          if (sub?.via === "mirror" && !sub.catchUp.waiting) this.#resetSub(d, sub, reason);
        }
        continue;
      }
      if (w.type !== "store_event") continue;
      const tl = m.tl;
      const envelope = w.envelope;
      if (m.phase !== "live" || !tl || envelope.epoch !== tl.epoch || envelope.seq <= tl.seq) continue;
      // The bridge lost the events in between: replays from before them give a snapshot.
      if (envelope.seq > tl.seq + 1) m.lostSeq = envelope.seq - 1;
      tl.replay(envelope);
      const known = tl.known(envelope);
      if (known && (known.type === "turn_started" || known.type === "turn_updated")) m.noteTurns([known.turn]);
      let shared: Uint8Array | undefined;
      for (const d of this.#downs.values()) {
        const sub = d.subs.get(m.id);
        if (sub?.via !== "mirror" || sub.catchUp.waiting) continue;
        if (sub.filter === undefined) shared ??= encodeRpc(notification(EVENT_METHOD, envelope as unknown as JsonObject));
        this.#feed(d, sub, envelope, known, shared);
      }
    }
    if (upsert.length > 0) this.#listChanged({ upsert });
  }

  // ------------------------------------------------------------------ hosted upstreams: what the bridge reads back

  #nodeReadDone(request: string, result: StoreReadResult): void {
    const read = this.#reads.get(request);
    if (read?.kind !== "node") return;
    this.#reads.delete(request);
    const up = this.#ups.get(read.host);
    if (up?.store && up.store.link === read.link) {
      // An answer the other end cannot take would break the link, and the same read would break the next one.
      const answer = encodeRpc(success(read.id, this.#readResult(result)));
      const bytes = answer.length - HEADER_LEN;
      if (bytes <= this.#maxPayload) this.#linkSend(up.store, answer);
      else this.#storeSend(up, up.store, failure(read.id, abpError("store_failed", `the answer takes ${bytes} bytes, more than a frame holds (${this.#maxPayload})`).object));
    }
    this.#nodeReadEnded(read, request);
  }

  #nodeReadFailed(read: Extract<Read, { kind: "node" }>, request: string, reason: string): void {
    const up = this.#ups.get(read.host);
    if (up?.store && up.store.link === read.link) this.#storeSend(up, up.store, failure(read.id, abpError("store_failed", reason, { retryable: true }).object));
    this.#nodeReadEnded(read, request);
  }

  #nodeReadEnded(read: Extract<Read, { kind: "node" }>, request: string): void {
    if (read.session === undefined) return;
    const m = this.#hostedBusy.get(request) ?? this.#mirrors.get(read.session);
    this.#hostedBusy.delete(request);
    const up = m && this.#ups.get(m.host);
    if (m?.hosted?.busy?.op.kind === "read" && up) this.#hostedDone(up, m, m.hosted.busy.op);
  }

  /**
   * A read's answer as it goes on the link. A list cut short to fit a frame
   * says so (`more`); a page of turns keeps its newest whole turns, at least
   * one, and says there are older ones.
   */
  #readResult(result: StoreReadResult): JsonValue {
    const budget = Math.floor(this.#maxPayload / 2);
    const cut = <T>(list: readonly T[], encode: (x: T) => JsonValue): { list: JsonValue[]; more: boolean } => {
      const out: JsonValue[] = [];
      let bytes = 0;
      for (const x of list) {
        const json = encode(x);
        bytes += jsonBytes(json) + 1;
        if (out.length > 0 && bytes > budget) return { list: out, more: true };
        out.push(json);
      }
      return { list: out, more: false };
    };
    if (result.kind === "turns" && jsonBytes(result.page) > budget) {
      const { page } = result;
      const kept = new Set(fitPage(page, budget).turns.map((t) => t.id));
      const newest: TurnPage = {
        turns: page.turns.filter((t) => kept.has(t.id)),
        items: page.items.filter((i) => kept.has(i.turn)),
        interactions: page.interactions.filter((i) => kept.has(i.turn)),
        has_more_before: page.has_more_before || kept.size < page.turns.length,
      };
      return StoreReadResultSchema.encode({ kind: "turns", page: newest }) as unknown as JsonObject;
    }
    const encoded = StoreReadResultSchema.encode(result) as unknown as JsonObject;
    switch (result.kind) {
      case "raw":
      case "events":
      case "term": {
        const key = result.kind === "raw" ? "records" : result.kind === "events" ? "events" : "entries";
        const { list, more } = cut(encoded[key] as JsonValue[], (x) => x);
        return { kind: result.kind, [key]: list, ...(more ? { more: true } : {}) };
      }
      default:
        return encoded;
    }
  }

  // ------------------------------------------------------------------ hosted upstreams: serving clients

  /** A session method on a hosted session: reads from the store, whether the upstream is there or not; the rest to the upstream. */
  #hostedMethod(d: Down, id: RequestId, method: string, up: Up, session: string, p: Record<string, unknown>, raw: JsonObject): void {
    const m = this.#hostedSession(up, session);
    if (MIRROR_READS.has(method)) return this.#fromHosted(d, id, method, up, m, p, raw);
    if (method === "session/unsubscribe") {
      d.subs.delete(session);
      this.#detachChannel(d, up, session);
      this.#hostedWatch(up, m);
      return this.#reply(d, id, {});
    }
    if (up.status !== "connected") {
      if (method === "terminal/detach") {
        this.#voidChannel(d, session);
        return this.#reply(d, id, {});
      }
      if (method === "session/set_meta") return this.#hostedSetMetaOffline(d, id, up, m, p);
      throw unreachable(up.id);
    }
    if (method === "session/set_meta") return this.#hostedSetMetaOnline(d, id, up, m, p, raw);
    if (method === "terminal/detach") this.#voidChannel(d, session);
    this.#forward(d, up, id, method, session, raw);
  }

  /** Drops a client's channel of a session, detaching it upstream too when its leg is there. */
  #detachChannel(d: Down, up: Up, session: string): void {
    const channel = d.channelOf.get(session);
    const chan = channel === undefined ? undefined : d.channels.get(channel);
    const leg = d.legs.get(up.id);
    if (chan?.up !== undefined && leg && chan.link === leg.link) {
      const lid = leg.nextId++;
      leg.pending.set(lid, { kind: "quiet" });
      this.#legSendBytes(leg, encodeRpc(rpcRequest(lid, "terminal/detach", { session })));
    }
    this.#voidChannel(d, session);
  }

  /** Runs `then` once the hosted session's timeline was read back from the store (after what was shipped before). */
  #withHosted(up: Up, m: MirrorSession, then: () => void): void {
    if (m.phase === "live") return then();
    m.waiting.push(then);
    if (m.phase === "loading") return;
    m.phase = "loading";
    m.hosted!.ops.push({ kind: "load", seq: ++up.opSeq });
    this.#hostedNext(up, m);
  }

  #fromHosted(d: Down, id: RequestId, method: string, up: Up, m: MirrorSession, p: Record<string, unknown>, raw: JsonObject): void {
    this.#withHosted(up, m, () => {
      try {
        if (!this.#downs.has(d.conn)) return;
        if (m.phase !== "live" || !m.tl) throw abpError("store_failed", "the session's store cannot be read now", { retryable: true });
        if (method === "session/subscribe") return this.#hostedSubscribe(d, id, up, m, p);
        if (method === "session/history") return this.#mirrorHistoryDown(d, id, m, p);
        if (method === "item/content") return this.#mirrorContentDown(d, id, up, m, p, raw);
        return this.#mirrorTurnDown(d, id, m, p);
      } catch (error) {
        if (error instanceof RpcError) return this.#send(d, failure(id, error.object), m.id);
        throw error;
      }
    });
  }

  /**
   * A subscription to a hosted session, answered from the store. Its
   * terminal is the bridge's: with `terminal`, the client's leg attaches
   * first, and the answer names the channel; output on it waits until then.
   */
  #hostedSubscribe(d: Down, id: RequestId, up: Up, m: MirrorSession, p: Record<string, unknown>): void {
    if (p.terminal === true && up.status === "connected") {
      const leg = this.#legFor(d, up);
      const lid = leg.nextId++;
      leg.pending.set(lid, { kind: "hosted_attach", downId: id, session: m.id, params: p });
      this.#legSendBytes(leg, encodeRpc(rpcRequest(lid, "terminal/attach", { session: m.id })));
      return;
    }
    this.#mirrorSubscribeDown(d, id, m, p);
    this.#hostedWatch(up, m);
  }

  /** The terminal of a hosted subscription was attached (or not): the subscription is answered from the store. */
  #hostedAttached(d: Down, leg: Leg, pending: Extract<LegPending, { kind: "hosted_attach" }>, result: JsonValue | undefined, error: ErrorObject | undefined): void {
    const m = this.#mirrors.get(pending.session);
    const up = this.#ups.get(leg.host);
    if (!m?.hosted || !up || !this.#downs.has(d.conn)) return;
    let terminal: JsonObject | undefined;
    if (!error && isJsonObject(result)) {
      terminal = this.#mapTerminalInfo(d, leg, pending.session, result);
      const channel = d.channelOf.get(pending.session);
      const chan = channel === undefined ? undefined : d.channels.get(channel);
      if (terminal && chan) {
        chan.held = [];
        chan.heldBytes = 0;
      }
    }
    try {
      if (m.phase !== "live" || !m.tl) throw abpError("store_failed", "the session's store cannot be read now", { retryable: true });
      this.#mirrorSubscribeDown(d, pending.downId, m, pending.params, terminal);
    } catch (e) {
      if (!(e instanceof RpcError)) throw e;
      this.#releaseHeld(d, pending.session);
      return this.#send(d, failure(pending.downId, e.object), m.id);
    }
    this.#hostedWatch(up, m);
  }

  /** The client knows the channel now: the output held for it follows; a picture skipped is drawn again. */
  #releaseHeld(d: Down, session: string): void {
    const channel = d.channelOf.get(session);
    const chan = channel === undefined ? undefined : d.channels.get(channel);
    if (!chan?.held) return;
    const held = chan.held;
    chan.held = undefined;
    chan.heldBytes = 0;
    for (const bytes of held) {
      this.#out.push({ type: "client_send", conn: d.conn, bytes, session });
      d.inflight += bytes.length;
    }
    if (chan.stale && chan.up !== undefined) this.#repicture(d, chan);
  }

  /**
   * Status and streamed text are not stored: while a client of the
   * aggregator follows a hosted session and the upstream is there, the
   * aggregator subscribes to it on its own link for them (its events, which
   * come stored, are not taken from there), and stops when nobody follows.
   */
  #hostedWatch(up: Up, m: MirrorSession): void {
    const h = m.hosted!;
    let followed = false;
    for (const d of this.#downs.values()) if (d.subs.get(m.id)?.via === "mirror") followed = true;
    const wanted = followed && up.status === "connected" && up.link !== undefined;
    if (wanted && !h.watched) {
      h.watched = true;
      this.#ctlRequest(up, { kind: "watch_session", session: m.id }, "session/subscribe", { session: m.id, tail_turns: 0 });
    } else if (!wanted && h.watched) {
      h.watched = false;
      if (up.link) this.#ctlRequest(up, { kind: "quiet" }, "session/unsubscribe", { session: m.id });
    }
  }

  /** The upstream answered the watch: its status as it is now goes to the clients that follow the session. */
  #hostedWatched(up: Up, session: string, result: JsonValue | undefined): void {
    const m = this.#mirrors.get(session);
    if (!m?.hosted || m.host !== up.id || !isJsonObject(result) || !isJsonObject(result.snapshot) || !isJsonObject(result.snapshot.status)) return;
    m.status = result.snapshot.status as unknown as SessionStatus;
    this.#mirrorTransient(m, "session/status", "session.status@1", result.snapshot.status);
  }

  /** A hosted upstream is reachable: its sessions show as they are, clients that took them while it was away start over, and followed ones are watched. */
  #hostedConnected(up: Up): void {
    if (up.overlaid) {
      up.overlaid = false;
      const upsert = [...up.copy.values()];
      if (upsert.length > 0) this.#listChanged({ upsert });
    }
    for (const d of this.#downs.values()) {
      for (const sub of [...d.subs.values()]) if (sub.host === up.id && sub.via === "mirror" && sub.overlaid) this.#resetSub(d, sub, "gap");
    }
    for (const m of up.sessions.values()) if (m.hosted) this.#hostedWatch(up, m);
    for (const sessionId of up.copy.keys()) this.#hostedCheckMeta(up, sessionId);
  }

  // ------------------------------------------------------------------ hosted upstreams: offline session/set_meta

  /** Computes the updated summary for a hosted session after applying `meta` (falling back to the base session on `title: null`). */
  #summaryWithPendingMeta(baseSummary: SessionSummary, baseSession: Session | undefined, meta: PendingMeta): SessionSummary {
    if (!baseSession) return applyPendingMetaToSummary(baseSummary, meta);
    const nextSession = applyPendingMetaToSession(baseSession, meta);
    const out: Record<string, unknown> = { ...baseSummary };
    if (nextSession.title === undefined) delete out.title;
    else out.title = nextSession.title;
    if (nextSession.title_source === undefined) delete out.title_source;
    else out.title_source = nextSession.title_source;
    if (nextSession.archived_at === undefined) delete out.archived_at;
    else out.archived_at = nextSession.archived_at;
    if (nextSession.ext === undefined) delete out.ext;
    else out.ext = nextSession.ext;
    if (nextSession.updated_at > baseSummary.updated_at) out.updated_at = nextSession.updated_at;
    return out as SessionSummary;
  }

  /** `session/set_meta` on a hosted session while its upstream is unreachable: persisted in the hosted store and pushed once it is back. */
  #hostedSetMetaOffline(d: Down, id: RequestId, up: Up, m: MirrorSession, p: Record<string, unknown>): void {
    const h = m.hosted!;
    const ext = p.ext as ExtPatch | undefined;
    if (ext && utf8Encode(JSON.stringify(ext)).length > this.#limits().max_ext_bytes) throw invalidParams("`ext` is larger than max_ext_bytes");
    const params: MetaPatchParams = {
      ...(p.title === undefined ? {} : { title: p.title as string | null }),
      ...(p.archived === undefined ? {} : { archived: p.archived as boolean }),
      ...(ext === undefined ? {} : { ext }),
    };
    const idemKey = typeof p.idempotency_key === "string" ? p.idempotency_key : undefined;
    if (idemKey !== undefined) {
      const fingerprint = canonicalJson({ session: m.id, ...params });
      const existing = h.metaIdem.get(idemKey);
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw abpError("idempotency_mismatch", `key ${idemKey} was used with other parameters`);
        if (!existing.done) return void existing.waiters.push({ conn: d.conn, id });
        return existing.error ? this.#send(d, failure(id, existing.error.object), m.id) : this.#reply(d, id, {});
      }
      h.metaIdem.set(idemKey, { fingerprint, expiresMs: this.#nowMs + 600_000, done: false, waiters: [{ conn: d.conn, id }] });
    }
    const at = timestampFromMillis(this.#nowMs);
    this.#withHosted(up, m, () => {
      try {
        if (!this.#downs.has(d.conn) && idemKey === undefined) return;
        if (m.phase !== "live" || !m.tl) throw abpError("store_failed", "the session's store cannot be read now", { retryable: true });
        if (m.tl.seq > 0) this.#requireSession(m, "session.meta@1");
        if (params.title === undefined && params.archived === undefined && params.ext === undefined) {
          this.#finishMetaOp(m, { kind: "meta", seq: 0, conn: d.conn, id, params, at, ...(idemKey === undefined ? {} : { idemKey }) }, undefined);
          return;
        }
        h.ops.push({ kind: "meta", seq: ++up.opSeq, conn: d.conn, id, params, at, ...(idemKey === undefined ? {} : { idemKey }) });
        this.#hostedNext(up, m);
      } catch (error) {
        if (error instanceof RpcError) {
          const dropIdem = isJsonObject(error.object.data) && error.object.data.retryable === true;
          this.#finishMetaOp(m, { kind: "meta", seq: 0, conn: d.conn, id, params, at, ...(idemKey === undefined ? {} : { idemKey }) }, error, dropIdem);
          return;
        }
        throw error;
      }
    });
  }

  /** `session/set_meta` while the hosted upstream is connected: waits if offline metadata is still reconciling, then forwards. */
  #hostedSetMetaOnline(d: Down, id: RequestId, up: Up, m: MirrorSession, p: Record<string, unknown>, raw: JsonObject): void {
    const h = m.hosted!;
    if (h.head === undefined || (h.pendingMeta !== undefined && !h.metaDeferred)) {
      this.#hostedCheckMeta(up, m.id);
      h.metaWaiters.push(() => {
        if (!this.#downs.has(d.conn)) return;
        if (this.#sessionHost.get(m.id) !== up.id) return this.#send(d, failure(id, abpError("unknown_session", `no session ${m.id}`).object), m.id);
        this.#answering(d, id, () => {
          if (up.status !== "connected") return this.#hostedSetMetaOffline(d, id, up, m, p);
          this.#forward(d, up, id, "session/set_meta", m.id, raw);
        });
      });
      return;
    }
    this.#forward(d, up, id, "session/set_meta", m.id, raw);
  }

  /** Answers a completed or failed offline `session/set_meta` op (and any idempotency waiters). */
  #finishMetaOp(m: MirrorSession, op: Extract<HostedOp, { kind: "meta" }>, error: RpcError | undefined, dropIdem = false): void {
    const h = m.hosted;
    const targets: { readonly conn: string; readonly id: RequestId }[] = [];
    if (op.idemKey !== undefined && h) {
      const entry = h.metaIdem.get(op.idemKey);
      if (entry) {
        targets.push(...entry.waiters.splice(0));
        if (dropIdem) h.metaIdem.delete(op.idemKey);
        else {
          entry.done = true;
          if (error) entry.error = error;
        }
      }
    } else {
      targets.push({ conn: op.conn, id: op.id });
    }
    for (const target of targets) {
      const d = this.#downs.get(target.conn);
      if (!d) continue;
      if (error) this.#send(d, failure(target.id, error.object), m.id);
      else this.#send(d, success(target.id, {}), m.id);
    }
  }

  /** Ensures a reconnected hosted session checks its persisted `abp:pending_meta` cursor and pushes any pending changes. */
  #hostedCheckMeta(up: Up, session: string): void {
    if (up.forgotten.has(session)) return;
    const m = this.#hostedSession(up, session);
    const h = m.hosted!;
    if (h.forgotten) return;
    if (h.head !== undefined) {
      if (h.pendingMeta) this.#hostedPushMeta(up, m);
      else this.#wakeMetaWaiters(h);
      return;
    }
    if (!h.ops.some((op) => op.kind === "check_meta")) {
      h.ops.push({ kind: "check_meta", seq: ++up.opSeq });
    }
    this.#hostedNext(up, m);
  }

  /** Pushes pending offline metadata for `m` to its reconnected upstream bridge over the control link. */
  #hostedPushMeta(up: Up, m: MirrorSession): void {
    const h = m.hosted!;
    if (up.status !== "connected" || !up.link || !h.pendingMeta || h.forgotten || h.metaInFlight !== undefined) return;
    const rev = h.pendingMeta.rev;
    h.metaInFlight = rev;
    h.metaRetryAtMs = undefined;
    this.#ctlRequest(up, { kind: "set_meta", session: m.id, rev }, "session/set_meta", pendingMetaParams(m.id, h.pendingMeta));
  }

  /** The upstream answered our control-link `session/set_meta` reconciliation. */
  #hostedMetaSynced(up: Up, session: string, rev: number, error: ErrorObject | undefined): void {
    const m = this.#mirrors.get(session);
    const h = m?.hosted;
    if (!m || !h || m.host !== up.id || h.metaInFlight !== rev) return;
    h.metaInFlight = undefined;
    if (!error) {
      h.metaFailures = 0;
      h.metaDeferred = false;
      if (h.pendingMeta && h.pendingMeta.rev !== rev) return this.#hostedPushMeta(up, m);
      if (h.pendingMeta?.rev === rev) {
        h.ops.push({ kind: "clear_meta", seq: ++up.opSeq, rev });
        this.#hostedNext(up, m);
      }
      return;
    }
    const name = isJsonObject(error.data) && typeof error.data.name === "string" ? error.data.name : undefined;
    const retryable = isJsonObject(error.data) && error.data.retryable === true;
    if (name === "unknown_session") {
      // The bridge does not have this session open right now (e.g. an exited historical session); keep the hosted change and reconcile if it opens later.
      h.metaDeferred = true;
      this.#wakeMetaWaiters(h);
      return;
    }
    if (retryable || name === "store_failed") {
      h.metaFailures++;
      const wait = Math.min(MIRROR_RETRY_MIN_MS * 2 ** (h.metaFailures - 1), MIRROR_RETRY_MAX_MS);
      h.metaRetryAtMs = this.#nowMs + wait;
      return;
    }
    this.#error("hosted_meta_failed", `reconciling offline metadata for ${session} on ${up.id}: ${error.message}`, { session });
    if (h.pendingMeta?.rev === rev) {
      h.ops.push({ kind: "clear_meta", seq: ++up.opSeq, rev });
      this.#hostedNext(up, m);
    } else {
      this.#wakeMetaWaiters(h);
    }
  }

  #wakeMetaWaiters(h: HostedState): void {
    for (const then of h.metaWaiters.splice(0)) then();
  }

  // ------------------------------------------------------------------ hosted upstreams: a session's timeline

  /** Reads a hosted session's current epoch back from the store into a timeline, page by page from its first event. */
  #hostedLoad(up: Up, m: MirrorSession): void {
    const head = m.hosted!.head!;
    // The first shipment begins epoch 1. At seq 0 the timeline has only the summary until the first event supplies the full session.
    m.tl = new Timeline(sessionOf(m.id, up.copy.get(m.id)), head.epoch || 1, 0, { maxItemText: Number.MAX_SAFE_INTEGER, replayMax: this.#options.replayMax ?? 500, inputRetention: 1000 });
    m.base = 0;
    m.lostSeq = undefined;
    m.turnPos.clear();
    if (head.epoch === 0 || head.event_seq === 0) return this.#hostedLoaded(up, m);
    this.#hostedLoadPage(m, head.epoch, 1, head.event_seq);
  }

  #hostedLoadPage(m: MirrorSession, epoch: number, from: number, last: number): void {
    const to = Math.min(last, from + (this.#options.historyPage ?? 500) - 1);
    const request = this.#nextRead();
    this.#reads.set(request, { kind: "hosted_load", session: m.id, epoch, from, to, last });
    this.#out.push({ type: "read_events", session: m.id, request, epoch, from, to });
  }

  #hostedLoadRead(read: Extract<Read, { kind: "hosted_load" }>, events: readonly EventEnvelope[]): void {
    const m = this.#mirrors.get(read.session);
    const up = m && this.#ups.get(m.host);
    if (!m?.tl || !up || m.phase !== "loading") return;
    const tl = m.tl;
    for (const e of events) {
      if (e.epoch !== read.epoch || e.seq < read.from || e.seq > read.to || e.seq <= tl.seq) continue;
      if (e.seq > tl.seq + 1) m.lostSeq = e.seq - 1;
      tl.replay(e);
      const known = tl.known(e);
      if (known && (known.type === "turn_started" || known.type === "turn_updated")) m.noteTurns([known.turn]);
    }
    if (read.to < read.last) return this.#hostedLoadPage(m, read.epoch, read.to + 1, read.last);
    this.#hostedLoaded(up, m);
  }

  #hostedLoaded(up: Up, m: MirrorSession): void {
    m.phase = "live";
    for (const then of m.waiting.splice(0)) then();
    const busy = m.hosted!.busy;
    if (busy?.op.kind === "load") this.#hostedDone(up, m, busy.op);
  }

  #hostedLoadFailed(session: string, reason: string): void {
    const m = this.#mirrors.get(session);
    const up = m && this.#ups.get(m.host);
    if (!m?.hosted || !up) return;
    this.#error("hosted_store_failed", `reading ${session} back: ${reason}`, { session });
    m.tl = undefined;
    m.phase = "new";
    for (const then of m.waiting.splice(0)) then();
    const busy = m.hosted.busy;
    if (busy?.op.kind === "load") this.#hostedDone(up, m, busy.op);
  }

  /** The product can reach the upstream again: connect now. */
  #retryUpstream(host: string): void {
    const up = this.#ups.get(host);
    if (!up) return this.#error("invalid_input", `no upstream ${host}`);
    if (up.removed) return;
    up.backoffMs = this.#options.reconnectMinMs ?? 1_000;
    up.storeBackoffMs = this.#options.reconnectMinMs ?? 1_000;
    if (!up.link) this.#connect(up);
    else if (up.hosted && !up.store) this.#connectStore(up);
  }

  // ------------------------------------------------------------------ time

  /** A bridge pushing continuously still times out if it hears nothing from us. */
  #ping(target: Up | Leg | StoreLink, intervalMs: number): void {
    if (target.pingId !== undefined || this.#nowMs - target.lastTxMs < intervalMs) return;
    target.pingId = target.nextId++;
    this.#linkSend(target, rpcRequest(target.pingId, "ping", {}));
  }

  #tick(): void {
    const now = this.#nowMs;
    for (const up of [...this.#ups.values()]) {
      if (up.hosted) this.#tickHosted(up);
      if (up.link && now - up.lastRxMs >= this.#pingTimeoutMs) this.#upstreamLost(up, "silent", false);
      if (!up.link && !up.removed && up.retryAtMs !== undefined && now >= up.retryAtMs) this.#connect(up);
      if (up.status === "connected" && !up.resync && up.resyncAtMs !== undefined && now >= up.resyncAtMs) this.#startResync(up);
      if (up.status === "connected") {
        for (const m of up.sessions.values()) {
          if (m.retryAtMs === undefined || now < m.retryAtMs || m.broken) continue;
          m.retryAtMs = undefined;
          up.queue.unshift(m.id);
        }
        this.#pumpMirror(up);
        this.#ping(up, up.pingIntervalMs);
      }
    }
    for (const d of [...this.#downs.values()]) {
      for (const leg of [...d.legs.values()]) {
        if (now - leg.lastRxMs >= this.#pingTimeoutMs) this.#legLost(d, leg, "silent", false);
        else if (leg.state === "ready") this.#ping(leg, leg.pingIntervalMs);
      }
      this.#front.keepAlive(d, now);
    }
  }

  /** A hosted upstream's store link kept alive (or closed when silent, and asked for again), and stores tried again. */
  #tickHosted(up: Up): void {
    const now = this.#nowMs;
    const sl = up.store;
    if (sl) {
      if (now - sl.lastRxMs >= this.#pingTimeoutMs) this.#storeLost(up, "silent", false);
      else if (sl.open) this.#ping(sl, up.pingIntervalMs);
    } else if (!up.removed && up.storeRetryAtMs !== undefined && now >= up.storeRetryAtMs) {
      this.#connectStore(up);
    }
    for (const m of up.sessions.values()) {
      const h = m.hosted;
      if (!h) continue;
      if (h.retryAtMs !== undefined && now >= h.retryAtMs) {
        h.retryAtMs = undefined;
        this.#hostedNext(up, m);
      }
      if (up.status === "connected" && h.pendingMeta && h.metaInFlight === undefined && h.metaRetryAtMs !== undefined && now >= h.metaRetryAtMs) {
        h.metaRetryAtMs = undefined;
        this.#hostedPushMeta(up, m);
      }
      for (const [key, entry] of h.metaIdem) if (entry.expiresMs <= now && entry.done) h.metaIdem.delete(key);
    }
  }

  // ------------------------------------------------------------------ sending

  #send(d: Down, message: Message, session?: string, durable = false): void {
    this.#sendBytes(d, encodeRpc(message), session, durable);
  }

  #sendBytes(d: Down, bytes: Uint8Array, session?: string, durable = false): void {
    if (!this.#downs.has(d.conn)) return;
    d.lastTxMs = this.#nowMs;
    this.#out.push({ type: "client_send", conn: d.conn, bytes, ...(session === undefined ? {} : { session }), ...(durable ? { durable: true } : {}) });
  }

  #reply(d: Down, id: RequestId, result: JsonValue): void {
    this.#send(d, success(id, result));
  }

  #notify(notice: AggregatorNotice): void {
    this.#out.push({ type: "notify", notice });
  }

  #error(code: string, message: string, where: { conn?: string; link?: string; session?: string } = {}): void {
    this.#notify({ kind: "error", code, message, ...where });
  }
}

function isCursor(value: JsonValue | undefined): value is Cursor {
  return isJsonObject(value) && typeof value.epoch === "number" && typeof value.seq === "number";
}

function findLastIndex<T>(list: readonly T[], predicate: (value: T) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) if (predicate(list[i]!)) return i;
  return -1;
}

/** A session object to read a hosted session's events onto: what its summary says (the epoch's first event replaces it whole). */
function sessionOf(id: string, summary: SessionSummary | undefined): Session {
  const at = summary?.created_at ?? "1970-01-01T00:00:00.000Z";
  return {
    id,
    ...(summary?.host ? { host: summary.host } : {}),
    agent: summary?.agent ?? { id: "unknown", name: "unknown", support: "untested" },
    source: summary?.source ?? "terminal",
    ...(summary?.workspace ? { workspace: summary.workspace } : {}),
    ...(summary?.title === undefined ? {} : { title: summary.title }),
    ...(summary?.title_source === undefined ? {} : { title_source: summary.title_source }),
    state: summary?.state ?? { presence: "unknown", activity: "unknown", since: at, fresh: false },
    capabilities: {},
    created_at: at,
    updated_at: summary?.updated_at ?? at,
    last_activity_at: summary?.last_activity_at ?? at,
    ...(summary?.close && { close: summary.close }),
    ...(summary?.exit && { exit: summary.exit }),
    ...(summary?.archived_at === undefined ? {} : { archived_at: summary.archived_at }),
    ...(summary?.ext ? { ext: summary.ext } : {}),
  } as Session;
}
