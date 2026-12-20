// Continuing archived sessions on a real Postgres (PGlite by default), with a scripted aggregator.

import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { isJsonObject, type JsonObject, type Session, SessionSchema, SessionSummarySchema } from "@agent-bridge/protocol";
import { PostgresAbpStore } from "../../../src/hub/db/abp-store/store.js";
import { insertDevice } from "../../../src/hub/db/repos/devices.js";
import { insertNode } from "../../../src/hub/db/repos/nodes.js";
import { sessionLocation } from "../../../src/hub/db/repos/session-location.js";
import { archiveSession, insertSession } from "../../../src/hub/db/repos/session-writes.js";
import { replaceWorkspaces } from "../../../src/hub/db/repos/workspaces.js";
import { cliParams } from "../../../src/hub/gateway/cli-params.js";
import { jsonObject, type NodeAnswer } from "../../../src/hub/handlers/context.js";
import { insertProvider, removeProvider } from "../../../src/hub/services/repo.js";
import type { HubAbp, HubAbpMethod, SessionCaller, SessionDeps } from "../../../src/hub/sessions/deps.js";
import { launchParams } from "../../../src/hub/sessions/launch-params.js";
import { InFlightLaunches } from "../../../src/hub/sessions/launches.js";
import { sessionResume, sessionResumePreview } from "../../../src/hub/sessions/resume.js";
import { COVE_EXT } from "../../../src/hub/stamp.js";
import type { ReportedWorkspace } from "../../../src/ops/types/checkout.js";
import type { SqlDatabase } from "../../../src/platform/db.js";
import { openSchemaDatabase, type TestDatabase } from "../../db/database.js";
import { testSecretBox } from "../support/fakes.js";

let nowMs = Date.parse("2026-12-07T09:00:00.000Z");
const clock = { now: () => new Date(nowMs) };
const OPENED = new Date(nowMs).toISOString();
let harness: TestDatabase;
let db: SqlDatabase;
let counter = 0;
const newId = () => `id-${String(++counter).padStart(6, "0")}`;
const caller: SessionCaller = { actor: { kind: "device", device: "d1" } };
const primary = { id: "wt-main", name: "project", path: "/work/project", branch: "main", main: true, live_sessions: 0 };
const feature = { id: "wt-feature", name: "feature", path: "/work/feature", branch: "feature-x", main: false, live_sessions: 0 };
const workspace: ReportedWorkspace = {
  id: "ws1",
  device: "d1",
  kind: "git",
  name: "project",
  path: primary.path,
  worktrees: [primary, feature],
  local_branches: [primary.branch, feature.branch],
};

function session(id: string): Session {
  return SessionSchema.parse({
    id,
    agent: { id: "codex", name: "Codex", support: "supported" },
    source: "terminal",
    state: { presence: "starting", activity: "unknown", since: OPENED, fresh: true },
    created_at: OPENED,
    updated_at: OPENED,
    last_activity_at: OPENED,
  });
}

class ScriptedAbp implements HubAbp {
  readonly calls: { method: HubAbpMethod; params: JsonObject }[] = [];
  readonly answers: ((params: JsonObject) => Promise<NodeAnswer> | NodeAnswer)[] = [];

  async call(method: HubAbpMethod, params: JsonObject): Promise<NodeAnswer> {
    this.calls.push({ method, params });
    const next = this.answers.shift();
    return next === undefined ? { kind: "ok", result: {} } : next(params);
  }
}

const nodesOk: SessionDeps["nodes"] = { call: async () => ({ kind: "ok", result: {} }) };

const deps = (abp: ScriptedAbp, launches = new InFlightLaunches(clock), nodes: SessionDeps["nodes"] = nodesOk): SessionDeps & { online: (d: string) => boolean } => ({
  db,
  clock,
  newId,
  nodes,
  abp,
  launches,
  online: (d) => d === "d1",
});

async function archived(id: string, worktree: string, branch: string, checkoutPath?: string): Promise<void> {
  await insertSession(db, { id, device: "d1", created_by: caller.actor, worktree_id: worktree, subdir: "pkg" }, clock.now());
  await archiveSession(db, id, clock.now());
  await new PostgresAbpStore(db).putSummary(
    SessionSummarySchema.parse({
      id,
      agent: { id: "codex", name: "Codex", support: "supported" },
      source: "terminal",
      workspace: { id: workspace.id, name: workspace.name, branch },
      ...(checkoutPath === undefined ? {} : { ext: { [COVE_EXT]: { checkout: { workspace: workspace.id, path: checkoutPath, branch } } } }),
      state: { presence: "exited", activity: "idle", since: OPENED, fresh: true },
      created_at: OPENED,
      updated_at: OPENED,
      last_activity_at: OPENED,
      archived_at: OPENED,
      pending_interactions: 0,
      pending_inputs: 0,
      read_only: false,
    }),
  );
}

