// The session on screen across a hub restart (docs/architecture/api.md §4.1): a list that is emptied for a reset
// and read again does not close the page; only a live list without the session does.
import { describe, expect, test } from "bun:test";

import { memoryBackend } from "../src/renderer/src/data/cache";
import { type HubData, startHubData } from "../src/renderer/src/data/hub";
import { useOpsState } from "../src/renderer/src/data/ops-state";
import { nextDetail, nextDrawer, nextRemovals, withoutDomain } from "../src/renderer/src/data/retain";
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
        },
        "lab",
      );
      expect(removed).toMatchObject({ readers: {}, receipts: {}, trail: [], expanded: { "g:work/m/project": false } });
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
