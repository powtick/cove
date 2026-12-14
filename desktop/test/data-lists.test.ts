import { describe, expect, test } from "bun:test";
import { PROVIDER_EXAMPLES } from "@cove/backend/ops";
import { MOCK_DEFAULTS } from "@cove/mock-hub";
import { buildTree, groupRowKey } from "../../design/fixtures/attention.js";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { addRepoOp, browseFoldersOp, createSessionOp } from "../src/renderer/src/data/create-ops";
import { startHubData } from "../src/renderer/src/data/hub";
import { CoveError } from "../src/renderer/src/data/link";
import { listArchivedPage, previewResumeSession, removeProject, resumeArchivedSession, searchDomainSessions } from "../src/renderer/src/data/lists-ops";
import { modelConfig } from "../src/renderer/src/data/model-menu";
import { nextRemovals } from "../src/renderer/src/data/retain";
import { closeSession, unknownRequestId } from "../src/renderer/src/data/session-actions";
import { scoped, snapshotOf } from "../src/renderer/src/data/view";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const S = {
  permission: "0190a8f0-0000-7000-8000-000000000201",
  working: "0190a8f0-0000-7000-8000-000000000203",
  idle: "0190a8f0-0000-7000-8000-000000000204",
  question: "0190a8f0-0000-7000-8000-000000000205",
  missingCheckout: "0190a8f0-0000-7000-8000-000000000292",
} as const;

function seqIds() {
  let n = 0;
  return { next: () => `req-d2c-${++n}` };
}

