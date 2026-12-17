// Keeps the window's stores in step with the hub data (live.ts): the session tree's snapshot, the first
// launch, the device module, archive paging, and server-backed search. What the screens point at (the open
// session, the domain picked) is let go when it is no longer there; the domain is always one of them.

import type { CoveSession } from "@cove/backend/ops";
import { runDetached } from "../../../shared/detached";
import { APP_VERSION } from "../../../shared/version";
import { useDevices } from "../devices/store";
import { enterDomain, viewOfDomain } from "../domain-view";
import { readDomain, saveDomain } from "../settings/preferences";
import { setThisDevices, useSettings } from "../settings/store";
import { currentDomain } from "../shared";
import { type Drawer, useStore } from "../store";
import { applyHostChanged, refreshDomainHosts } from "./hosts";
import type { HubData, HubDataRuntime } from "./hub";
import { loadArchiveForHub, runHubSearch, useListsState } from "./lists-state";
import { clock } from "./live";
import { useNoticeCard } from "./notice-open";
import { useOpsState } from "./ops-state";
import { usePeers } from "./peers";
import { nextDetail, nextDrawer, nextRemovals, reconcileClosings, withoutDomain } from "./retain";
import { loadNotifyPrefsOnHub } from "./settings-web";
import { watchRounds } from "./update-rounds";
import { localDevices, settingsOf, snapshotOf, unscoped } from "./view";

/** How often the relative times on screen move on. */
const TICK_MS = 30_000;

function tryOpenPending(): void {
  const target = useOpsState.getState().pendingOpen;
  if (!target) return;
  const s = useStore.getState();
  if (s.snap.sessions.some((x) => x.id === target.id) || s.snap.archived.some((x) => x.id === target.id)) {
    useOpsState.getState().clearPendingOpen();
    // A newly created session must be visible in its branch, not hidden by the previous search.
    if (s.detail.kind === "new" && s.searchOpen) s.setSearchOpen(false);
    s.openSession(target.id, target.face);
  } else if (useNoticeCard.getState().panel?.session === target.id) {
    // A click can launch the window before the destination's session list arrives.
    const key = unscoped(target.id);
    if (key && key.hub !== s.domain) s.setDomain(key.hub);
  }
}

/** Archived sessions read past the archive's pages: search hits, and the ones opened from a letter or a creation row (data/peers.ts). */
function extraArchivedOf(): Record<string, CoveSession[]> {
  const { archive, search } = useListsState.getState();
  const out: Record<string, CoveSession[]> = {};
  for (const [hubId, entry] of Object.entries(archive)) out[hubId] = [...entry.items];
  for (const extra of [search.archived, usePeers.getState().kept]) {
    for (const [hubId, items] of Object.entries(extra)) {
      const existing = out[hubId] ?? [];
      const seen = new Set(existing.map((x) => x.summary.id));
      out[hubId] = [...existing, ...items.filter((x) => !seen.has(x.summary.id))];
    }
  }
  return out;
}

function unknownCloseIds(): string[] {
  const { unknowns } = useOpsState.getState();
  return Object.entries(unknowns)
    .filter(([, op]) => op.op === "session/close")
    .map(([key]) => key);
}

function initialDomainView(domain: string | null, hub: HubData, snap: ReturnType<typeof snapshotOf>, seen: Set<string>, isEmpty: boolean) {
  const source = domain && hub.domains[domain];
  if (!domain || !source || seen.has(domain) || !source.data.cursors.sessions || !source.data.cursors.devices) return undefined;
  seen.add(domain);
  return isEmpty ? viewOfDomain(snap, domain) : undefined;
}

function detailPatchOf(closed: ReturnType<typeof reconcileClosings>, detail: ReturnType<typeof nextDetail>) {
  if (closed.detail !== undefined) return { detail: closed.detail, ...(closed.page === undefined ? {} : { page: closed.page }), reader: null };
  return detail === undefined ? {} : { detail, reader: null };
}

function show(hub: HubData, timeZone: string, seen: Set<string>): void {
  const snap = snapshotOf(hub, new Date().toISOString(), timeZone, extraArchivedOf());
  const unknownCloses = unknownCloseIds();
  let settledUnknowns: readonly string[] = [];
  useStore.setState((s) => {
    const closed = reconcileClosings(s, hub, snap, unknownCloses);
    settledUnknowns = closed.settledUnknowns;
    // One domain at a time from the start (modules §1“Domain”): the one chosen while it is there, else the first.
    const domain = currentDomain(snap, s.domain ?? (hub.started ? readDomain(localStorage) : null));
    const base = {
      snap,
      removals: nextRemovals(s.removals, snap.projects),
      closing: closed.closing,
      first: hub.started && hub.order.length === 0,
    };
    if (s.domain !== domain) return { ...base, ...enterDomain(snap, domain, closed.remembered) };
    const detail = closed.detail ?? nextDetail(s.detail, hub, snap);
    // The first view may have been selected before either cached list or subscription was ready.
    const initial = initialDomainView(domain, hub, snap, seen, s.detail.kind === "empty");
    return {
      ...base,
      ...(closed.remembered === s.remembered ? {} : { remembered: closed.remembered }),
      ...initial,
      drawer: nextDrawer(s.drawer, hub),
      ...detailPatchOf(closed, detail),
      ...(closed.cursor === undefined ? {} : { cursor: closed.cursor }),
    };
  });
  for (const key of settledUnknowns) useOpsState.getState().clearUnknown(key);
  tryOpenPending();
  setThisDevices(localDevices(hub));
  useSettings.setState((s) => ({ data: settingsOf(hub, s.data, APP_VERSION) }));
}

