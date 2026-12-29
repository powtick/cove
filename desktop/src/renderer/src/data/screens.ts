// Keeps the window's stores in step with the hub data (live.ts): the session tree's snapshot, the first
// launch, the device module, archive paging, and server-backed search. What the screens point at (the open
// session, the domain picked) is let go when it is no longer there; the domain is always one of them.

import type { CoveSession } from "@cove/backend/ops";
import { runDetached } from "../../../shared/detached";
import { APP_VERSION } from "../../../shared/version";
import { useDevices } from "../devices/store";
import { showInbox } from "../inbox/store";
import { firstTopic } from "../panes";
import { readDomain, readTopic, saveDomain, saveTopic } from "../settings/preferences";
import { setThisDevices, useSettings } from "../settings/store";
import { conversationsOf, currentDomain, mostUrgent, onlyDomain, outsideTopics, type Snapshot, scopeOf, topicOf } from "../shared";
import { withoutReader } from "../state";
import { type Drawer, useStore } from "../store";
import { useTasks } from "../tasks/store";
import { applyHostChanged, refreshDomainHosts } from "./hosts";
import type { HubData, HubDataRuntime } from "./hub";
import { loadArchiveForHub, runHubSearch, useListsState } from "./lists-state";
import { clock } from "./live";
import { useNoticeCard } from "./notice-open";
import { useOpsState } from "./ops-state";
import { usePeers } from "./peers";
import { applyCloseReconcile, nextDetail, nextDrawer, nextInboxPane, nextRemovals, nextTopics, noTopics, reconcileClosings, withoutDomain } from "./retain";
import { loadNotifyPrefsOnHub } from "./settings-web";
import { heldDomains, tasksOf } from "./tasks";
import { closedMembers, followTopicMembers, useTopicMembers, wantTopicMembers } from "./topic-members";
import { watchRounds } from "./update-rounds";
import { localDevices, settingsOf, snapshotOf, unscoped } from "./view";

/** How often the relative times on screen move on. */
const TICK_MS = 30_000;

function tryOpenPending(): void {
  const target = useOpsState.getState().pendingOpen;
  if (!target) return;
  const s = useStore.getState();
  const listed = s.snap.sessions.some((x) => x.id === target.id) || s.snap.archived.some((x) => x.id === target.id);
  // A topic just made or changed opens once the hub has pushed both: the session, and the topic with it in the middle.
  if (target.topic !== undefined) {
    if (!listed || topicOf(s.snap, target.topic)?.main !== target.id) return;
    useOpsState.getState().clearPendingOpen();
    s.openTopic(target.topic, target.id, target.face);
  } else if (listed) {
    useOpsState.getState().clearPendingOpen();
    // A newly created session must be visible in its branch, not hidden by the previous search.
    if (s.detail.kind === "new" && s.searchOpen) s.setSearchOpen(false);
    if (target.called) s.openCalled(target.id, target.face);
    else s.openFrom(target.id, target.face);
  } else if (useNoticeCard.getState().panel?.session === target.id) {
    // A click can launch the window before the destination's session list arrives.
    const key = unscoped(target.id);
    if (key && key.hub !== s.domain) s.setDomain(key.hub);
  }
}

/** Archived sessions read past the archive's pages: search hits, the ones opened from a letter or a creation row (data/peers.ts), and a topic's. */
function extraArchivedOf(): Record<string, CoveSession[]> {
  const { archive, search } = useListsState.getState();
  const out: Record<string, CoveSession[]> = {};
  for (const [hubId, entry] of Object.entries(archive)) out[hubId] = [...entry.items];
  for (const [hubId, items] of [...Object.entries(search.archived), ...Object.entries(usePeers.getState().kept), ...closedMembers(useTopicMembers.getState().read)]) {
    const existing = out[hubId] ?? [];
    const seen = new Set(existing.map((x) => x.summary.id));
    out[hubId] = [...existing, ...items.filter((x) => !seen.has(x.summary.id))];
  }
  return out;
}

function unknownCloseIds(): string[] {
  const { unknowns } = useOpsState.getState();
  return Object.entries(unknowns)
    .filter(([, op]) => op.op === "session/close")
    .map(([key]) => key);
}

/** The first view of the sessions page once the domain the window works in has its lists: its most urgent session outside the topics, else nothing open. */
function initialDomainView(domain: string | null, hub: HubData, snap: Snapshot, seen: Set<string>, isEmpty: boolean) {
  const source = domain && hub.domains[domain];
  if (!domain || !source || seen.has(domain) || !source.data.cursors.sessions || !source.data.cursors.devices) return undefined;
  seen.add(domain);
  const top = isEmpty ? mostUrgent(conversationsOf(outsideTopics(onlyDomain(snap, domain)))) : null;
  return top ? { detail: { kind: "session" as const, id: top.id, face: "chat" as const }, cursor: `s:${top.id}` } : undefined;
}