beforeAll(async () => {
  harness = await openSchemaDatabase();
  db = harness.db;
  const now = clock.now();
  await insertDevice(db, { id: "d1", hardware_id: "hw-d1", name: "d1", platform: "macos" }, now);
  await insertNode(db, { device_id: "d1", host_id: "host-d1", version: "0.1.0", protocol: 1, install: "direct" }, now);
  await replaceWorkspaces(db, "d1", [workspace], now);
  await archived("s-here", "wt-main", "main");
  await archived("s-gone", "wt-gone", "removed-branch");
  await archived("s-offline", feature.id, feature.branch, feature.path);
  await insertSession(db, { id: "s-live", device: "d1", created_by: caller.actor }, now);
});

afterAll(async () => {
  await harness.close();
});

async function registerProvider(id: string, agent: string, name: string) {
  const sealed = { ...testSecretBox.seal(id, "{}"), hint: null };
  await insertProvider(db, { id, agent, name, config_text: "", sealed }, clock.now());
}

test("CLI create and resume resolve an active provider name within the target agent, with exact IDs first", async () => {
  await registerProvider("p-claude", "claude-code", "DeepSeek");
  await registerProvider("p-old", "codex", "DeepSeek");
  await removeProvider(db, "p-old", clock.now());
  await registerProvider("p-codex", "codex", "DeepSeek");
  await registerProvider("p-collision", "codex", "p-claude");
  const principal = { kind: "person", device: "d1" } as const;
  const d = deps(new ScriptedAbp());
  const create = (agent: string, service: string) => cliParams(d, principal, "session/create", { request_id: "new", agent, service, place: { cwd: primary.path } });
  expect(await create("claude-code", "DeepSeek")).toMatchObject({ ok: true, value: { service: "p-claude" } });
  expect(await create("codex", "DeepSeek")).toMatchObject({ ok: true, value: { service: "p-codex" } });
  expect(await create("codex", "p-claude")).toMatchObject({ ok: true, value: { service: "p-claude" } });
  const base = { session: "s-here", request_id: "resume-service" };
  const resume = (service: string | null, mode = "bypass") => cliParams(d, principal, "session/resume", { ...base, service, config: { mode, model: "m" } });
  expect(await resume("DeepSeek")).toEqual({ ok: true, value: { ...base, service: "p-codex", config: { mode: "full-access", model: "m" } } });
  expect(await resume("DeepSeek", "read-only")).toEqual({ ok: true, value: { ...base, service: "p-codex", config: { mode: "read-only", model: "m" } } });
  expect(await resume(null)).toMatchObject({ ok: true, value: { service: null } });
  expect(await create("codex", "deepseek")).toMatchObject({ ok: true, value: { service: "deepseek" } });
  expect(await create("agy", "DeepSeek")).toMatchObject({ ok: true, value: { service: "DeepSeek" } });
  expect(await sessionResume(d, { ...base, service: "DeepSeek" })).toEqual({ ok: false, error: "not_found" });
  expect(await sessionResume(d, { ...base, service: "p-claude" })).toEqual({ ok: false, error: "service_not_for_agent" });
  expect(await sessionResume(d, { ...base, service: "p-old" })).toEqual({ ok: false, error: "service_removed" });
});

test("CLI resume resolves bypass against the archived agent while preserving other config", async () => {
  const principal = { kind: "person", device: "d1" } as const;
  const base = { session: "s-here", request_id: "resume-cli" };
  const resolve = (params: JsonObject) => cliParams(deps(new ScriptedAbp()), principal, "session/resume", params);
  expect(await resolve({ ...base, config: { mode: "bypass", model: "m" } })).toEqual({ ok: true, value: { ...base, config: { mode: "full-access", model: "m" } } });
  expect(await resolve(base)).toEqual({ ok: true, value: base });
  const explicit = { ...base, config: { mode: "read-only" } };
  expect(await resolve(explicit)).toEqual({ ok: true, value: explicit });
});

