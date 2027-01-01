// The new-session page on a hub (design/components.md §11): the same rules as the samples (design/fixtures/targets.js)
// over the hub's devices, projects and branches, and what the page sends (`_cove/session/create`, `repo/branches`,
// `fs/browse`, `repo/add`), against the mock hub in process.

import { describe, expect, test } from "bun:test";
import type { CoveWorkspace } from "@cove/backend/ops";
import { MOCK_DEFAULTS } from "@cove/mock-hub";
import type { Snapshot } from "../../design/fixtures/attention.js";
import settingsJson from "../../design/fixtures/settings.json";
import { checkoutsOf, deviceTarget, firstAgent, formCheck, freshFor, freshTarget, isMain, mainTarget, placeOf, projectOf, projectsOn, type Target } from "../../design/fixtures/targets.js";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { configPills, launchConfig, pick, picksAt } from "../src/renderer/src/data/config-pills";
import { call } from "../src/renderer/src/data/cove";
import { addRepoOp, branchesOp, createSessionOp, hubFolders, placeFor } from "../src/renderer/src/data/create-ops";
import { fetchDomainHosts, hostAgentsFor } from "../src/renderer/src/data/hosts";
import { startHubData } from "../src/renderer/src/data/hub";
import { CoveError } from "../src/renderer/src/data/link";
import { scoped, settingsOf, snapshotOf } from "../src/renderer/src/data/view";
import { installedOn, placed, startFrom } from "../src/renderer/src/new-from";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const NOW = "2026-12-11T12:00:00.000Z";
const { deviceMiniId: MINI_ID, deviceMbpId: MBP_ID, deviceBuildId: BUILD_ID } = MOCK_DEFAULTS;
const MINI = scoped(HUB_ID, MINI_ID);
const MBP = scoped(HUB_ID, MBP_ID);
const BUILD = scoped(HUB_ID, BUILD_ID);
const HARBOR = "0190a8f0-0000-7000-8000-000000000100";
const session = (n: number) => scoped(HUB_ID, `0190a8f0-0000-7000-8000-000000000${n}`);

