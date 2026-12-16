/**
 * What goes into and comes out of the {@link AggregatorEngine}. These types
 * stay in TypeScript (nothing records them across languages); the store
 * outputs of a mirror are the bridge's own (`BridgeOutput`), so the product
 * carries them out with the same `Store`.
 */
import type { BridgeOutput, ContentDecoder, SessionHead, ShippedWrite, StoreRead, StoreReadResult, SummaryPage, TurnPage } from "@agent-bridge/bridge";
import type { EventEnvelope, Host, HostInfo, JsonValue, RawRecord, ServerInfo } from "@agent-bridge/protocol";

/** Which sessions of an upstream a mirror keeps. Product configuration; it never goes on the wire (`HostInfo.mirror` stays a boolean). */
export interface MirrorScope {
  /** Mirror archived sessions too. Default false. */
  readonly archived?: boolean;
  /** Only sessions with activity (`last_activity_at`) within this many milliseconds of now. Default: whatever their age. */
  readonly activeWithinMs?: number;
  /**
   * Mirror sessions the upstream never opened too: imported ones whose
   * history was never read (no `last_turn`, not running). Default false:
   * such a session is mirrored once the upstream's list shows it active, or
   * once a client subscribes to it through the aggregator.
   */
  readonly unopened?: boolean;
}

/** One upstream bridge the product puts behind the aggregator. */
export interface UpstreamConfig {
  /**
   * The bridge instance as the product knows it. The bridge must report the
   * same `host.id` in its `initialize` result (or none); another id makes it
   * `incompatible`.
   */
  readonly host: Host;
  /** Keep a copy of its sessions in the mirror store: `true` for the default scope (sessions not archived), or a scope. */
  readonly mirror?: boolean | MirrorScope;
  /**
   * Host the bridge's store: the bridge keeps no store of its own but ships
   * its writes from an outbox over a store link (`link_open` with `kind:
   * "store"`), and the aggregator stores them in its own `Store`, raw records
   * and terminal log included. Its sessions are read from that store, while
   * the bridge is connected or not; there is no mirror for it.
   */
  readonly hosted?: boolean;
}

/** Aggregator settings. */
export interface AggregatorOptions {
  /** How the aggregator introduces itself in `initialize`. */
  readonly server: ServerInfo;
  /** The aggregator's own host, if the product gives it one (clients that merge several aggregators). */
  readonly host?: Host;
  /** Protocol versions spoken, preferred first. Default: the current one. */
  readonly protocolVersions?: readonly string[];
  /** Extension methods (`_<ns>/<method>`) the product handles on the aggregator itself, for calls that name no `host` and no `session`. */
  readonly extensions?: readonly string[];
  /**
   * How long a client can be idle before the aggregator pings it. Default 25 000 ms.
   * The aggregator pings each upstream link after this long without sending bytes,
   * or sooner if the bridge advertises a shorter interval.
   */
  readonly pingIntervalMs?: number;
  /** Silence after which a client or an upstream link is closed. Default 60 000. */
  readonly pingTimeoutMs?: number;
  /** Largest frame payload sent or accepted. Default 16 MiB. */
  readonly maxFramePayload?: number;
  /** Limits reported to clients (the upstreams enforce their own). */
  readonly maxInputBytes?: number;
  readonly maxExtBytes?: number;
  /** Terminal bytes in flight to one client above which its terminal output is skipped until it drains; then it gets a new picture. Default 1 MiB. */
  readonly terminalHighWater?: number;
  /** First and longest wait before connecting to an unreachable upstream again (doubling in between). Defaults 1 000 and 30 000. */
  readonly reconnectMinMs?: number;
  readonly reconnectMaxMs?: number;
  /** Mirrored sessions being subscribed for the first time, and history pages being copied, at once per upstream. Default 4. */
  readonly mirrorConcurrency?: number;
  /** Store failures of one mirrored session the mirror retries (each after a longer wait, from a new snapshot) before it stops mirroring it. Default 5. */
  readonly mirrorRetries?: number;
  /** Turns per snapshot a mirror serves by default, and per history page it copies. Defaults 20 and 50. */
  readonly tailTurns?: number;
  readonly mirrorPageTurns?: number;
  /** Turns per `session/history` page a mirror serves by default. Default 20. */
  readonly historyPageTurns?: number;
  /** Most events a mirror replays on a resume; more gives a snapshot. Default 500. */
  readonly replayMax?: number;
  /** Stored events read per store read while a mirror loads a session. Default 500. */
  readonly historyPage?: number;
  /**
   * Recovers an item's original untruncated fields from stored raw records
   * (`item/content` on hosted sessions when the bridge cut a long field).
   * Products build one with `rawContentDecoder(adapters)` from `@agent-bridge/bridge`.
   */
  readonly contentDecoder?: ContentDecoder | undefined;
}