describe("session/resume_preview", () => {
  test("uses only the offline node's last checkout and local branch report", async () => {
    const abp = new ScriptedAbp();
    const callNode = mock(async (): Promise<NodeAnswer> => ({ kind: "unreachable" }));
    const offline = { ...deps(abp), online: () => false, nodes: { call: callNode } };
    const preview = () => sessionResumePreview(offline, { session: "s-offline" });
    const base = { device_online: false, service_removed: false };
    const withoutCheckout = { ...workspace, worktrees: [primary] };
    try {
      expect(await preview()).toEqual({ ok: true, value: { result: { ...base, needs: "ready" } } });
      await replaceWorkspaces(db, "d1", [{ ...workspace, worktrees: [primary, { ...feature, branch: "switched" }] }], clock.now());
      expect(await preview()).toEqual({ ok: true, value: { result: { ...base, needs: "ready" } } });
      await replaceWorkspaces(db, "d1", [withoutCheckout], clock.now());
      expect(await preview()).toEqual({ ok: true, value: { result: { ...base, needs: "checkout", branch: feature.branch } } });
      await replaceWorkspaces(db, "d1", [{ ...withoutCheckout, local_branches: [primary.branch] }], clock.now());
      expect(await preview()).toEqual({ ok: true, value: { result: { ...base, needs: "location", branch: feature.branch } } });
      expect(callNode).not.toHaveBeenCalled();
      expect(abp.calls).toEqual([]);
    } finally {
      await replaceWorkspaces(db, "d1", [workspace], clock.now());
    }
  });

  test("ready when the worktree is still there; location when it went with its branch", async () => {
    const abp = new ScriptedAbp();
    expect(await sessionResumePreview(deps(abp), { session: "s-here" })).toEqual({ ok: true, value: { result: { needs: "ready", device_online: true, service_removed: false } } });
    expect(await sessionResumePreview(deps(abp), { session: "s-gone" })).toEqual({
      ok: true,
      value: { result: { needs: "location", branch: "removed-branch", device_online: true, service_removed: false } },
    });
  });

  test("preview and resume both reject a session that has not been archived", async () => {
    const abp = new ScriptedAbp();
    expect(await sessionResumePreview(deps(abp), { session: "s-live" })).toEqual({ ok: false, error: "already_live" });
    expect(await sessionResume(deps(abp), { request_id: "r-live", session: "s-live" })).toEqual({ ok: false, error: "already_live" });
    expect(abp.calls).toEqual([]);
  });
});

