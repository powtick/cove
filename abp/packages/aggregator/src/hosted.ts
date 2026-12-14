/**
 * What the aggregator keeps of a session whose store it hosts: the records
 * its bridge shipped, stored one at a time in order, each exactly once.
 *
 * The bridge numbers its outbox records (`n`). Each record is stored as one
 * batch together with the cursor `abp:shipped` (its `n`), so the store
 * itself says which records it has: a record at or below it was stored
 * before and is only acknowledged again. Appends the store has already
 * (a record stored in part by a store without `writeBatch`) are left out;
 * overwrites are written again, which changes nothing.
 */
import { headAfter, type RpcError, type SessionHead, type ShippedRecord, type ShippedWrite, type StoreRead } from "@agent-bridge/bridge";
import { EPOCH, type ExtPatch, isJsonObject, type JsonObject, jsonEqual, mergeExt, type Session, type SessionSummary } from "@agent-bridge/protocol";
import type { RequestId } from "@agent-bridge/wire";

/** The cursor that holds the last outbox record stored for a session. Internal to hosted stores. */
export const SHIPPED_CURSOR = "abp:shipped";

/** The cursor that holds offline `session/set_meta` changes pending delivery to a hosted bridge. Internal to hosted stores. */
export const PENDING_META_CURSOR = "abp:pending_meta";

/** Metadata parameters accepted by `session/set_meta` (without `session` and `idempotency_key`). */
export interface MetaPatchParams {
  readonly title?: string | null;
  readonly archived?: boolean;
  readonly ext?: ExtPatch;
}

/** Offline metadata changes kept by the aggregator until the hosted bridge applies them. */
export interface PendingMeta {
  /** Monotonic version incremented on every offline change, so an older push cannot clear a newer change. */
  readonly rev: number;
  /** User-set title, or `null` to clear a user title; absent if unchanged. */
  readonly title?: string | null;
  /** Desired archive mark (`true` = archived, `false` = unarchived); absent if unchanged. */
  readonly archived?: boolean;
  /** Archive timestamp stamped when `archived: true` was first applied offline. */
  readonly archived_at?: string;
  /** Accumulated `ext` namespace patch (`null` removes a namespace); absent if unchanged. */
  readonly ext?: ExtPatch;
  /** Timestamp of the latest offline change. */
  readonly updated_at: string;
}

/** An idempotency entry for offline `session/set_meta` calls on a hosted session. */
export interface MetaIdemEntry {
  readonly fingerprint: string;
  readonly expiresMs: number;
  done: boolean;
  error?: RpcError;
  readonly waiters: { readonly conn: string; readonly id: RequestId }[];
}

/** Something to do for a hosted session, in the order it came. */
export type HostedOp =
  /** Store a batch (one record, or the parts of one), then acknowledge every request that carried a part. */
  | { readonly kind: "ship"; readonly seq: number; readonly link: string; readonly ids: readonly RequestId[]; readonly records: readonly ShippedRecord[] }
  /** Answer a read of the bridge, after what it shipped before it. */
  | { readonly kind: "read"; readonly seq: number; readonly link: string; readonly id: RequestId; readonly read: StoreRead }
  /** Read the session's events back into a timeline, for clients. */
  | { readonly kind: "load"; readonly seq: number }
  /** Apply an offline `session/set_meta` change to the hosted store (summary + `abp:pending_meta` cursor). */
  | { readonly kind: "meta"; readonly seq: number; readonly conn: string; readonly id: RequestId; readonly params: MetaPatchParams; readonly at: string; readonly idemKey?: string }
  /** Clear `abp:pending_meta` once the hosted bridge acknowledged `rev`. */
  | { readonly kind: "clear_meta"; readonly seq: number; readonly rev: number }
  /** Read the session's head after reconnect to discover any persisted `abp:pending_meta`. */
  | { readonly kind: "check_meta"; readonly seq: number };