async function setup(scenarios: ConstructorParameters<typeof MockWire>[0] = []) {
  const wire = new MockWire(scenarios);
  const runtime = startHubData({ bridge: new MockBridge(wire, domainInfo()), clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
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
  const domain = () => {
    const entry = runtime.store.getState().domains[HUB_ID];
    if (!entry) throw new Error("no domain");
    return entry.data;
  };
  return {
    wire,
    runtime,
    run,
    snap: (): Snapshot => snapshotOf(runtime.store.getState(), NOW, "UTC"),
    workspaces: (): CoveWorkspace[] => Object.values(domain().workspaces),
    device: (id: string) => domain().devices[id],
  };
}

function project(snap: Snapshot, machine: string, name: string) {
  const p = projectOf(snap, { machine, repo: name, branch: "" });
  if (!p) throw new Error(`no ${name} on ${machine}`);
  return p;
}

/** A checkout of a device's project (by name: the mock has one of each name on a device) as a target, by its id. */
function at(snap: Snapshot, machine: string, repo: string, branch: string): Target {
  const { id } = project(snap, machine, repo);
  if (id === undefined) throw new Error(`${repo} on ${machine} has no id`);
  return { machine, repo, branch, project: id };
}

describe("a hub's projects, in the samples' shape", () => {
  test("each device lists its projects as the hub does, one added last: a git one with its worktree root and local branches, a plain directory without", async () => {
    const h = await setup();
    const harbor = project(h.snap(), MINI, "harbor");
    expect(harbor).toEqual({
      machine: MINI,
      name: "harbor",
      path: "/home/dev/code/harbor",
      id: HARBOR,
      git: { worktrees_dir: "/home/dev/.cove/worktrees/harbor", branches: ["main", "fix/retry-backoff", "feat/export-csv", "chore/deps"], remote: [] },
    });
    expect(checkoutsOf(h.snap(), harbor).map((c) => [c.name, c.branch, c.main])).toEqual([
      ["harbor", "main", true],
      ["fix-retry-backoff", "fix/retry-backoff", false],
      ["feat-export-csv", "feat/export-csv", false],
      ["chore-deps", "chore/deps", false],
    ]);
    expect(deviceTarget(h.snap(), MBP)).toEqual(at(h.snap(), MBP, "lantern", "main"));

    const notes = await h.run(addRepoOp(h.runtime, HUB_ID, MINI_ID, "/home/dev/notes"));
    expect(projectsOn(h.snap(), MINI).map((p) => p.name)).toEqual(["harbor", "notes"]);
    expect(project(h.snap(), MINI, "notes")).toEqual({ machine: MINI, name: "notes", path: "/home/dev/notes", id: notes.id });
  });

  test("a subscribed device picks its new first project after repo/move", async () => {
    const h = await setup();
    const notes = await h.run(addRepoOp(h.runtime, HUB_ID, MINI_ID, "/home/dev/notes"));
    const link = h.runtime.link(HUB_ID);
    if (!link) throw new Error("missing hub link");
    await h.run(call(link, "repo/move", { workspace: notes.id, before: HARBOR }));
    expect(projectsOn(h.snap(), MINI).map((p) => p.name)).toEqual(["notes", "harbor"]);
    expect(deviceTarget(h.snap(), MINI)?.project).toBe(notes.id);
    await h.run(call(link, "repo/move", { workspace: notes.id }));
    expect(deviceTarget(h.snap(), MINI)?.project).toBe(HARBOR);
  });

  test("the agents a device has installed, in the order its node lists them; none known for a device it does not report", async () => {
    const h = await setup();
    const data = settingsOf(h.runtime.store.getState(), structuredClone(settingsJson.empty), "0.1.0");
    expect(installedOn(data.machines, MINI)).toEqual(["claude", "codex", "agy", "shell"]);
    expect(installedOn(data.machines, BUILD)).toEqual(["claude", "shell"]);
    expect(firstAgent(installedOn(data.machines, BUILD) ?? [])).toBe("claude");
    expect(installedOn(data.machines, scoped(HUB_ID, "nowhere"))).toBeNull();
  });
});

describe("where a new session from a place starts, on a hub", () => {
  test("a project row its main checkout on that row's device, even where another device has a project of the same name", async () => {
    const h = await setup();
    const other = await h.run(addRepoOp(h.runtime, HUB_ID, MBP_ID, "/home/dev/code/harbor"));
    const snap = h.snap();
    expect(startFrom(snap, { kind: "project", machine: MINI, repo: "harbor" }, null)).toEqual({ target: { machine: MINI, repo: "harbor", branch: "main", project: HARBOR } });
    expect(startFrom(snap, { kind: "project", machine: MBP, repo: "harbor" }, null)).toEqual({ target: { machine: MBP, repo: "harbor", branch: "", project: other.id } });
    expect(startFrom(snap, { kind: "project", machine: MBP, repo: "lantern" }, null)).toEqual({ target: at(snap, MBP, "lantern", "main") });
  });

  test("a branch row its worktree; a session's “New Session Here” its place and its agent", async () => {
    const h = await setup();
    const snap = h.snap();
    expect(startFrom(snap, { kind: "branch", key: `${MINI}/${HARBOR}/feat/export-csv` }, null)).toEqual({ target: at(snap, MINI, "harbor", "feat/export-csv") });
    expect(startFrom(snap, { kind: "session", id: session(205) }, null)).toEqual({ target: at(snap, MBP, "lantern", "feat/plugin-api"), agent: "codex" });
    expect(startFrom(snap, { kind: "session", id: session(202) }, null)).toEqual({ target: at(snap, MINI, "harbor", "main"), agent: "shell" });
  });

  test("⌘N the session last looked at; with no session the first online device's first project", async () => {
    const h = await setup();
    const snap = h.snap();
    expect(startFrom(snap, null, session(208)).target).toEqual(at(snap, BUILD, "fieldnotes", "main"));
    expect(startFrom({ ...snap, sessions: [] }, null, null).target).toEqual(at(snap, MINI, "harbor", "main"));
  });

  test("a device that is offline stays the one", async () => {
    const h = await setup(["offline-node"]);
    const off = h.snap().machines.find((m) => m.status === "offline");
    const s = h.snap().sessions.find((x) => x.machine === off?.id);
    if (!off || !s) throw new Error("no session on an offline device");
    expect(startFrom(h.snap(), null, s.id).target.machine).toBe(off.id);
  });
});

describe("the target as session/create's place", () => {
  test("a checkout by its id, a plain directory by its project, a new worktree with its name and branch; nothing for what the device does not have", async () => {
    const h = await setup();
    const snap = h.snap();
    const harbor = project(snap, MINI, "harbor");
    expect(placeFor(h.workspaces(), MINI_ID, { machine: MINI, repo: "harbor", branch: "main" })).toEqual({ worktree: "0190a8f0-0000-7000-8000-000000000101" });
    expect(placeFor(h.workspaces(), MINI_ID, { machine: MINI, repo: "harbor", branch: "chore/deps" })).toEqual({ worktree: "0190a8f0-0000-7000-8000-000000000104" });
    const fresh = freshTarget(snap, harbor, { name: "quiet-otter", mode: "new", branch: "fix/login", base: "feat/export-csv" });
    expect(placeFor(h.workspaces(), MINI_ID, fresh)).toEqual({ new_worktree: { workspace: HARBOR, name: "quiet-otter", branch: { new: "fix/login", base: "feat/export-csv" } } });
    const existing = freshTarget(snap, harbor, { name: "deps", mode: "checkout", branch: "release/2.4", base: "" });
    expect(placeFor(h.workspaces(), MINI_ID, existing)).toEqual({ new_worktree: { workspace: HARBOR, name: "deps", branch: { existing: "release/2.4" } } });
    const notes = await h.run(addRepoOp(h.runtime, HUB_ID, MINI_ID, "/home/dev/notes"));
    expect(placeFor(h.workspaces(), MINI_ID, { machine: MINI, repo: "notes", branch: "" })).toEqual({ workspace: notes.id });
    expect(placeFor(h.workspaces(), MINI_ID, { machine: MINI, repo: "lantern", branch: "main" })).toBeNull();
    expect(placeFor(h.workspaces(), MINI_ID, { machine: MINI, repo: "harbor", branch: "gone" })).toBeNull();
  });

  test("one session/create makes the new worktree with the session, and the page's rules then find it", async () => {
    const h = await setup();
    const target = freshTarget(h.snap(), project(h.snap(), MINI, "harbor"), { name: "quiet-otter", mode: "new", branch: "quiet-otter", base: "main" });
    const place = placeFor(h.workspaces(), MINI_ID, target);
    if (!place) throw new Error("no place");
    const before = h.wire.methods.length;
    const made = await h.run(createSessionOp(h.runtime, { hubId: HUB_ID, device: MINI_ID, agent: "claude-code", place, firstParts: [{ type: "text", text: "fix the login" }] }));
    expect(h.wire.methods.slice(before).filter((m) => m.endsWith("session/create"))).toHaveLength(1);
    if (!made.ok) throw new Error("not made");
    expect(made.result.worktree).toMatchObject({ name: "quiet-otter", branch: "quiet-otter", path: "/home/dev/.cove/worktrees/harbor/quiet-otter" });
    const after = h.snap();
    expect(placeOf(after, { machine: MINI, repo: "harbor", branch: "quiet-otter" })).toEqual({ name: "quiet-otter", path: "/home/dev/.cove/worktrees/harbor/quiet-otter" });
    expect(after.sessions.find((s) => s.id === made.scopedId)).toMatchObject({ machine: MINI, repo: "harbor", branch: "quiet-otter", agent: "claude" });
  });
});

describe("two projects of one name on a device", () => {
  test("each is its own: by its id its checkouts, its target, where the session goes and where a new worktree goes", async () => {
    const h = await setup();
    // A fork cloned elsewhere, also called harbor, also on main.
    h.wire.hub.state.fs.set("/home/dev/forks/harbor", { path: "/home/dev/forks/harbor", kind: "dir", mtime: NOW, branches: [{ name: "main" }] });
    const fork = await h.run(addRepoOp(h.runtime, HUB_ID, MINI_ID, "/home/dev/forks/harbor"));
    const snap = h.snap();
    const [first, second] = projectsOn(snap, MINI).filter((p) => p.name === "harbor");
    if (!first || !second) throw new Error("two harbors on the Mac mini");
    expect([first.id, second.id]).toEqual([HARBOR, fork.id]);
    expect(checkoutsOf(snap, second).map((c) => [c.branch, c.path])).toEqual([["main", "/home/dev/forks/harbor"]]);
    expect(checkoutsOf(snap, first)).toHaveLength(4);

    const target = mainTarget(snap, second);
    expect(target).toEqual({ machine: MINI, repo: "harbor", branch: "main", project: fork.id });
    expect(placed(snap, target)).toBe(true);
    expect(isMain(snap, target)).toBe(true);
    expect(startFrom(snap, { kind: "project", machine: MINI, repo: "harbor", project: fork.id }, null).target).toEqual(target);
    expect(placeOf(snap, target)).toEqual({ name: "harbor", path: "/home/dev/forks/harbor" });
    const forkMain = fork.worktrees[0];
    if (!forkMain) throw new Error("the fork's main checkout");
    expect(placeFor(h.workspaces(), MINI_ID, target)).toEqual({ worktree: forkMain.id });
    expect(placeFor(h.workspaces(), MINI_ID, mainTarget(snap, first))).toEqual({ worktree: "0190a8f0-0000-7000-8000-000000000101" });

    const { fresh } = freshFor(snap, second, target, 0);
    expect(fresh.base).toBe("main");
    expect(placeFor(h.workspaces(), MINI_ID, freshTarget(snap, second, fresh))).toMatchObject({ new_worktree: { workspace: fork.id } });
  });
});

describe("the new-worktree form's branches on a hub", () => {
  test("every page of repo/branches: the local ones, then the remote ones; the form's checks and remote checkouts follow them", async () => {
    const h = await setup();
    h.wire.hub.state.fs.set("/home/dev/code/harbor", {
      path: "/home/dev/code/harbor",
      kind: "dir",
      mtime: NOW,
      branches: [{ name: "main" }, { name: "release/2.4" }, { name: "origin/main", remote: "origin" }, { name: "origin/feat/webhooks", remote: "origin" }],
    });
    const got = await h.run(branchesOp(h.runtime, HUB_ID, HARBOR, { limit: 2 }));
    expect(got).toEqual({ branches: ["chore/deps", "feat/export-csv", "fix/retry-backoff", "main", "release/2.4"], remote: ["origin/feat/webhooks"] });
    const snap = h.snap();
    const base = project(snap, MINI, "harbor");
    if (!base.git) throw new Error("harbor is a git project");
    const harbor = { ...base, git: { ...base.git, ...got } };
    expect(formCheck(snap, harbor, { name: "x", mode: "new", branch: "release/2.4", base: "main" }).branch).toBe("exists");
    const remote = freshTarget(snap, harbor, { name: "webhooks", mode: "checkout", branch: "origin/feat/webhooks", base: "" });
    expect(remote.branch).toBe("feat/webhooks");
    expect(placeFor(h.workspaces(), MINI_ID, remote)).toEqual({ new_worktree: { workspace: HARBOR, name: "webhooks", branch: { existing: "origin/feat/webhooks" } } });
  });
});

describe("“Import Project…” on a hub", () => {
  test("the device's folders with the imported ones marked; one taken is a project, its main checkout the target", async () => {
    const h = await setup();
    const folders = hubFolders(h.runtime, HUB_ID, MINI_ID);
    const code = await h.run(folders.browse("/home/dev/code"));
    expect(code.items.map((i) => [i.name, i.isRepo, i.imported])).toEqual([
      ["compass", true, false],
      ["harbor", true, true],
    ]);
    const home = await h.run(folders.browse(undefined));
    expect(home.imported).toBe(false);
    expect((await h.run(folders.browse("/home/dev/code/harbor"))).imported).toBe(true);
    const compass = await h.run(folders.add("/home/dev/code/compass"));
    expect(compass).toEqual(at(h.snap(), MINI, "compass", "main"));
    expect(placeOf(h.snap(), compass)).toEqual({ name: "compass", path: "/home/dev/code/compass" });
    expect(await h.run(folders.add("/home/dev/notes"))).toEqual(at(h.snap(), MINI, "notes", ""));
    expect((await h.run(folders.browse("/home/dev/code"))).items.find((i) => i.name === "compass")?.imported).toBe(true);
  });

  test("an optional home path opens the parent and creation imports exactly one plain folder", async () => {
    const h = await setup();
    const folders = hubFolders(h.runtime, HUB_ID, MINI_ID);
    const code = await h.run(folders.browse("~/code"));
    expect(code.path).toBe("/home/dev/code");
    const target = await h.run(folders.add(`${code.path}/ledger`, true));
    expect(target).toEqual(at(h.snap(), MINI, "ledger", ""));
    expect(placeOf(h.snap(), target)).toEqual({ name: "ledger", path: "/home/dev/code/ledger" });
    const collision = await h.run(folders.add(`${code.path}/ledger`, true)).catch((e: unknown) => e);
    expect(collision).toMatchObject({ name: "file_exists" });
    expect((await h.run(folders.browse("~/code"))).items.find((item) => item.name === "ledger")).toMatchObject({ isRepo: false, imported: true });
  });

  test("a device that is off says so", async () => {
    const h = await setup(["offline-node"]);
    const off = h.snap().machines.find((m) => m.status === "offline");
    if (!off) throw new Error("no offline device");
    const folders = hubFolders(h.runtime, HUB_ID, off.id.slice(HUB_ID.length + 1));
    const failed = await h.run(folders.browse(undefined)).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(CoveError);
    expect((failed as CoveError).name).toBe("host_unreachable");
  });
});

describe("a new session's launch settings", () => {
  test("device launch settings supply the mode without selecting a model", async () => {
    const h = await setup();
    const hosts = await h.run(fetchDomainHosts(h.runtime, HUB_ID));
    const launch = hostAgentsFor(hosts, h.device(MINI_ID)?.node?.host_id).find((a) => a.id === "claude-code")?.config;
    if (!launch) throw new Error("no launch settings for Claude Code on the Mac mini");
    const start = launchConfig(launch, {});
    expect(start.values).toEqual({});
    const pills = configPills(start.config, launch);
    expect(pills.left.map((o) => o.id)).toEqual(["mode"]);
    expect(pills.model.model.value).toBeUndefined();
  });

  test("permission picks reset across devices or agents", () => {
    let picks = picksAt({ key: "", values: {} }, "mini\nclaude-code");
    picks = pick(picks, "mode", "plan");
    expect(picksAt(picks, "mini\nclaude-code").values).toEqual({ mode: "plan" });
    picks = picksAt(picks, "mini\ncodex");
    expect(picks.values).toEqual({});
    picks = picksAt(picks, "mini\nclaude-code");
    expect(picks.values).toEqual({});
  });
});