describe("session/resume", () => {
  test("the branch went: location_required with the branch, nothing launched", async () => {
    const abp = new ScriptedAbp();
    expect(await sessionResume(deps(abp), { request_id: "r-gone", session: "s-gone" })).toEqual({ ok: false, error: "location_required", data: { branch: "removed-branch" } });
    expect(await sessionResume(deps(abp), { request_id: "r-gone-2", session: "s-gone", location: "main" })).toEqual({ ok: false, error: "not_resumable" });
    expect(abp.calls).toEqual([]);
  });

  test("continues in its old subdir, then the row opens again and ABP's archive mark goes", async () => {
    const launches = new InFlightLaunches(clock);
    const abp = new ScriptedAbp();
    const asked: unknown[] = [];
    abp.answers.push(async (params) => {
      const ext = params.ext;
      const launch = isJsonObject(ext) && isJsonObject(ext._cove) ? String(ext._cove.launch) : "";
      asked.push(await launchParams({ db, launches, secretBox: testSecretBox }, "d1", { session: "s-here", launch_id: launch }));
      asked.push(await launchParams({ db, launches, secretBox: testSecretBox }, "d1", { session: "s-gone", launch_id: launch }));
      return { kind: "ok", result: jsonObject({ session: session("s-here") }) };
    });
    nowMs += 60_000;
    const out = await sessionResume(deps(abp, launches), { request_id: "r-here", session: "s-here", service: null, config: { model: "o4" } });
    expect(out.ok && out.value.effects).toEqual({ sessions: ["s-here"] });
    expect(asked).toEqual([
      { ok: true, value: { subdir: "pkg", worktree: "wt-main", env: {} } },
      { ok: false, error: "forbidden" },
    ]);
    expect(abp.calls.map((c) => c.method)).toEqual(["session/resume", "session/set_meta"]);
    expect(abp.calls[0]?.params).toMatchObject({ session: "s-here", config: { model: "o4" }, idempotency_key: "r-here" });
    expect(abp.calls[1]?.params).toMatchObject({ session: "s-here", archived: false });
    expect(await sessionLocation(db, "s-here")).toMatchObject({ archived_at: null, worktree_id: "wt-main" });
    const opened = await db.query("select opened_at from sessions where id = 's-here'");
    expect(new Date(String(opened.rows[0]?.opened_at)).getTime()).toBe(nowMs);
  });

  test("a launch the node refused leaves it archived", async () => {
    await archiveSession(db, "s-here", clock.now());
    const abp = new ScriptedAbp();
    abp.answers.push(() => ({ kind: "error", name: "launch_failed", data: { name: "launch_failed", retryable: false } }));
    expect(await sessionResume(deps(abp), { request_id: "r-fail", session: "s-here" })).toEqual({ ok: false, error: "launch_failed" });
    expect((await sessionLocation(db, "s-here"))?.archived_at).not.toBeNull();
    expect(await sessionResume(deps(abp), { request_id: "r-service", session: "s-here", service: "svc-1" })).toEqual({ ok: false, error: "not_found" });
  });

  test("asks the node to open the archived session before ABP resumes it", async () => {
    const order: string[] = [];
    const nodes: SessionDeps["nodes"] = {
      call: async (_device, op) => {
        order.push(op);
        return { kind: "ok", result: {} };
      },
    };
    const abp = new ScriptedAbp();
    abp.answers.push(() => {
      order.push("session/resume");
      return { kind: "ok", result: jsonObject({ session: session("s-here") }) };
    });
    const out = await sessionResume(deps(abp, new InFlightLaunches(clock), nodes), { request_id: "r-open", session: "s-here" });
    expect(out.ok).toBe(true);
    expect(order).toEqual(["session/open", "session/resume"]);
  });

  test("a node that cannot open the archived session leaves it archived and launches nothing", async () => {
    await archiveSession(db, "s-here", clock.now());
    const nodes: SessionDeps["nodes"] = { call: async () => ({ kind: "error", name: "unknown_session", data: { name: "unknown_session", retryable: false } }) };
    const abp = new ScriptedAbp();
    expect(await sessionResume(deps(abp, new InFlightLaunches(clock), nodes), { request_id: "r-unopen", session: "s-here" })).toEqual({ ok: false, error: "unknown_session" });
    expect(abp.calls).toEqual([]);
    expect((await sessionLocation(db, "s-here"))?.archived_at).not.toBeNull();
  });
});

test("offline Windows resume matches a checkout and worktree by the device platform", async () => {
  const now = clock.now();
  await insertDevice(db, { id: "d3", hardware_id: "hw-d3", name: "PC", platform: "windows" }, now);
  await insertNode(db, { device_id: "d3", host_id: "host-d3", version: "0.1.0", protocol: 1, install: "direct" }, now);
  const winWorkspace: ReportedWorkspace = {
    id: "ws-win",
    device: "d3",
    kind: "git",
    name: "Project",
    path: "C:\\Work\\Project",
    worktrees: [
      { id: "wt-win-main", name: "Project", path: "C:\\Work\\Project", branch: "main", main: true, live_sessions: 0 },
      { id: "wt-win-feature", name: "Feature", path: "C:\\Work\\Feature", branch: "feature-x", main: false, live_sessions: 0 },
    ],
    local_branches: ["main", "feature-x"],
  };
  await replaceWorkspaces(db, "d3", [winWorkspace], now);
  const id = "s-win-offline";
  await insertSession(db, { id, device: "d3", created_by: caller.actor, worktree_id: "wt-win-feature", subdir: "pkg" }, now);
  await archiveSession(db, id, now);
  await new PostgresAbpStore(db).putSummary(
    SessionSummarySchema.parse({
      id,
      agent: { id: "codex", name: "Codex", support: "supported" },
      source: "terminal",
      workspace: { id: winWorkspace.id, name: winWorkspace.name, branch: "feature-x" },
      ext: { [COVE_EXT]: { checkout: { workspace: "old-ws-id", path: "c:/work/feature", project_path: "c:\\WORK\\project", branch: "feature-x" } } },
      state: { presence: "exited", activity: "idle", since: OPENED, fresh: true },
      created_at: OPENED,
      updated_at: OPENED,
      last_activity_at: OPENED,
      archived_at: OPENED,
      pending_interactions: 0,
      pending_inputs: 0,
      read_only: false,
    }),
  );
  const offline = { ...deps(new ScriptedAbp()), online: () => false };
  expect(await sessionResumePreview(offline, { session: id })).toEqual({
    ok: true,
    value: { result: { needs: "ready", device_online: false, service_removed: false } },
  });
});
