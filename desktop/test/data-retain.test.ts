// The session on screen across a hub restart (docs/architecture/api.md §4.1): a list that is emptied for a reset
// and read again does not close the page; only a live list without the session does.
import { describe, expect, test } from "bun:test";

import { memoryBackend } from "../src/renderer/src/data/cache";
import { type HubData, startHubData } from "../src/renderer/src/data/hub";
import { useOpsState } from "../src/renderer/src/data/ops-state";
import { applyCloseReconcile, isCloseConfirmed, nextDetail, nextDrawer, nextRemovals, reconcileClosings, withoutDomain } from "../src/renderer/src/data/retain";
import { EMPTY } from "../src/renderer/src/data/sync";
import { scoped, snapshotOf } from "../src/renderer/src/data/view";
import { enterDomain, switched } from "../src/renderer/src/domain-view";
import { readDomain, saveDomain } from "../src/renderer/src/settings/preferences";
import { mostUrgent, onlyDomain } from "../src/renderer/src/shared";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const snapped = (hub: HubData) => snapshotOf(hub, "2030-01-07T08:00:00.000Z", "UTC");

test("removal state is scoped to the registration, including across domains sharing device and workspace ids", () => {
  const project = { machine: scoped("work", "node"), id: "repo", name: "notes", path: "/one/notes" };
  const clone = { ...project, id: "another", path: "/another/notes" };
  const other = { ...project, machine: scoped("home", "node") };
  const rejected = { code: "repo_has_sessions", sessions: 1 };
  const removals = { "g:work/node/repo": "pending", "g:work/node/another": rejected, "g:home/node/repo": "pending" } as const;
  expect(nextRemovals(removals, [other, project, clone])).toBe(removals);
  const kept = nextRemovals(removals, [clone, other]);
  expect(kept).toEqual({ "g:work/node/another": rejected, "g:home/node/repo": "pending" });
  expect(nextRemovals(kept, [project])).toEqual({});
});