/** One input to the aggregator. Every input carries the product's clock or is an answer to an output. */
export type AggregatorInput =
  | { readonly type: "add_upstream"; readonly upstream: UpstreamConfig; readonly nowMs: number }
  | { readonly type: "remove_upstream"; readonly host: string; readonly nowMs: number }
  | { readonly type: "link_opened"; readonly link: string; readonly nowMs: number }
  | { readonly type: "link_bytes"; readonly link: string; readonly bytes: Uint8Array; readonly nowMs: number }
  | { readonly type: "link_closed"; readonly link: string; readonly reason?: string; readonly nowMs: number }
  | { readonly type: "client_connected"; readonly conn: string; readonly nowMs: number }
  | { readonly type: "client_bytes"; readonly conn: string; readonly bytes: Uint8Array; readonly nowMs: number }
  | { readonly type: "client_closed"; readonly conn: string; readonly nowMs: number }
  | { readonly type: "client_drained"; readonly conn: string; readonly nowMs: number }
  | { readonly type: "summaries_listed"; readonly request: string; readonly page: SummaryPage }
  | { readonly type: "session_loaded"; readonly session: string; readonly head: SessionHead }
  | { readonly type: "events_read"; readonly session: string; readonly request: string; readonly events: readonly EventEnvelope[] }
  | { readonly type: "turns_read"; readonly session: string; readonly request: string; readonly page: TurnPage }
  | { readonly type: "raw_read"; readonly session: string; readonly request: string; readonly records: readonly RawRecord[] }
  | { readonly type: "read_failed"; readonly session?: string; readonly request: string; readonly reason: string }
  | { readonly type: "store_failed"; readonly session: string; readonly output: string; readonly reason: string; readonly nowMs: number }
  | { readonly type: "extension_result"; readonly request: string; readonly result?: JsonValue; readonly error?: JsonValue }
  /** Answer to `hosted_head`. */
  | { readonly type: "hosted_head_read"; readonly session: string; readonly request: string; readonly head: SessionHead }
  /** Answer to `hosted_write`: stored, all of it. */
  | { readonly type: "hosted_written"; readonly session: string; readonly request: string }
  /** Answer to `hosted_write`: not stored (with a store that takes batches, none of it). */
  | { readonly type: "hosted_write_failed"; readonly session: string; readonly request: string; readonly reason: string; readonly nowMs: number }
  /** Answer to `hosted_read`. */
  | { readonly type: "hosted_read_done"; readonly request: string; readonly result: StoreReadResult }
  /** The product can reach an upstream again (its machine dialled in, for example): connect now instead of after the wait. */
  | { readonly type: "retry_upstream"; readonly host: string; readonly nowMs: number }
  | { readonly type: "tick"; readonly nowMs: number };

/** Something the product may want to know. */
export type AggregatorNotice =
  | { readonly kind: "host_changed"; readonly host: HostInfo }
  | {
      readonly kind: "extension";
      /** The upstream it came from. */
      readonly host: string;
      readonly method: string;
      readonly params?: JsonValue;
    }
  | { readonly kind: "error"; readonly code: string; readonly message: string; readonly conn?: string; readonly link?: string; readonly session?: string };

/** The bridge's store outputs a mirror uses: the same `Store` carries them out. */
export type MirrorStoreOutput = Extract<
  BridgeOutput,
  {
    type: "store_event" | "store_turn" | "store_item" | "store_interaction" | "begin_epoch" | "put_summary" | "load_session" | "read_events" | "read_turns" | "read_raw" | "list_summaries";
  }
>;

/** One thing the product must do. Outputs are returned in the order they must happen. */
export type AggregatorOutput =
  | {
      readonly type: "client_send";
      readonly conn: string;
      readonly bytes: Uint8Array;
      /** Session the frame is about. */
      readonly session?: string;
      /** Carries what a mirror stored: send only after the session's earlier store outputs, and not if one failed. */
      readonly durable?: boolean;
    }
  | { readonly type: "client_close"; readonly conn: string; readonly reason: string }
  | {
      readonly type: "link_open";
      /** The aggregator's id of this connection. */
      readonly link: string;
      /** The upstream bridge to connect to. */
      readonly host: Host;
      /** `store`: the store link of a hosted upstream, to its `ShippedStore` rather than to the bridge's client side. */
      readonly kind?: "store";
    }
  | { readonly type: "link_send"; readonly link: string; readonly bytes: Uint8Array }
  | { readonly type: "link_close"; readonly link: string; readonly reason: string }
  | MirrorStoreOutput
  | { readonly type: "mirror_forget"; readonly session: string }
  /** Read where a hosted session's stored streams end; answer with `hosted_head_read` or `read_failed`. */
  | { readonly type: "hosted_head"; readonly session: string; readonly request: string }
  /**
   * Store a hosted session's shipped writes in order, as one batch when the
   * store takes batches (summaries first, with `putSummary`); answer with
   * `hosted_written` or `hosted_write_failed`.
   */
  | { readonly type: "hosted_write"; readonly session: string; readonly request: string; readonly writes: readonly ShippedWrite[] }
  /** A read a hosted bridge asked for; answer with `hosted_read_done` or `read_failed`. */
  | { readonly type: "hosted_read"; readonly session?: string; readonly request: string; readonly read: StoreRead }
  | { readonly type: "extension_call"; readonly request: string; readonly conn: string; readonly method: string; readonly params?: JsonValue }
  | { readonly type: "notify"; readonly notice: AggregatorNotice };
