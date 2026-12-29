// What the window keeps pointing at across a hub restart (docs/architecture/api.md §4.1). A hub that is
// reconnecting, or whose session list has not been read (or caught up) on the current link, cannot say yet —
// that is "not back", not "gone" — so the page stays as it was. Only a live list without the session closes it.

import { withoutPanes } from "../panes";
import { groupRowKey, type Snapshot, topicOf } from "../shared";
import { type Detail, type State, type TopicPage, withoutReader } from "../state";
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

/** Whether a topic is still known: its hub, once its list is read on this link, has it. */
function topicThere(hub: HubData, snap: Snapshot, id: string): boolean {
  if (topicOf(snap, id)) return true;
  const entry = hub.domains[unscoped(id)?.hub ?? ""];
  return entry !== undefined && entry.state.kind !== "signed_out" && entry.synced.session_topics !== "live";
}

/** The topics page after this snapshot: another topic when its own is gone, and nothing in a drawer that was closed or is gone. */
export function nextTopics(state: Pick<State, "topicPage" | "topicViews">, hub: HubData, snap: Snapshot, closed: ReadonlySet<string>, first: () => TopicPage): Pick<State, "topicPage" | "topicViews"> {
  const { topicPage: page } = state;
  const lost = page.kind === "none" || ((page.kind === "topic" || page.kind === "replace") && !topicThere(hub, snap, page.id));
  const next = lost ? first() : page;
  return { topicPage: next.kind === page.kind && next.kind === "none" ? page : next, topicViews: withoutPanes(state.topicViews, (id) => closed.has(id) || !stillThere(hub, snap, id)) };
}

/** The inbox's drawer after this snapshot: empty once its session was closed or is gone. */
export const nextInboxPane = (pane: State["inboxPane"], hub: HubData, snap: Snapshot, closed: ReadonlySet<string>): State["inboxPane"] =>
  pane && (closed.has(pane.id) || !stillThere(hub, snap, pane.id)) ? null : pane;

/** No joined domain has topics (their hubs are older, or have the module off): the App opens on the sessions. */
export const noTopics = (hub: HubData): boolean => hub.order.length > 0 && hub.order.every((id) => hub.domains[id]?.hello !== undefined && !hub.domains[id]?.hello?.modules.includes("topics"));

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
  readonly settledUnknowns: readonly string[];
  readonly detail?: Detail;
  readonly page?: State["page"];
  readonly readers?: State["readers"];
  readonly cursor?: State["cursor"];
}

/**
 * Reconciles user-initiated closes (and unresolved `result_unknown` closes) against the latest
 * hub session list so the detail view and selection leave in the exact same update as the row.
 * Archived sessions opened from history are not tracked here and stay open.
 */
export function reconcileClosings(state: Pick<State, "closing" | "detail" | "page" | "readers" | "cursor">, hub: HubData, snap: Snapshot, unknownCloses: readonly string[] = []): CloseReconcile {
  const pendingIds = Object.keys(state.closing);
  const candidates = unknownCloses.length ? [...new Set([...pendingIds, ...unknownCloses])] : pendingIds;
  if (!candidates.length) return { closing: state.closing, settledUnknowns: [] };

  const confirmed = new Set(candidates.filter((id) => isCloseConfirmed(hub, snap, id)));
  if (!confirmed.size) return { closing: state.closing, settledUnknowns: [] };

  const closing = Object.fromEntries(Object.entries(state.closing).filter(([id]) => !confirmed.has(id)));
  const settledUnknowns = unknownCloses.filter((id) => confirmed.has(id));

  const closedCurrent = state.detail.kind === "session" && confirmed.has(state.detail.id);
  const readers = [...confirmed].reduce(withoutReader, state.readers);
  const closedCursor = Boolean(state.cursor?.startsWith("s:") && confirmed.has(state.cursor.slice(2)));
  return {
    closing,
    settledUnknowns,
    ...(closedCurrent ? { detail: { kind: "empty" as const }, page: "list" as const } : {}),
    ...(readers === state.readers ? {} : { readers }),
    ...(closedCursor ? { cursor: null } : {}),
  };
}

export function applyCloseReconcile(closed: CloseReconcile): Partial<Pick<State, "closing" | "detail" | "page" | "readers" | "cursor">> {
  return {
    closing: closed.closing,
    ...(closed.detail === undefined ? {} : { detail: closed.detail, ...(closed.page === undefined ? {} : { page: closed.page }) }),
    ...(closed.readers === undefined ? {} : { readers: closed.readers }),
    ...(closed.cursor === undefined ? {} : { cursor: closed.cursor }),
  };
}

/** A revoked hub can be paired again. None of its old view, panels, or jump targets should reappear. */
export function withoutDomain(state: Pick<State, "readers" | "receipts" | "expanded" | "trail" | "retraced" | "backTo" | "closing" | "topicViews" | "inboxPane">, hubId: string) {
  const prefix = scoped(hubId, "");
  const keep = <T>(items: Record<string, T>) =>
    Object.fromEntries(Object.entries(items).filter(([key]) => !key.startsWith(prefix) && !["n:", "g:", "b:", "s:", "t:"].some((p) => key.startsWith(p + prefix))));
  const keptJump = ({ from, to }: State["trail"][number]) => !from.startsWith(prefix) && !to.startsWith(prefix);
  return {
    readers: keep(state.readers),
    receipts: keep(state.receipts),
    expanded: keep(state.expanded),
    closing: keep(state.closing),
    topicViews: keep(state.topicViews),
    inboxPane: state.inboxPane?.id.startsWith(prefix) ? null : state.inboxPane,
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