async function setup() {
  const wire = new MockWire();
  const bridge = new MockBridge(wire, domainInfo());
  const runtime = startHubData({ bridge, clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  await runtime.refresh();
  await wire.settle();
  const run = async <T>(promise: Promise<T>): Promise<T> => {
    const settled = promise.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await wire.settle();
    const out = await settled;
    if (!out.ok) throw out.error;
    return out.value;
  };
  return { wire, bridge, runtime, run, ids: seqIds() };
}

describe("D2c archive paging, search, resume, and project removal", () => {
  test("archive pages load via next cursor and merge into snapshotOf without duplicating live sessions", async () => {
    const h = await setup();
    await h.run(closeSession(h.runtime, scoped(HUB_ID, S.idle), { ids: h.ids }));
    await h.run(closeSession(h.runtime, scoped(HUB_ID, S.question), { ids: h.ids }));
    await h.run(closeSession(h.runtime, scoped(HUB_ID, S.permission), { ids: h.ids }));

    const page1 = await h.run(listArchivedPage(h.runtime, HUB_ID, { limit: 2 }));
    expect(page1.items).toHaveLength(2);
    expect(page1.next).toBeString();
    if (!page1.next) throw new Error("expected next cursor");

    const page2 = await h.run(listArchivedPage(h.runtime, HUB_ID, { after: page1.next, limit: 2 }));
    expect(page2.items.length).toBeGreaterThanOrEqual(1);

    const allArchived = [...page1.items, ...page2.items];
    const snap = snapshotOf(h.runtime.store.getState(), "2026-12-07T02:00:00.000Z", "UTC", { [HUB_ID]: allArchived });
    const archivedIds = snap.archived.map((s) => s.id);
    expect(new Set(archivedIds).size).toBe(archivedIds.length);
    expect(archivedIds).toContain(scoped(HUB_ID, S.idle));
    expect(archivedIds).toContain(scoped(HUB_ID, S.question));
  });

  test("server search queries active and archived sessions concurrently with `query`", async () => {
    const h = await setup();
    // Rename one active and one archived session with a unique keyword to test both groups.
    const activeRec = h.wire.hub.state.sessions.get(S.working);
    const archivedRec = h.wire.hub.state.sessions.get(S.idle);
    if (!activeRec || !archivedRec) throw new Error("missing seed sessions");
    activeRec.session = { ...activeRec.session, title: "Nebula active task" };
    archivedRec.session = { ...archivedRec.session, title: "Nebula archived task" };
    await h.run(closeSession(h.runtime, scoped(HUB_ID, S.idle), { ids: h.ids }));

    const hits = await h.run(searchDomainSessions(h.runtime, HUB_ID, "nebula"));
    expect(hits.active.map((s) => s.summary.id)).toContain(S.working);
    expect(hits.archived.map((s) => s.summary.id)).toContain(S.idle);
  });

  test("resume_preview and resume handle normal restore, location_required, service_removed, and connection_lost", async () => {
    const h = await setup();
    const key = scoped(HUB_ID, S.missingCheckout);

    // 1. Branch gone -> preview says `location`, resume without location throws `location_required`, then succeeds with `new_branch`.
    const rec = h.wire.hub.state.sessions.get(S.missingCheckout);
    if (!rec) throw new Error("missing archived session");
    const preview = await h.run(previewResumeSession(h.runtime, key));
    expect(preview.needs).toBe("location");
    expect(preview.device_online).toBe(true);
    expect(preview.branch).toBe("spike/dark-theme");

    let caught: unknown;
    try {
      await h.run(resumeArchivedSession(h.runtime, key, { ids: h.ids }));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CoveError);
    expect((caught as CoveError).name).toBe("location_required");

    const resumed = await h.run(resumeArchivedSession(h.runtime, key, { location: "new_branch", ids: h.ids }));
    expect(resumed.scopedId).toBe(key);
    expect(rec.worktree).toMatchObject({ branch: "spike/dark-theme", path: "/home/dev/code/lantern.worktrees/spike-dark-theme" });
    expect(h.runtime.store.getState().domains[HUB_ID]?.data.sessions[S.missingCheckout]?.archived_at).toBeUndefined();

    // 2. Service removed -> preview reports `service_removed: true`; passing `service: null` resumes cleanly.
    await h.run(closeSession(h.runtime, key, { ids: h.ids }));
    rec.service = "svc-gone";
    h.wire.hub.state.removedServices.add("svc-gone");
    const svcPrev = await h.run(previewResumeSession(h.runtime, key));
    expect(svcPrev.service_removed).toBe(true);
    await h.run(resumeArchivedSession(h.runtime, key, { service: null, ids: h.ids }));
    expect(h.runtime.store.getState().domains[HUB_ID]?.data.sessions[S.missingCheckout]?.archived_at).toBeUndefined();

    // 3. Connection lost in flight yields an unknown request id (never auto-replayed).
    await h.run(closeSession(h.runtime, key, { ids: h.ids }));
    const inFlight = resumeArchivedSession(h.runtime, key, { requestId: "req-lost-resume" });
    h.wire.drop();
    let lostErr: unknown;
    try {
      await inFlight;
    } catch (err) {
      lostErr = err;
    }
    expect(unknownRequestId(lostErr, "req-lost-resume")).toBe("req-lost-resume");
  });

  test("unregistering a workspace applies the hub push, keeps the directory and accepts a new registration", async () => {
    const h = await setup();
    const device = MOCK_DEFAULTS.deviceMiniId;
    const machine = scoped(HUB_ID, device);
    const add = (path: string) => h.run(addRepoOp(h.runtime, HUB_ID, device, path));
    const projects = () => snapshotOf(h.runtime.store.getState(), "2026-12-07T02:00:00.000Z", "UTC").projects?.filter((p) => p.machine === machine);
    const notes = await add("/home/dev/notes");
    const compass = await add("/home/dev/code/compass");
    expect(
      projects()
        ?.map((p) => p.id)
        .slice(-2),
    ).toEqual([notes.id, compass.id]);
    const notesKey = groupRowKey({ machine, name: notes.name, id: notes.id });
    const otherKey = groupRowKey({ machine, name: compass.name, id: compass.id });
    const otherFailure = { code: "host_unreachable" };
    const pending = { [notesKey]: "pending", [otherKey]: otherFailure } as const;
    // A reply alone does not make the still-visible action available again.
    expect(nextRemovals(pending, projects())).toBe(pending);
    await h.run(removeProject(h.runtime, machine, notes.id));
    const after = nextRemovals(pending, projects());
    expect(after).toEqual({ [otherKey]: otherFailure });
    expect(nextRemovals(after, projects())).toBe(after);
    expect(h.wire.requests.filter((req) => req.method === "_cove/repo/remove")).toEqual([{ method: "_cove/repo/remove", params: { workspace: notes.id } }]);
    expect(projects()?.some((p) => p.id === notes.id)).toBe(false);
    expect(projects()?.at(-1)?.id).toBe(compass.id);
    const home = await h.run(browseFoldersOp(h.runtime, HUB_ID, device, { path: "/home/dev" }));
    expect(home.items.find((item) => item.name === "notes")?.imported).toBe(false);
    const again = await add(notes.path);
    expect(projects()?.at(-1)?.id).toBe(again.id);
    expect(nextRemovals(after, projects())).toEqual({ [otherKey]: otherFailure });
  });

  test("a session in a plain directory keeps its exact project id and has no branch row", async () => {
    const h = await setup();
    const device = MOCK_DEFAULTS.deviceMiniId;
    const notes = await h.run(addRepoOp(h.runtime, HUB_ID, device, "/home/dev/notes"));
    const created = await h.run(createSessionOp(h.runtime, { hubId: HUB_ID, device, agent: "claude-code", place: { workspace: notes.id }, ids: h.ids }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const snap = snapshotOf(h.runtime.store.getState(), "2026-12-07T02:00:00.000Z", "UTC");
    expect(snap.sessions.find((s) => s.id === created.scopedId)).toMatchObject({ project: notes.id, repo: "notes", branch: "" });
    await expect(h.run(removeProject(h.runtime, scoped(HUB_ID, device), notes.id))).rejects.toMatchObject({ name: "repo_has_sessions", data: { sessions: 1 } });
  });

  test("a refused project removal keeps all checkouts, counts sessions and never replays after disconnect", async () => {
    const h = await setup();
    const snap = () => snapshotOf(h.runtime.store.getState(), "2026-12-07T02:00:00.000Z", "UTC");
    const session = snap().sessions.find((s) => !!s.project);
    if (!session?.project) throw new Error("missing seeded project");
    const before = snap();
    const count = before.sessions.filter((s) => s.project === session.project && s.machine === session.machine).length;
    await expect(h.run(removeProject(h.runtime, session.machine, session.project))).rejects.toMatchObject({ name: "repo_has_sessions", data: { sessions: count } });
    expect(snap().worktrees).toEqual(before.worktrees);
    h.wire.drop();
    await expect(h.run(removeProject(h.runtime, session.machine, session.project))).rejects.toMatchObject({ name: "not_connected" });
    h.bridge.open();
    await h.wire.settle();
    expect(h.wire.methods.filter((m) => m === "_cove/repo/remove")).toHaveLength(1);
    expect(snap().projects).toEqual(before.projects);
  });

  test("a synced empty secondary checkout stays available to the picker but has no sidebar row", async () => {
    const h = await setup();
    const workspaces = Object.values(h.runtime.store.getState().domains[HUB_ID]?.data.workspaces ?? {});
    const ws = workspaces[0];
    if (!ws) throw new Error("missing workspace");

    // Seed an empty secondary worktree with a slash in its branch name and uncommitted files.
    const dirtyWt = { id: "wt-dirty-1", name: "feat-cleanup", path: `${ws.path}.worktrees/feat-cleanup`, branch: "feat/cleanup", main: false, live_sessions: 0, uncommitted: 4 };
    const stateWs = h.wire.hub.state.workspaces.get(ws.id);
    if (!stateWs) throw new Error("missing mock workspace");
    stateWs.worktrees.push(dirtyWt);
    const change = h.wire.hub.state.topicLog.append({ upserts: [stateWs] }, "worktrees");
    // Refresh by reconnecting so store receives the seeded worktree.
    h.wire.drop();
    h.bridge.open();
    await h.wire.settle();
    expect(change.cursor.seq).toBeGreaterThan(0);

    const snap = snapshotOf(h.runtime.store.getState(), "2026-12-07T02:00:00.000Z", "UTC");
    expect(snap.worktrees.some((w) => w.branch === dirtyWt.branch)).toBe(true);
    expect(
      buildTree(snap)
        .groups.flatMap((g) => g.branches)
        .some((b) => b.worktree.branch === dirtyWt.branch),
    ).toBe(false);
  });
});

test("an archived session with a removed model can resume into another provider and explicit effort", async () => {
  const h = await setup();
  const key = scoped(HUB_ID, S.idle);
  await h.run(closeSession(h.runtime, key, { ids: h.ids }));
  const rec = h.wire.hub.state.sessions.get(S.idle);
  const p = Object.values(h.runtime.store.getState().domains[HUB_ID]?.data.providers ?? {})[0];
  if (!rec || !p) throw new Error("missing provider or session");
  rec.service = "removed";
  h.wire.hub.state.removedServices.add(rec.service);
  expect((await h.run(previewResumeSession(h.runtime, key))).service_removed).toBe(true);
  const choice = { service: p.id, model: PROVIDER_EXAMPLES.model.name, effort: "max" };
  await h.run(resumeArchivedSession(h.runtime, key, { ids: h.ids, service: p.id, config: modelConfig(choice) }));
  const row = h.runtime.store.getState().domains[HUB_ID]?.data.sessions[S.idle];
  expect(row?.service).toBe(p.id);
  expect(row?.summary.ext?._cove).toMatchObject(choice);
});