function show(hub: HubData, timeZone: string, seen: Set<string>): void {
  const snap = snapshotOf(hub, new Date().toISOString(), timeZone, extraArchivedOf());
  const unknownCloses = unknownCloseIds();
  let settledUnknowns: readonly string[] = [];
  useStore.setState((s) => {
    const closed = reconcileClosings(s, hub, snap, unknownCloses);
    settledUnknowns = closed.settledUnknowns;
    // The domain the window works in (modules §1 “Domains”): the one it was in while it is there, else the first. A
    // window that opens under the domain filter starts in the filtered one.
    const domain = currentDomain(snap, s.domain ?? (hub.started ? (scopeOf(snap.domains, s.scope) ?? readDomain(localStorage)) : null));
    const base = {
      snap,
      domain,
      removals: nextRemovals(s.removals, snap.projects),
      first: hub.started && hub.order.length === 0,
    };
    const fallbackDetail = closed.detail === undefined ? nextDetail(s.detail, hub, snap) : undefined;
    // The first view may have been selected before either cached list or subscription was ready.
    const initial = s.module === "sessions" ? initialDomainView(domain, hub, snap, seen, s.detail.kind === "empty") : undefined;
    const closing = new Set([...Object.keys(s.closing).filter((id) => !(id in closed.closing)), ...settledUnknowns]);
    return {
      ...base,
      ...applyCloseReconcile(closed),
      ...initial,
      ...nextTopics(s, hub, snap, closing, () => firstTopic(snap, readTopic(localStorage), scopeOf(snap.domains, s.scope))),
      inboxPane: nextInboxPane(s.inboxPane, hub, snap, closing),
      ...(s.module === "topics" && noTopics(hub) ? { module: "sessions" as const } : {}),
      drawer: nextDrawer(s.drawer, hub),
      ...(fallbackDetail === undefined ? {} : { detail: fallbackDetail, readers: s.detail.kind === "session" ? withoutReader(s.readers, s.detail.id) : s.readers }),
    };
  });
  for (const key of settledUnknowns) useOpsState.getState().clearUnknown(key);
  tryOpenPending();
  setThisDevices(localDevices(hub));
  useSettings.setState((s) => ({ data: settingsOf(hub, s.data, APP_VERSION) }));
  showTasks(hub);
  showInbox(hub);
}

const same = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Only what changed: every session's news comes through here too. */
function showTasks(hub: HubData): void {
  const tasks = tasksOf(hub);
  const held = heldDomains(hub);
  useTasks.setState((s) => (same(s.tasks, tasks) && same(s.held, held) ? s : { tasks: same(s.tasks, tasks) ? s.tasks : tasks, held }));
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
    // The filtered domain is gone: every domain shows, also if it is joined again.
    if (useStore.getState().scope === id) useStore.getState().setScope(null);
    const { panel, card } = useNoticeCard.getState();
    if ((panel && unscoped(panel.session)?.hub === id) || (card && unscoped(card.session)?.hub === id)) useNoticeCard.setState({ panel: null, card: null });
  });
  const syncArchiveLoads = (hub: HubData) => {
    let joined = false;
    for (const hubId of hub.order) {
      const ready = hub.domains[hubId]?.ready === true;
      if (ready && !readySeen.has(hubId)) {
        readySeen.add(hubId);
        joined = true;
        runDetached("archive.initial", loadArchiveForHub(hubId, false));
        runDetached("hosts.list", refreshDomainHosts(runtime, hubId));
        if (hub.domains[hubId]?.hello?.modules.includes("push")) runDetached("notify.prefs", loadNotifyPrefsOnHub(hubId));
      } else if (!ready) readySeen.delete(hubId);
    }
    // A domain that came back (or just joined) answers the search on screen too.
    const query = useStore.getState().query;
    if (joined && query.trim()) runDetached("session.search", runHubSearch(query));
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
  const offMembers = useTopicMembers.subscribe((s, prev) => {
    if (s.read !== prev.read) show(runtime.store.getState(), timeZone, seen);
  });
  const offTopics = followTopicMembers(runtime);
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
      const target = useOpsState.getState().pendingOpen;
      if (target && unscoped(target.id)?.hub === prev.domain && useNoticeCard.getState().panel?.session === target.id) {
        useOpsState.getState().clearPendingOpen();
        useNoticeCard.setState({ panel: null, card: null });
      }
    }
    if (s.topicPage !== prev.topicPage && s.topicPage.kind === "topic") {
      saveTopic(localStorage, s.topicPage.id);
      wantTopicMembers([s.topicPage.id]);
    }
    // The sessions page opens on its most urgent one the first time it is turned to.
    if (s.module !== prev.module && s.module === "sessions") show(runtime.store.getState(), timeZone, seen);
    if (s.query !== prev.query) runDetached("session.search", runHubSearch(s.query));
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
    offMembers();
    offTopics();
    offOps();
    offQuery();
    clearInterval(tick);
    if (liveResources) runDetached("resources.live", runtime.setResourcesLive(false));
  };
}