/** The shipping side of a hosted session. */
export class HostedState {
  /** Where the stored streams end; read once, then kept by the writes. `undefined`: read it (again) first. */
  head: SessionHead | undefined;
  /** The last outbox record stored. */
  shipped = 0;
  /** The head is being read. */
  headLoading = false;
  readonly ops: HostedOp[] = [];
  /** The op under way, and the request of its store output. */
  busy: { readonly op: HostedOp; readonly request: string; readonly writes?: readonly ShippedWrite[]; readonly nextMeta?: PendingMeta } | undefined;
  /** Parts of a batch received so far (records with `more`). */
  parts: { readonly link: string; readonly ids: RequestId[]; readonly records: ShippedRecord[] } | undefined;
  /** Store failures in a row, and when to try again. */
  failures = 0;
  retryAtMs: number | undefined;
  /** Subscribed on the control link for what is not stored (status, streamed text). */
  watched = false;
  /** The upstream deleted the session: what is under way finishes, nothing more is stored. */
  forgotten = false;
  /** Offline metadata changes not yet confirmed by the upstream bridge. */
  pendingMeta: PendingMeta | undefined;
  /** Highest `abp:pending_meta` revision ever persisted for this session (monotonically increasing so idempotency keys never repeat). */
  metaRev = 0;
  /** Revision of `pendingMeta` currently being pushed to the upstream bridge on the control link. */
  metaInFlight: number | undefined;
  /** The upstream answered `unknown_session` when pushing `pendingMeta`; retry if it later ships for this session or reconnects. */
  metaDeferred = false;
  /** Failures pushing `pendingMeta` to a reconnected upstream (e.g. while it is still recording), and when to retry. */
  metaFailures = 0;
  metaRetryAtMs: number | undefined;
  /** Online `session/set_meta` calls waiting for pending offline metadata to reconcile first. */
  readonly metaWaiters: (() => void)[] = [];
  /** Recent offline `session/set_meta` idempotency keys. */
  readonly metaIdem = new Map<string, MetaIdemEntry>();
}

/** The writes of a batch that the store does not have yet, then the record's number: what one store batch carries. */
export function writesToStore(records: readonly ShippedRecord[], head: SessionHead): ShippedWrite[] {
  const out: ShippedWrite[] = [];
  let h = head;
  for (const write of records.flatMap((r) => r.writes)) {
    if (stored(h, write)) continue;
    out.push(write);
    h = headAfter(h, write);
  }
  const last = records.at(-1)!;
  out.push({ type: "store_cursor", session: last.session, path: SHIPPED_CURSOR, cursor: { offset: last.n } });
  return out;
}

/** Whether the store has an append already (by the head); overwrites never count as had. */
function stored(head: SessionHead, write: ShippedWrite): boolean {
  switch (write.type) {
    case "store_raw":
      return write.record.seq <= head.raw_seq;
    case "store_term":
      return write.entry.seq <= head.term_seq;
    case "store_event":
      return write.envelope.epoch < head.epoch || (write.envelope.epoch === head.epoch && write.envelope.seq <= head.event_seq);
    case "begin_epoch":
      return write.epoch < head.epoch || (write.epoch === head.epoch && head.decoder === write.decoder);
    default:
      return false;
  }
}

/** The last record a head says is stored. */
export function shippedOf(head: SessionHead): number {
  return head.cursors[SHIPPED_CURSOR]?.offset ?? 0;
}

/** The highest `abp:pending_meta` revision persisted for this session (even after clearing, so idempotency keys stay unique). */
export function pendingMetaRevOf(head: SessionHead): number {
  return head.cursors[PENDING_META_CURSOR]?.offset ?? 0;
}

/** Pending offline metadata stored in `abp:pending_meta`, if any (`ident` is absent once reconciled). */
export function pendingMetaOf(head: SessionHead): PendingMeta | undefined {
  const cursor = head.cursors[PENDING_META_CURSOR];
  if (!cursor || cursor.offset <= 0 || cursor.ident === undefined) return undefined;
  try {
    const raw = JSON.parse(cursor.ident) as unknown;
    if (!isJsonObject(raw)) return undefined;
    const rev = typeof raw.rev === "number" && Number.isInteger(raw.rev) && raw.rev > 0 ? raw.rev : cursor.offset;
    const updated_at = typeof raw.updated_at === "string" ? raw.updated_at : EPOCH;
    const title = raw.title === null || typeof raw.title === "string" ? raw.title : undefined;
    const archived = typeof raw.archived === "boolean" ? raw.archived : undefined;
    const archived_at = typeof raw.archived_at === "string" ? raw.archived_at : undefined;
    const ext = isJsonObject(raw.ext) ? (raw.ext as ExtPatch) : undefined;
    return {
      rev,
      ...(title === undefined ? {} : { title }),
      ...(archived === undefined ? {} : { archived }),
      ...(archived_at === undefined ? {} : { archived_at }),
      ...(ext === undefined ? {} : { ext }),
      updated_at,
    };
  } catch {
    return undefined;
  }
}