describe("the session on screen when the hub restarts", () => {
  test("a list being read again does not take the page away", async () => {
    const wire = new MockWire();
    const bridge = new MockBridge(wire, domainInfo());
    const runtime = startHubData({ bridge, clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
    try {
      await runtime.refresh();
      await wire.settle();
      const before = runtime.store.getState();
      const session = Object.values(before.domains[HUB_ID]?.data.sessions ?? {}).find((entry) => entry.archived_at === undefined)?.summary.id;
      if (session === undefined) throw new Error("the sample has no live session");
      const id = scoped(HUB_ID, session);
      const detail = { kind: "session" as const, id, face: "chat" as const };

      // The hub restarts: another epoch, so its watch answers reset and the client reads the list again.
      const seen: HubData[] = [];
      const stop = runtime.store.subscribe((hub) => seen.push(hub));
      try {
        wire.hub.announceRestart();
        await wire.settle();
        wire.hub.state.topicLog.bumpEpoch();
        wire.connect();
        await wire.settle();
      } finally {
        stop();
      }
      // The reset really emptied the list, and at no point did the page's session stop being known.
      expect(seen.some((hub) => Object.keys(hub.domains[HUB_ID]?.data.sessions ?? {}).length === 0)).toBe(true);
      for (const hub of seen) expect(nextDetail(detail, hub, snapped(hub))).toBeUndefined();

      // A live list with the session keeps the page; a live list without it closes it.
      const live = runtime.store.getState();
      expect(nextDetail(detail, live, snapped(live))).toBeUndefined();
      expect(nextDetail({ ...detail, id: scoped(HUB_ID, "0190a8f0-0000-7000-8000-00000000dead") }, live, snapped(live))).toEqual({ kind: "empty" });

      // A domain that is signed out (or gone) cannot say either: the page is closed rather than kept forever.
      const entry = live.domains[HUB_ID];
      if (entry === undefined) throw new Error("no domain entry");
      const signedOut: HubData = { ...live, domains: { ...live.domains, [HUB_ID]: { ...entry, state: { kind: "signed_out", reason: "credential_revoked" }, data: EMPTY, synced: {} } } };
      expect(nextDetail(detail, signedOut, snapped(signedOut))).toEqual({ kind: "empty" });
    } finally {
      runtime.stop();
    }
  });
});

test("only a live device list can close the drawer for a role that is gone", async () => {
  const wire = new MockWire();
  const runtime = startHubData({ bridge: new MockBridge(wire), clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  try {
    await runtime.refresh();
    await wire.settle();
    const hub = runtime.store.getState();
    const entry = hub.domains[HUB_ID];
    const client = Object.values(entry?.data.devices ?? {}).find((d) => d.clients.length && !d.node);
    if (!entry || !client) throw new Error("no client-only device");
    const drawer = { kind: "card" as const, id: scoped(HUB_ID, client.id), role: "node" as const };
    expect(nextDrawer(drawer, hub)).toBeNull();
    expect(nextDrawer({ ...drawer, role: "client" }, hub)).not.toBeNull();
    expect(nextDrawer(drawer, { ...hub, domains: { [HUB_ID]: { ...entry, synced: {} } } })).toBe(drawer);
  } finally {
    runtime.stop();
  }
});

describe("switching domains", () => {
  test("same device and session ids on two hubs: first open is urgent, a return restores the page, including after leaving the other hub", async () => {
    const wire = new MockWire();
    const runtime = startHubData({ bridge: new MockBridge(wire), clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
    try {
      await runtime.refresh();
      await wire.settle();
      const hub = runtime.store.getState();
      const entry = hub.domains[HUB_ID];
      if (!entry) throw new Error("no hub");
      const snap = snapped({ ...hub, order: ["work", "lab"], domains: { work: entry, lab: entry } });
      const first = enterDomain(snap, "work", {});
      const urgent = mostUrgent(onlyDomain(snap, "work"));
      if (!urgent) throw new Error("no live session");
      expect(first.detail).toEqual({ kind: "session", id: urgent.id, face: "chat" });
      const writing = { kind: "new" as const, from: null, seq: 3 };
      const away = switched({ ...first, snap, detail: writing, archiveOpen: true }, "lab");
      expect(away).toMatchObject({ domain: "lab", drawer: null, query: "", searchOpen: false, archiveOpen: false, detail: { kind: "session", id: urgent.id.replace("work/", "lab/") } });
      const id = mostUrgent(onlyDomain(snap, "lab"))?.id;
      if (!id) throw new Error("no peer");
      const reader = { kind: "plan" as const, id };
      const back = switched({ ...away, snap, reader }, "work");
      expect(back).toMatchObject({ detail: writing, archiveOpen: true, reader: null });
      expect(enterDomain(snap, "lab", back.remembered)).toMatchObject({ reader, detail: away.detail });
      expect(enterDomain(snap, "work", away.remembered)).toMatchObject({ detail: writing, archiveOpen: true });
      expect(enterDomain(snap, null, {})).toMatchObject({ domain: null, detail: { kind: "empty" }, cursor: null, reader: null, drawer: null });
      const removed = withoutDomain(
        {
          ...back,
          readers: { [id]: reader },
          receipts: { [id]: ["receipt"] },
          trail: [{ from: id, to: id, anchor: null }],
          retraced: null,
          backTo: null,
          expanded: { "g:lab/m/project": true, "lab/m/project/main": true, "g:work/m/project": false },
          closing: { "lab/s1": true, "work/s1": true },
        },
        "lab",
      );
      expect(removed).toMatchObject({ readers: {}, receipts: {}, trail: [], expanded: { "g:work/m/project": false }, closing: { "work/s1": true } });
      expect(Object.keys(removed.remembered)).toEqual(["work"]);
      expect(Object.keys(removed.expanded)).toEqual(["g:work/m/project"]);
    } finally {
      runtime.stop();
    }
  });

  test("leaving clears only that hub's errors and pending target", () => {
    const ops = useOpsState.getState();
    ops.reset();
    for (const key of ["work/s", "device:work/m", "update:work", "domain:work", "notify:work", "device:work2/m", "lab/s"]) ops.setError(key, "unreachable");
    ops.expectOpen("work/s");
    ops.clearDomain("work");
    expect(useOpsState.getState().pendingOpen).toBeNull();
    expect(Object.keys(useOpsState.getState().errors)).toEqual(["device:work2/m", "lab/s"]);
    ops.reset();
  });

  test("only the selected domain id is saved, and cleared on leaving the last one", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) };
    saveDomain(storage, "lab");
    expect(readDomain(storage)).toBe("lab");
    saveDomain(storage, null);
    expect(values.size).toBe(0);
  });
});

describe("closing sessions waits for list confirmation", () => {
  test("a pending close stays on screen across restart resets and navigates only once the list confirms archiving or removal", async () => {
    const wire = new MockWire();
    const bridge = new MockBridge(wire, domainInfo());
    const runtime = startHubData({ bridge, clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
    try {
      await runtime.refresh();
      await wire.settle();
      const liveHub = runtime.store.getState();
      const [firstSession, secondSession] = Object.values(liveHub.domains[HUB_ID]?.data.sessions ?? {}).filter((entry) => entry.archived_at === undefined);
      if (!firstSession || !secondSession) throw new Error("expected at least two active sessions");
      const firstRaw = firstSession.summary.id;
      const secondRaw = secondSession.summary.id;
      const firstId = scoped(HUB_ID, firstRaw);
      const secondId = scoped(HUB_ID, secondRaw);

      const baseState = {
        closing: { [firstId]: true as const },
        detail: { kind: "session" as const, id: firstId, face: "chat" as const },
        page: "detail" as const,
        reader: { kind: "plan" as const, id: firstId },
        cursor: `s:${firstId}`,
        remembered: {
          [HUB_ID]: { detail: { kind: "session" as const, id: firstId, face: "chat" as const }, cursor: `s:${firstId}`, reader: null, archiveOpen: true },
        },
      };

      // Still active in the list: even after the close command is accepted, keep detail, cursor, and reader intact.
      expect(isCloseConfirmed(liveHub, snapped(liveHub), firstId)).toBe(false);
      expect(reconcileClosings(baseState, liveHub, snapped(liveHub))).toEqual({
        closing: baseState.closing,
        remembered: baseState.remembered,
        settledUnknowns: [],
      });

      // Across a hub restart reset, an empty list while relisting must not confirm the close early.
      const seen: HubData[] = [];
      const stop = runtime.store.subscribe((hub) => seen.push(hub));
      try {
        wire.hub.announceRestart();
        await wire.settle();
        wire.hub.state.topicLog.bumpEpoch();
        wire.connect();
        await wire.settle();
      } finally {
        stop();
      }
      expect(seen.some((hub) => Object.keys(hub.domains[HUB_ID]?.data.sessions ?? {}).length === 0)).toBe(true);
      for (const hub of seen) expect(isCloseConfirmed(hub, snapped(hub), firstId)).toBe(false);

      // Once the sessions topic marks `archived_at`, the list confirms closure and clears detail, cursor, reader, and remembered.
      const afterReconnect = runtime.store.getState();
      const entry = afterReconnect.domains[HUB_ID];
      const session = entry?.data.sessions[firstRaw];
      if (!entry || !session) throw new Error("missing session after reconnect");
      const ts = "2030-01-07T08:05:00.000Z";
      const archivedHub: HubData = {
        ...afterReconnect,
        domains: {
          ...afterReconnect.domains,
          [HUB_ID]: {
            ...entry,
            data: {
              ...entry.data,
              sessions: {
                ...entry.data.sessions,
                [firstRaw]: { ...session, archived_at: ts, summary: { ...session.summary, archived_at: ts } },
              },
            },
          },
        },
      };
      const archivedSnap = snapped(archivedHub);
      expect(isCloseConfirmed(archivedHub, archivedSnap, firstId)).toBe(true);
      const settled = reconcileClosings(baseState, archivedHub, archivedSnap);
      expect(settled).toEqual({
        closing: {},
        remembered: {
          [HUB_ID]: { detail: { kind: "empty" }, cursor: null, reader: null, archiveOpen: true },
        },
        settledUnknowns: [],
        detail: { kind: "empty" },
        page: "list",
        reader: null,
        cursor: null,
      });

      // Opening the archived session from history afterwards is not in `closing` and stays open.
      const historyDetail = { kind: "session" as const, id: firstId, face: "chat" as const };
      expect(reconcileClosings({ ...baseState, closing: {}, detail: historyDetail, cursor: `a:${firstId}` }, archivedHub, archivedSnap)).toEqual({
        closing: {},
        remembered: baseState.remembered,
        settledUnknowns: [],
      });
      expect(nextDetail(historyDetail, archivedHub, archivedSnap)).toBeUndefined();

      // Switching to another session or starting a new session while waiting keeps the user's new destination intact.
      const switchedState = { ...baseState, detail: { kind: "session" as const, id: secondId, face: "chat" as const }, cursor: `s:${secondId}` };
      const switchedRes = reconcileClosings(switchedState, archivedHub, archivedSnap);
      expect(switchedRes.closing).toEqual({});
      expect(switchedRes.detail).toBeUndefined();
      expect(switchedRes.page).toBeUndefined();
      expect(switchedRes.cursor).toBeUndefined();
      const newSessionState = { ...baseState, detail: { kind: "new" as const, from: null, seq: 2 }, cursor: `s:${firstId}` };
      const newSessionRes = reconcileClosings(newSessionState, archivedHub, archivedSnap);
      expect(newSessionRes.closing).toEqual({});
      expect(newSessionRes.detail).toBeUndefined();
      expect(newSessionRes.page).toBeUndefined();
      expect(newSessionRes.cursor).toBeNull();

      // A `result_unknown` close stays open while active and settles cleanly when the list confirms archiving or removal.
      expect(reconcileClosings({ ...baseState, closing: {} }, liveHub, snapped(liveHub), [firstId]).settledUnknowns).toEqual([]);
      const unknownSettled = reconcileClosings({ ...baseState, closing: {} }, archivedHub, archivedSnap, [firstId]);
      expect(unknownSettled.settledUnknowns).toEqual([firstId]);
      expect(unknownSettled.detail).toEqual({ kind: "empty" });

      // Removal from an authoritative live list (without an archived entry) also confirms closure.
      const { [firstRaw]: _gone, ...remainingSessions } = entry.data.sessions;
      const removedLive: HubData = {
        ...afterReconnect,
        domains: { ...afterReconnect.domains, [HUB_ID]: { ...entry, synced: { ...entry.synced, sessions: "live" }, data: { ...entry.data, sessions: remainingSessions } } },
      };
      expect(isCloseConfirmed(removedLive, snapped(removedLive), firstId)).toBe(true);
      const removedListing: HubData = {
        ...afterReconnect,
        domains: { ...afterReconnect.domains, [HUB_ID]: { ...entry, synced: { ...entry.synced, sessions: "listing" }, data: { ...entry.data, sessions: remainingSessions } } },
      };
      expect(isCloseConfirmed(removedListing, snapped(removedListing), firstId)).toBe(false);

      // Reconciled "done" during a reset/listing leaves closing armed and applies atomically once live archived arrives.
      const rearmed = { ...baseState, closing: { [firstId]: true as const } };
      expect(applyCloseReconcile(rearmed, reconcileClosings(rearmed, removedListing, snapped(removedListing)))).toEqual({ closing: { [firstId]: true } });
      expect(applyCloseReconcile(rearmed, reconcileClosings(rearmed, archivedHub, archivedSnap))).toEqual({
        closing: {},
        remembered: { [HUB_ID]: { detail: { kind: "empty" }, cursor: null, reader: null, archiveOpen: true } },
        detail: { kind: "empty" },
        page: "list",
        reader: null,
        cursor: null,
      });
    } finally {
      runtime.stop();
    }
  });
});
