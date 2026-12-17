// What the window keeps pointing at across a hub restart (docs/architecture/api.md §4.1). A hub that is
// reconnecting, or whose session list has not been read (or caught up) on the current link, cannot say yet —
// that is "not back", not "gone" — so the page stays as it was. Only a live list without the session closes it.

import { groupRowKey, type Snapshot } from "../shared";
import type { Detail, State } from "../state";
import type { HubData } from "./hub";
import { scoped, unscoped } from "./view";

/** A successful reply and the worktrees change can arrive in either order. Only the list retires the row. */
export function nextRemovals(removals: State["removals"], projects: Snapshot["projects"]): State["removals"] {
  const keys = Object.keys(removals);
  if (!keys.length) return removals;
  const registered = new Set(projects?.map(groupRowKey));
  if (keys.every((key) => registered.has(key))) return removals;
  return Object.fromEntries(Object.entries(removals).filter(([key]) => registered.has(key)));
}

/** Whether the session on screen is still known. */
function stillThere(hub: HubData, snap: Snapshot, id: string): boolean {
  if (snap.sessions.some((session) => session.id === id) || snap.archived.some((session) => session.id === id)) return true;
  const key = unscoped(id);
  if (key === null) return false;
  const entry = hub.domains[key.hub];
  if (entry === undefined || entry.state.kind === "signed_out") return false;
  return entry.synced.sessions !== "live";
}

/** The detail after this snapshot: `undefined` to keep it as it is, or the empty page it becomes. */
export function nextDetail(detail: Detail, hub: HubData, snap: Snapshot): Detail | undefined {
  if (detail.kind !== "session" || stillThere(hub, snap, detail.id)) return undefined;
  return { kind: "empty" };
}

/** Whether the session list has confirmed `id` is closed or gone (not merely absent during a reconnect or reset). */
export function isCloseConfirmed(hub: HubData, snap: Snapshot, id: string): boolean {
  if (snap.sessions.some((session) => session.id === id)) return false;
  const key = unscoped(id);
  if (key === null) return true;
  const entry = hub.domains[key.hub];
  if (entry === undefined || entry.state.kind === "signed_out") return true;
  if (entry.data.sessions[key.id]?.archived_at !== undefined) return true;
  return entry.synced.sessions === "live";
}

export interface CloseReconcile {
  readonly closing: State["closing"];
  readonly remembered: State["remembered"];
  readonly settledUnknowns: readonly string[];
  readonly detail?: Detail;
  readonly page?: State["page"];
  readonly reader?: State["reader"];
  readonly cursor?: State["cursor"];
}

/**
 * Reconciles user-initiated closes (and unresolved `result_unknown` closes) against the latest
 * hub session list so the detail view and selection leave in the exact same update as the row.
 * Archived sessions opened from history are not tracked here and stay open.
 */
export function reconcileClosings(
  state: Pick<State, "closing" | "detail" | "page" | "reader" | "cursor" | "remembered">,
  hub: HubData,
  snap: Snapshot,
  unknownCloses: readonly string[] = [],
): CloseReconcile {
  const pendingIds = Object.keys(state.closing);
  const candidates = unknownCloses.length ? [...new Set([...pendingIds, ...unknownCloses])] : pendingIds;
  if (!candidates.length) return { closing: state.closing, remembered: state.remembered, settledUnknowns: [] };

  const confirmed = new Set(candidates.filter((id) => isCloseConfirmed(hub, snap, id)));
  if (!confirmed.size) return { closing: state.closing, remembered: state.remembered, settledUnknowns: [] };

  const closing = Object.fromEntries(Object.entries(state.closing).filter(([id]) => !confirmed.has(id)));
  const settledUnknowns = unknownCloses.filter((id) => confirmed.has(id));

  let remembered = state.remembered;
  for (const [hubId, mem] of Object.entries(state.remembered)) {
    if (mem.detail.kind === "session" && confirmed.has(mem.detail.id)) {
      if (remembered === state.remembered) remembered = { ...state.remembered };
      remembered[hubId] = {
        ...mem,
        detail: { kind: "empty" },
        cursor: mem.cursor === `s:${mem.detail.id}` ? null : mem.cursor,
        reader: null,
      };
    }
  }

  const closedCurrent = state.detail.kind === "session" && confirmed.has(state.detail.id);
  const closedCursor = Boolean(state.cursor?.startsWith("s:") && confirmed.has(state.cursor.slice(2)));
  return {
    closing,
    remembered,
    settledUnknowns,
    ...(closedCurrent ? { detail: { kind: "empty" as const }, page: "list" as const, reader: null } : {}),
    ...(closedCursor ? { cursor: null } : {}),
  };
}

export function applyCloseReconcile(state: Pick<State, "remembered">, closed: CloseReconcile): Partial<Pick<State, "closing" | "remembered" | "detail" | "page" | "reader" | "cursor">> {
  return {
    closing: closed.closing,
    ...(closed.remembered === state.remembered ? {} : { remembered: closed.remembered }),
    ...(closed.detail === undefined ? {} : { detail: closed.detail, ...(closed.page === undefined ? {} : { page: closed.page }), reader: null }),
    ...(closed.cursor === undefined ? {} : { cursor: closed.cursor }),
  };
}

/** A revoked hub can be paired again. None of its old view, panels, or jump targets should reappear. */
export function withoutDomain(state: Pick<State, "remembered" | "readers" | "receipts" | "expanded" | "trail" | "retraced" | "backTo" | "closing">, hubId: string) {
  const prefix = scoped(hubId, "");
  const { [hubId]: _left, ...remembered } = state.remembered;
  const keep = <T>(items: Record<string, T>) => Object.fromEntries(Object.entries(items).filter(([key]) => !key.startsWith(prefix) && !key.startsWith(`g:${prefix}`)));
  const keptJump = ({ from, to }: State["trail"][number]) => !from.startsWith(prefix) && !to.startsWith(prefix);
  return {
    remembered,
    readers: keep(state.readers),
    receipts: keep(state.receipts),
    expanded: keep(state.expanded),
    closing: keep(state.closing),
    trail: state.trail.filter(keptJump),
    retraced: state.retraced && keptJump(state.retraced) ? state.retraced : null,
    backTo: state.backTo?.id.startsWith(prefix) ? null : state.backTo,
  };
}

/** Removing one role must close only its drawer, once the device list is authoritative. */
export function nextDrawer(drawer: State["drawer"], hub: HubData): State["drawer"] {
  if (drawer?.kind !== "card") return drawer;
  const key = unscoped(drawer.id);
  if (!key) return drawer;
  const entry = hub.domains[key.hub];
  if (entry?.synced.devices !== "live") return drawer;
  const device = entry.data.devices[key.id];
  if (drawer.role === "hub") return device?.is_hub ? drawer : null;
  if (drawer.role === "node") return device?.node ? drawer : null;
  return device?.clients.length ? drawer : null;
}