/** Merges a new offline `session/set_meta` call into any previous pending offline metadata. */
export function mergePendingMeta(prev: PendingMeta | undefined, lastRev: number, params: MetaPatchParams, currentArchivedAt: string | undefined, at: string): PendingMeta {
  const rev = Math.max(lastRev, prev?.rev ?? 0) + 1;
  const title = params.title !== undefined ? params.title : prev?.title;
  const archived = params.archived !== undefined ? params.archived : prev?.archived;
  let archived_at: string | undefined;
  if (archived === true) archived_at = prev?.archived_at ?? currentArchivedAt ?? at;
  else if (archived === undefined) archived_at = prev?.archived_at;
  const ext: ExtPatch | undefined = prev?.ext || params.ext ? { ...prev?.ext, ...params.ext } : undefined;
  return {
    rev,
    ...(title === undefined ? {} : { title }),
    ...(archived === undefined ? {} : { archived }),
    ...(archived_at === undefined ? {} : { archived_at }),
    ...(ext === undefined ? {} : { ext }),
    updated_at: at,
  };
}

/** Overlays pending offline metadata onto a session object (without mutating the input). */
export function applyPendingMetaToSession(session: Session, meta: PendingMeta): Session {
  const out: Record<string, unknown> = { ...session };
  let changed = false;
  if (meta.title !== undefined) {
    if (meta.title === null) {
      if (session.title_source === "user") {
        delete out.title;
        delete out.title_source;
        changed = true;
      }
    } else if (session.title !== meta.title || session.title_source !== "user") {
      out.title = meta.title;
      out.title_source = "user";
      changed = true;
    }
  }
  if (meta.archived !== undefined) {
    if (meta.archived) {
      const archivedAt = session.archived_at ?? meta.archived_at ?? meta.updated_at;
      if (session.archived_at !== archivedAt) {
        out.archived_at = archivedAt;
        changed = true;
      }
    } else if (session.archived_at !== undefined) {
      delete out.archived_at;
      changed = true;
    }
  }
  if (meta.ext !== undefined) {
    const merged = mergeExt(session.ext, meta.ext);
    if (!jsonEqual(merged, session.ext)) {
      if (merged === undefined) delete out.ext;
      else out.ext = merged;
      changed = true;
    }
  }
  if (changed && meta.updated_at > session.updated_at) out.updated_at = meta.updated_at;
  return changed ? (out as Session) : session;
}

/** Overlays pending offline metadata onto a session summary (without mutating the input). */
export function applyPendingMetaToSummary(summary: SessionSummary, meta: PendingMeta): SessionSummary {
  const out: Record<string, unknown> = { ...summary };
  let changed = false;
  if (meta.title !== undefined) {
    if (meta.title === null) {
      if (summary.title_source === "user") {
        delete out.title;
        delete out.title_source;
        changed = true;
      }
    } else if (summary.title !== meta.title || summary.title_source !== "user") {
      out.title = meta.title;
      out.title_source = "user";
      changed = true;
    }
  }
  if (meta.archived !== undefined) {
    if (meta.archived) {
      const archivedAt = summary.archived_at ?? meta.archived_at ?? meta.updated_at;
      if (summary.archived_at !== archivedAt) {
        out.archived_at = archivedAt;
        changed = true;
      }
    } else if (summary.archived_at !== undefined) {
      delete out.archived_at;
      changed = true;
    }
  }
  if (meta.ext !== undefined) {
    const merged = mergeExt(summary.ext, meta.ext);
    if (!jsonEqual(merged, summary.ext)) {
      if (merged === undefined) delete out.ext;
      else out.ext = merged;
      changed = true;
    }
  }
  if (changed && meta.updated_at > summary.updated_at) out.updated_at = meta.updated_at;
  return changed ? (out as SessionSummary) : summary;
}

/** Builds the `session/set_meta` RPC params sent to the upstream bridge when reconciling `meta`. */
export function pendingMetaParams(session: string, meta: PendingMeta): JsonObject {
  return {
    session,
    idempotency_key: `abp:hosted_meta:${meta.rev}`,
    ...(meta.title === undefined ? {} : { title: meta.title }),
    ...(meta.archived === undefined ? {} : { archived: meta.archived }),
    ...(meta.ext === undefined ? {} : { ext: meta.ext }),
  };
}