/** A different role on the same device opens a new card. Navigating inside the drawer does not. */
function refreshCard(runtime: HubDataRuntime, drawer: Drawer | null, previous: Drawer | null) {
  if (drawer === previous || drawer?.kind !== "card") return;
  if (previous?.kind === "card" && previous.id === drawer.id && previous.role === drawer.role) return;
  const key = unscoped(drawer.id);
  if (key && key.hub === useStore.getState().domain) runDetached("device.get", runtime.refreshDevice(key.hub, key.id));
}

/** Shows the hub data now and on every change; returns the function that stops it. */
export function showLive(runtime: HubDataRuntime): () => void {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const offRounds = watchRounds(runtime, clock, (rounds) => useDevices.setState({ rounds }));
  const readySeen = new Set<string>();
  const seen = new Set<string>();
  const offDropped = runtime.onDropped((id) => {
    seen.delete(id);
    readySeen.delete(id);
    useStore.setState((s) => withoutDomain(s, id));
    const { panel, card } = useNoticeCard.getState();
    if ((panel && unscoped(panel.session)?.hub === id) || (card && unscoped(card.session)?.hub === id)) useNoticeCard.setState({ panel: null, card: null });
  });
  const syncArchiveLoads = (hub: HubData) => {
    for (const hubId of hub.order) {
      const ready = hub.domains[hubId]?.ready === true;
      if (ready && !readySeen.has(hubId)) {
        readySeen.add(hubId);
        runDetached("archive.initial", loadArchiveForHub(hubId, false));
        runDetached("hosts.list", refreshDomainHosts(runtime, hubId));
        if (hub.domains[hubId]?.hello?.modules.includes("push")) runDetached("notify.prefs", loadNotifyPrefsOnHub(hubId));
      } else if (!ready) readySeen.delete(hubId);
    }
  };
  show(runtime.store.getState(), timeZone, seen);
  syncArchiveLoads(runtime.store.getState());
  const offHub = runtime.store.subscribe((hub) => {
    show(hub, timeZone, seen);
    syncArchiveLoads(hub);
  });
  const offEngine = runtime.onEngine((hubId, output) => {
    if (output.type === "host_changed") applyHostChanged(hubId, output.host);
  });
  const offLists = useListsState.subscribe(() => show(runtime.store.getState(), timeZone, seen));
  const offPeers = usePeers.subscribe((s, prev) => {
    if (s.kept !== prev.kept) show(runtime.store.getState(), timeZone, seen);
  });
  const offOps = useOpsState.subscribe((ops, prev) => {
    if (ops.pendingOpen && ops.pendingOpen !== prev.pendingOpen) tryOpenPending();
  });
  // Resources are live while the device module shows (flows §13), sampled the rest of the time.
  const viewingDevices = (s: { module: string }) => s.module === "devices";
  let liveResources = viewingDevices(useStore.getState());
  if (liveResources) runDetached("resources.live", runtime.setResourcesLive(true));
  const offQuery = useStore.subscribe((s, prev) => {
    if (prev.detail.kind === "session" && (s.detail.kind !== "session" || s.detail.id !== prev.detail.id) && useNoticeCard.getState().panel?.session === prev.detail.id) {
      useNoticeCard.setState({ panel: null, card: null });
    }
    if (s.domain !== prev.domain) {
      saveDomain(localStorage, s.domain);
      if (s.domain && prev.domain && runtime.store.getState().domains[s.domain]?.synced.domain === "live") runtime.profile(s.domain)?.refresh();
      const target = useOpsState.getState().pendingOpen;
      if (target && unscoped(target.id)?.hub === prev.domain && useNoticeCard.getState().panel?.session === target.id) {
        useOpsState.getState().clearPendingOpen();
        useNoticeCard.setState({ panel: null, card: null });
      }
    }
    if (s.query !== prev.query || s.domain !== prev.domain) {
      runDetached("session.search", runHubSearch(s.query, s.domain));
    }
    refreshCard(runtime, s.drawer, prev.drawer);
    const nextLive = viewingDevices(s);
    if (nextLive !== liveResources) {
      liveResources = nextLive;
      runDetached("resources.live", runtime.setResourcesLive(nextLive));
    }
  });
  const tick = setInterval(() => useStore.setState((s) => ({ snap: { ...s.snap, now: new Date().toISOString() } })), TICK_MS);
  return () => {
    offDropped();
    offRounds();
    offHub();
    offEngine();
    offLists();
    offPeers();
    offOps();
    offQuery();
    clearInterval(tick);
    if (liveResources) runDetached("resources.live", runtime.setResourcesLive(false));
  };
}
