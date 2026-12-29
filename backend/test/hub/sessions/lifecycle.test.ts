// Making, forking and archiving sessions on a real Postgres (PGlite by default), with a scripted node and aggregator.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isJsonObject, type JsonObject, type JsonValue, type Session, SessionSchema, SessionSummarySchema } from "@agent-bridge/protocol";
import { WatchedStore } from "../../../src/hub/db/abp-store/watched.js";
import { replaceAgents } from "../../../src/hub/db/repos/agents.js";
import { insertDevice } from "../../../src/hub/db/repos/devices.js";
import { sessionsUsing } from "../../../src/hub/db/repos/files.js";
import { insertNode } from "../../../src/hub/db/repos/nodes.js";
import { claimRequest, getRequest, markDispatched, markUnknown, settleRequest } from "../../../src/hub/db/repos/requests.js";
import { sessionLocation } from "../../../src/hub/db/repos/session-location.js";
import { reserveSessionName, resolveSessionRef } from "../../../src/hub/db/repos/session-names.js";
import { archiveSession, insertSession, topicOfSession } from "../../../src/hub/db/repos/session-writes.js";
import { deleteTopic, gatherTopic, insertTopic } from "../../../src/hub/db/repos/topics.js";
import { replaceWorkspaces } from "../../../src/hub/db/repos/workspaces.js";
import { nodeDownload } from "../../../src/hub/files/access.js";
import { LocalAttachmentStore } from "../../../src/hub/files/store.js";
import { Uploads } from "../../../src/hub/files/uploads.js";
import { cliParams } from "../../../src/hub/gateway/cli-params.js";
import { cliCreateParams, cliRepoBranchesParams, cliWorktreeCreateParams } from "../../../src/hub/gateway/cli-places.js";
import { paramsHash } from "../../../src/hub/gateway/requests.js";
import { type CallRequest, jsonObject, type NodeAnswer, type NodeCalls, type NodeOp } from "../../../src/hub/handlers/context.js";
import { archiveEnded, hasEnded } from "../../../src/hub/sessions/archive.js";
import { sessionCreate } from "../../../src/hub/sessions/create.js";
import type { HubAbp, HubAbpMethod, SessionCaller, SessionDeps } from "../../../src/hub/sessions/deps.js";
import { prepareFork, recordFork } from "../../../src/hub/sessions/fork.js";
import { launchParams } from "../../../src/hub/sessions/launch-params.js";
import { InFlightLaunches } from "../../../src/hub/sessions/launches.js";
import { sessionResume } from "../../../src/hub/sessions/resume.js";
import { COVE_EXT } from "../../../src/hub/stamp.js";
import { worktreeNameFor } from "../../../src/ops/index.js";
import type { SqlDatabase } from "../../../src/platform/db.js";
import { REQUEST_KEEP_MS } from "../../../src/shared/constants.js";
import { openSchemaDatabase, type TestDatabase } from "../../db/database.js";
import { testSecretBox } from "../support/fakes.js";

const nowMs = Date.parse("2026-12-07T09:00:00.000Z");
const clock = { now: () => new Date(nowMs) };
const NOW = new Date(nowMs).toISOString();
let harness: TestDatabase;
let db: SqlDatabase;
let root: string;
let counter = 0;
const newId = () => `id-${String(++counter).padStart(6, "0")}`;
const caller: SessionCaller = { actor: { kind: "device", device: "phone", client: "c1" } };
const scope = "c:c1";

function session(id: string): Session {
  return SessionSchema.parse({
    id,
    host: { id: "host-d1", name: "d1" },
    agent: { id: "claude-code", name: "Claude Code", support: "supported" },
    source: "terminal",
    state: { presence: "starting", activity: "unknown", since: NOW, fresh: true },
    created_at: NOW,
    updated_at: NOW,
    last_activity_at: NOW,
  });
}

/** A node that remembers request ids the way the real one does: a repeated id gets the first answer. */
class ScriptedNode implements NodeCalls {
  made = 0;
  readonly sent: JsonObject[] = [];
  /** Whether a made worktree is still as it was made, so `worktree/discard` takes it away. */
  untouched = false;
  readonly discards: JsonValue[] = [];
  readonly #ledger = new Map<string, NodeAnswer>();

  async call(_device: string, op: NodeOp, params: JsonValue, request?: CallRequest): Promise<NodeAnswer> {
    if (op === "session/open") return { kind: "ok", result: {} };
    if (op === "worktree/discard") {
      this.discards.push(params);
      const made = isJsonObject(params) ? String(params.made_by) : "";
      if (this.untouched) this.#ledger.delete(made);
      return { kind: "ok", result: { discarded: this.untouched } };
    }
    const remembered = request === undefined ? undefined : this.#ledger.get(request.request_id);
    if (remembered !== undefined) return remembered;
    if (op !== "worktree/create" || !isJsonObject(params)) return { kind: "error", name: "invalid_params", data: {} };
    this.made += 1;
    this.sent.push(params);
    const name = String(params.name);
    const wanted = isJsonObject(params.branch) ? params.branch : {};
    const branch = String(wanted.existing ?? wanted.new ?? name);
    const answer: NodeAnswer = {
      kind: "ok",
      result: { worktree: { id: `wt-${this.made}`, name, path: `/worktrees/project/${name}`, branch, main: false, live_sessions: 0 } },
    };
    if (request !== undefined) this.#ledger.set(request.request_id, answer);
    return answer;
  }
}

/** An aggregator that answers each call with the next scripted answer, and lets a test look in on the way. */
class ScriptedAbp implements HubAbp {
  readonly calls: { method: HubAbpMethod; params: JsonObject }[] = [];
  readonly answers: ((params: JsonObject) => Promise<NodeAnswer> | NodeAnswer)[] = [];

  async call(method: HubAbpMethod, params: JsonObject): Promise<NodeAnswer> {
    this.calls.push({ method, params });
    const next = this.answers.shift();
    return next === undefined ? { kind: "ok", result: {} } : next(params);
  }
}

function deps(node: ScriptedNode, abp: ScriptedAbp, launches = new InFlightLaunches(clock)): SessionDeps {
  return { db, clock, newId, nodes: node, abp, launches };
}

const started = (id: string) => (): NodeAnswer => ({ kind: "ok", result: jsonObject({ session: session(id) }) });

type CreateParams = Parameters<typeof sessionCreate>[2];

function createParams(over: Partial<CreateParams> = {}): CreateParams {
  return { request_id: `req-${++counter}`, device: "d1", agent: "claude-code", place: { worktree: "wt-main" }, ...over };
}

async function claimed(requestId: string): Promise<CallRequest> {
  await claimRequest(db, { scope, request_id: requestId, op: "_cove/session/create", params_hash: paramsHash(null), expires_at: new Date(nowMs + REQUEST_KEEP_MS) }, clock.now());
  return { scope, request_id: requestId };
}

function cove(params: JsonObject | undefined): JsonObject {
  const ext = params?.ext;
  const value = isJsonObject(ext) ? ext._cove : undefined;
  if (!isJsonObject(value)) throw new Error("no ext._cove");
  return value;
}

async function uploadSpec(text: string) {
  const store = new LocalAttachmentStore(root);
  const uploads = new Uploads({ db, clock, newId, store });
  const bytes = new TextEncoder().encode(text);
  const opened = await uploads.create({ name: "spec.md", mime: "text/markdown", size: bytes.length });
  if (!opened.ok) throw new Error(opened.error);
  async function* spec() {
    yield bytes;
  }
  const done = await uploads.append(opened.value.upload, 0, spec());
  if (!done.ok || !done.value.done) throw new Error("upload not done");
  return { store, ref: done.value.file.ref };
}

beforeAll(async () => {
  harness = await openSchemaDatabase();
  db = harness.db;
  root = await mkdtemp(join(tmpdir(), "cove-lifecycle-"));
  const now = clock.now();
  for (const id of ["d1", "d2"]) {
    await insertDevice(db, { id, hardware_id: `hw-${id}`, name: id, platform: "macos" }, now);
    await insertNode(db, { device_id: id, host_id: `host-${id}`, version: "0.1.0", protocol: 1, install: "direct" }, now);
  }
  await insertDevice(db, { id: "d3", hardware_id: "hw-d3", name: "Windows PC", platform: "windows" }, now);
  await insertNode(db, { device_id: "d3", host_id: "host-d3", version: "0.1.0", protocol: 1, install: "direct" }, now);
  await replaceWorkspaces(
    db,
    "d1",
    [
      { id: "outer", device: "d1", kind: "dir", name: "outer", path: "/work", worktrees: [] },
      {
        id: "ws1",
        device: "d1",
        kind: "git",
        name: "project",
        path: "/work/project",
        worktrees: [
          { id: "wt-main", name: "project", path: "/work/project", branch: "main", main: true, live_sessions: 0 },
          { id: "wt-topic", name: "topic", path: "/worktrees/project/topic", branch: "topic", main: false, live_sessions: 0 },
          { id: "wt-detached", name: "detached", path: "/worktrees/project/detached", detached: true, main: false, live_sessions: 0 },
          { id: "wt-twin-a", name: "twin", path: "/worktrees/a/twin", branch: "twin-a", main: false, live_sessions: 0 },
          { id: "wt-twin-b", name: "twin", path: "/worktrees/b/twin", branch: "twin-b", main: false, live_sessions: 0 },
        ],
      },
    ],
    now,
  );
  await replaceWorkspaces(db, "d2", [{ id: "ws2", device: "d2", kind: "dir", name: "notes", path: "/notes", worktrees: [] }], now);
  await replaceWorkspaces(
    db,
    "d3",
    [
      {
        id: "win-ws",
        device: "d3",
        kind: "git",
        name: "Project",
        path: "C:\\Users\\Me\\Project",
        worktrees: [
          { id: "wt-win-main", name: "Project", path: "C:\\Users\\Me\\Project", branch: "main", main: true, live_sessions: 0 },
          { id: "wt-win-topic", name: "Topic", path: "C:\\Users\\Me\\worktrees\\Project\\topic", branch: "topic", main: false, live_sessions: 0 },
        ],
      },
    ],
    now,
  );
});

afterAll(async () => {
  await harness.close();
  await rm(root, { recursive: true, force: true });
});

describe("cliCreateParams", () => {
  const principal = { kind: "person" as const, device: "d1" };
  const base = { request_id: "req-from-cli", agent: "echo" };
  const cases: { label: string; params: JsonObject; expected: Awaited<ReturnType<typeof cliCreateParams>> }[] = [
    ...["claude-code", "codex", "agy"].map((agent) => ({
      label: `leave the default mode for ${agent} to session creation`,
      params: { agent, place: { workspace: "ws1" } },
      expected: { ok: true as const, value: { ...base, agent, device: "d1", place: { workspace: "ws1" } } },
    })),
    {
      label: "resolve an explicit bypass alias and keep the selected model",
      params: { agent: "codex", place: { workspace: "ws1" }, config: { mode: "bypass", model: "fast" } },
      expected: { ok: true, value: { ...base, agent: "codex", device: "d1", place: { workspace: "ws1" }, config: { mode: "full-access", model: "fast" } } },
    },
    { label: "closest nested root", params: { place: { cwd: "/work/project/src" } }, expected: { ok: true, value: { ...base, device: "d1", place: { worktree: "wt-main" }, subdir: "src" } } },
    {
      label: "a new worktree from the directory's branch",
      params: { place: { cwd: "/work/project/src", new_worktree: { name: "fix" } } },
      expected: { ok: true, value: { ...base, device: "d1", place: { new_worktree: { workspace: "ws1", name: "fix", branch: { base: "main" } } } } },
    },
    {
      label: "a new branch from a named base",
      params: { place: { cwd: "/work/project", new_worktree: { branch: { new: "fix/a", base: "tag" } } } },
      expected: { ok: true, value: { ...base, device: "d1", place: { new_worktree: { workspace: "ws1", branch: { new: "fix/a", base: "tag" } } } } },
    },
    {
      label: "an existing branch",
      params: { place: { cwd: "/worktrees/project/topic", new_worktree: { branch: { existing: "origin/fix" } } } },
      expected: { ok: true, value: { ...base, device: "d1", place: { new_worktree: { workspace: "ws1", branch: { existing: "origin/fix" } } } } },
    },
    {
      label: "a detached checkout leaves the base to the node",
      params: { place: { cwd: "/worktrees/project/detached", new_worktree: {} } },
      expected: { ok: true, value: { ...base, device: "d1", place: { new_worktree: { workspace: "ws1" } } } },
    },
    {
      label: "a worktree of the directory's repository by name",
      params: { place: { cwd: "/work/project/src", worktree: "topic" } },
      expected: { ok: true, value: { ...base, device: "d1", place: { worktree: "wt-topic" } } },
    },
    { label: "a worktree by id", params: { place: { cwd: "/work/project", worktree: "wt-topic" } }, expected: { ok: true, value: { ...base, device: "d1", place: { worktree: "wt-topic" } } } },
    { label: "no worktree of that name", params: { place: { cwd: "/work/project", worktree: "missing" } }, expected: { ok: false, error: "not_found" } },
    { label: "a worktree and a new one", params: { place: { cwd: "/work/project", worktree: "topic", new_worktree: {} } }, expected: { ok: false, error: "invalid_params" } },
    { label: "an app place keeps its meaning", params: { place: { worktree: "wt-topic" } }, expected: { ok: true, value: { ...base, device: "d1", place: { worktree: "wt-topic" } } } },
    {
      label: "explicit local target uses the physical path",
      params: { device: "d1", place: { cwd: "/alias", local_cwd: "/work/project" } },
      expected: { ok: true, value: { ...base, device: "d1", place: { worktree: "wt-main" } } },
    },
    {
      label: "remote target uses its own path",
      params: { device: "d2", place: { cwd: "/notes", local_cwd: "/work/project" } },
      expected: { ok: true, value: { ...base, device: "d2", place: { workspace: "ws2" } } },
    },
    ...[{ new_worktree: {} }, { worktree: "notes" }].map((where) => ({
      label: `${Object.keys(where)[0]} in a plain directory`,
      params: { device: "d2", place: { cwd: "/notes", ...where } },
      expected: { ok: false as const, error: "not_a_repo" as const, data: { message: "/notes is not a git repository, so it has no branches or worktrees" } },
    })),
    { label: "cwd and subdir in a raw call", params: { place: { cwd: "/work/project" }, subdir: "src" }, expected: { ok: false, error: "invalid_params" } },
    { label: "unknown device", params: { device: "missing", place: { cwd: "/work/project" } }, expected: { ok: false, error: "not_found" } },
  ];
  for (const { label, params, expected } of cases) {
    test(label, async () => expect(await cliCreateParams({ db, nodes: new ScriptedNode() }, principal, { ...base, ...params })).toEqual(expected));
  }
});

describe("Windows node directories", () => {
  const remote = { kind: "person" as const, device: "d1" };
  const local = { kind: "person" as const, device: "d3" };
  const base = { request_id: "req-win", agent: "echo" };
  test("cliCreateParams matches drive paths case-insensitively and splits the subdir", async () => {
    expect(await cliCreateParams({ db, nodes: new ScriptedNode() }, remote, { ...base, device: "d3", place: { cwd: "c:\\users\\me\\project\\src" } })).toEqual({
      ok: true,
      value: { ...base, device: "d3", place: { worktree: "wt-win-main" }, subdir: "src" },
    });
    expect(await cliCreateParams({ db, nodes: new ScriptedNode() }, remote, { ...base, device: "d3", place: { cwd: "C:/Users/Me/Project" } })).toEqual({
      ok: true,
      value: { ...base, device: "d3", place: { worktree: "wt-win-main" } },
    });
    expect(await cliCreateParams({ db, nodes: new ScriptedNode() }, remote, { ...base, device: "d3", place: { cwd: "c:/users/me/WORKTREES/project/topic/lib", worktree: "Topic" } })).toEqual({
      ok: true,
      value: { ...base, device: "d3", place: { worktree: "wt-win-topic" } },
    });
  });
  test("cliCreateParams uses local_cwd only for the caller's own Windows device", async () => {
    expect(
      await cliCreateParams({ db, nodes: new ScriptedNode() }, local, {
        ...base,
        device: "d3",
        place: { cwd: "C:\\alias", local_cwd: "C:\\Users\\Me\\Project\\app" },
      }),
    ).toEqual({ ok: true, value: { ...base, device: "d3", place: { worktree: "wt-win-main" }, subdir: "app" } });
    expect(
      await cliCreateParams({ db, nodes: new ScriptedNode() }, remote, {
        ...base,
        device: "d3",
        place: { cwd: "C:\\Users\\Me\\Project", local_cwd: "/work/project" },
      }),
    ).toEqual({ ok: true, value: { ...base, device: "d3", place: { worktree: "wt-win-main" } } });
  });
  test("cliCreateParams refuses relative paths and paths in another platform's syntax", async () => {
    expect(await cliCreateParams({ db, nodes: new ScriptedNode() }, remote, { ...base, device: "d3", place: { cwd: "project\\src" } })).toEqual({ ok: false, error: "invalid_params" });
    expect(await cliCreateParams({ db, nodes: new ScriptedNode() }, remote, { ...base, device: "d3", place: { cwd: "/Users/Me/Project" } })).toEqual({ ok: false, error: "invalid_params" });
    expect(await cliCreateParams({ db, nodes: new ScriptedNode() }, remote, { ...base, place: { cwd: "C:\\Users\\Me\\Project" } })).toEqual({ ok: false, error: "invalid_params" });
    expect(await cliRepoBranchesParams(db, remote, { device: "d3", cwd: "/Users/Me/Project" })).toEqual({ ok: false, error: "invalid_params" });
  });
  test("branches and worktrees resolve Windows directories", async () => {
    expect(await cliRepoBranchesParams(db, remote, { device: "d3", cwd: "C:\\Users\\Me\\Project\\src" })).toEqual({ ok: true, value: { workspace: "win-ws" } });
    expect(await cliWorktreeCreateParams(db, remote, { request_id: "req-win", device: "d3", cwd: "c:/users/me/worktrees/project/topic" })).toEqual({
      ok: true,
      value: { request_id: "req-win", workspace: "win-ws", branch: { base: "topic" } },
    });
  });
});

describe("cliRepoBranchesParams", () => {
  const principal = { kind: "person" as const, device: "d1" };
  const cases: { label: string; params: JsonObject; expected: Awaited<ReturnType<typeof cliRepoBranchesParams>> }[] = [
    { label: "the repository the directory is in", params: { cwd: "/work/project/src", query: "fix", limit: 5 }, expected: { ok: true, value: { workspace: "ws1", query: "fix", limit: 5 } } },
    { label: "another device by name", params: { device: "d2", cwd: "/notes", local_cwd: "/work/project" }, expected: { ok: true, value: { workspace: "ws2" } } },
    { label: "a directory outside every registered one", params: { cwd: "/elsewhere" }, expected: { ok: false, error: "not_found" } },
    { label: "a relative directory", params: { cwd: "work" }, expected: { ok: false, error: "invalid_params" } },
  ];
  for (const { label, params, expected } of cases) {
    test(label, async () => expect(await cliRepoBranchesParams(db, principal, params)).toEqual(expected));
  }
});

describe("cliWorktreeCreateParams", () => {
  const principal = { kind: "person" as const, device: "d1" };
  const requestId = "req-worktree";
  const cases: { label: string; params: JsonObject; expected: Awaited<ReturnType<typeof cliWorktreeCreateParams>> }[] = [
    {
      label: "defaults: from the directory's branch",
      params: { cwd: "/worktrees/project/topic" },
      expected: { ok: true, value: { request_id: requestId, workspace: "ws1", branch: { base: "topic" } } },
    },
    {
      label: "a name and an existing branch",
      params: { cwd: "/work/project", name: "fix", branch: { existing: "origin/fix" } },
      expected: { ok: true, value: { request_id: requestId, workspace: "ws1", name: "fix", branch: { existing: "origin/fix" } } },
    },
    { label: "a name outside the safe characters", params: { cwd: "/work/project", name: "Fix Login" }, expected: { ok: false, error: "invalid_params" } },
    {
      label: "a plain directory",
      params: { device: "d2", cwd: "/notes" },
      expected: { ok: false, error: "not_a_repo", data: { message: "/notes is not a git repository, so it has no branches or worktrees" } },
    },
    { label: "a directory outside every registered one", params: { cwd: "/elsewhere" }, expected: { ok: false, error: "not_found" } },
  ];
  for (const { label, params, expected } of cases) {
    test(label, async () => expect(await cliWorktreeCreateParams(db, principal, { request_id: requestId, ...params })).toEqual(expected));
  }
});

describe("CLI worktree removal", () => {
  const principal = { kind: "person" as const, device: "d1" };
  const remove = (params: JsonObject) => cliParams({ db, nodes: new ScriptedNode() }, principal, "worktree/remove", params);
  test("chooses the current repository and passes force and the resolved ID to the operation", async () => {
    expect(await remove({ cwd: "/work/project/src", worktree: "topic", force: true })).toEqual({ ok: true, value: { worktree: "wt-topic", force: true } });
    expect(await remove({ cwd: "/alias", local_cwd: "/work/project", device: "d1", worktree: "topic" })).toEqual({ ok: true, value: { worktree: "wt-topic" } });
    expect(await remove({ cwd: "/elsewhere", worktree: "topic" })).toEqual({ ok: false, error: "not_found" });
    expect(await remove({ cwd: "/notes", local_cwd: "/work/project", device: "d2", worktree: "topic" })).toMatchObject({ ok: false, error: "not_a_repo" });
  });
  test("worktree rm and create --worktree return the same conflict and ask for the worktree ID", async () => {
    const place = { cwd: "/work/project", worktree: "twin" };
    const removal = await remove(place);
    const creation = await cliParams({ db, nodes: new ScriptedNode() }, principal, "session/create", { request_id: "req-twin", agent: "echo", place });
    expect(removal).toEqual({ ok: false, error: "conflict", data: { message: expect.stringContaining("Use the worktree ID") } });
    expect(creation).toEqual(removal);
  });
  test("IDs work anywhere and respect an explicit device", async () => {
    const target = { worktree: "wt-twin-b" };
    expect(await remove(target)).toEqual({ ok: true, value: target });
    expect(await remove({ ...target, cwd: "/elsewhere" })).toEqual({ ok: true, value: target });
    expect(await remove({ ...target, cwd: "/elsewhere", device: "d2" })).toEqual({ ok: false, error: "not_found" });
  });
});

describe("session/create", () => {
  test("in an existing worktree: stamped, keyed by the request id, then the row", async () => {
    const abp = new ScriptedAbp();
    abp.answers.push(started("s-existing"));
    const params = createParams({ subdir: "app", config: { model: "fast" } });
    const out = await sessionCreate(deps(new ScriptedNode(), abp), caller, params);
    expect(out.ok && out.value.result.session.id).toBe("s-existing");
    expect(out.ok && out.value.effects).toEqual({ sessions: ["s-existing"] });
    const sent = abp.calls[0]?.params;
    expect(sent).toMatchObject({ agent: "claude-code", host: "host-d1", workspace: "wt-main", config: { model: "fast", mode: "bypassPermissions" }, idempotency_key: params.request_id });
    expect(cove(sent)).toEqual({
      created_by: { kind: "device", device: "phone", client: "c1" },
      worktree: "wt-main",
      request_id: params.request_id,
      subdir: "app",
      checkout: { workspace: "ws1", path: "/work/project", branch: "main" },
      launch: expect.any(String),
    });
    expect(await sessionLocation(db, "s-existing")).toEqual({
      id: "s-existing",
      device: "d1",
      name: null,
      workspace_id: "ws1",
      worktree_id: "wt-main",
      subdir: "app",
      archived_at: null,
      service_id: null,
      model_id: null,
      model_effort: null,
      purpose: null,
    });
  });

  test("a device supplies a user title in the create call and receives it in the saved result", async () => {
    const abp = new ScriptedAbp();
    const title = "Login fix";
    const initial = { title, title_source: "user" };
    abp.answers.push(() => ({ kind: "ok", result: jsonObject({ session: { ...session("s-titled"), ...initial } }) }));
    const params = createParams({ title });
    const out = await sessionCreate(deps(new ScriptedNode(), abp), caller, params, await claimed(params.request_id));
    expect(abp.calls).toMatchObject([{ method: "session/create", params: { ...initial, idempotency_key: params.request_id } }]);
    expect(out).toMatchObject({ ok: true, value: { result: { session: initial } } });
    expect(await getRequest(db, scope, params.request_id)).toMatchObject({ state: "done", result: { session: initial } });
  });

  test("a new session respects an explicit permission choice and omits implicit model settings", async () => {
    const abp = new ScriptedAbp();
    abp.answers.push(started("s-mode"));
    const params = createParams({ request_id: "explicit-mode", config: { mode: "plan" } });
    expect((await sessionCreate(deps(new ScriptedNode(), abp), caller, params)).ok).toBe(true);
    expect(abp.calls[0]?.params.config).toEqual({ mode: "plan" });
  });

  test("a place on another device, or a node that is not there, is not found", async () => {
    const abp = new ScriptedAbp();
    expect(await sessionCreate(deps(new ScriptedNode(), abp), caller, createParams({ device: "d2" }))).toEqual({ ok: false, error: "not_found" });
    expect(await sessionCreate(deps(new ScriptedNode(), abp), caller, createParams({ device: "d9" }))).toEqual({ ok: false, error: "not_found" });
    expect(await sessionCreate(deps(new ScriptedNode(), abp), caller, createParams({ place: { new_worktree: { workspace: "ws2" } } }))).toEqual({ ok: false, error: "not_found" });
    expect(abp.calls).toEqual([]);
  });

  test("a new worktree nothing touched and a failed launch: the node takes it away, the launch's own error; run again, it makes the worktree anew", async () => {
    const node = new ScriptedNode();
    node.untouched = true;
    const abp = new ScriptedAbp();
    abp.answers.push(() => ({ kind: "error", name: "launch_failed", data: { name: "launch_failed", retryable: false } }), started("s-anew-wt"));
    const params = createParams({ place: { new_worktree: { workspace: "ws1", name: "anew" } } });
    expect(await sessionCreate(deps(node, abp), caller, params)).toEqual({ ok: false, error: "launch_failed" });
    expect(node.discards).toEqual([{ made_by: `${params.request_id}/worktree` }]);
    const again = await sessionCreate(deps(node, abp), caller, params);
    expect(again.ok && again.value.result.worktree?.id).toBe("wt-2");
    expect(node.made).toBe(2);
  });

  test("a lost answer after a new worktree: the node may still start, so nothing is taken away", async () => {
    const node = new ScriptedNode();
    node.untouched = true;
    const abp = new ScriptedAbp();
    abp.answers.push(() => ({ kind: "lost" }));
    const params = createParams({ place: { new_worktree: { workspace: "ws1", name: "lost" } } });
    expect(await sessionCreate(deps(node, abp), caller, params, await claimed(params.request_id))).toMatchObject({ ok: false, error: "result_unknown" });
    expect(node.discards).toEqual([]);
  });

  test("a new worktree touched since and a failed launch: worktree_created_session_failed; the retry keeps that worktree", async () => {
    const node = new ScriptedNode();
    const abp = new ScriptedAbp();
    abp.answers.push(() => ({ kind: "error", name: "launch_failed", data: { name: "launch_failed", retryable: false } }), started("s-new-wt"));
    const params = createParams({ place: { new_worktree: { workspace: "ws1", name: "feature" } } });
    expect(await sessionCreate(deps(node, abp), caller, params)).toEqual({
      ok: false,
      error: "worktree_created_session_failed",
      data: { worktree: { id: "wt-1", name: "feature", path: "/worktrees/project/feature", branch: "feature", main: false, live_sessions: 0 } },
    });
    const again = await sessionCreate(deps(node, abp), caller, params);
    expect(again.ok && again.value.result.worktree?.id).toBe("wt-1");
    expect(node.made).toBe(1);
    expect(cove(abp.calls[1]?.params).worktree).toBe("wt-1");
    expect((await sessionLocation(db, "s-new-wt"))?.worktree_id).toBe("wt-1");
  });

  test("a new worktree without a name is named by the request id, the same on every retry", async () => {
    const node = new ScriptedNode();
    const abp = new ScriptedAbp();
    abp.answers.push(() => ({ kind: "error", name: "launch_failed", data: { name: "launch_failed", retryable: false } }), started("s-named-wt"));
    const params = createParams({ place: { new_worktree: { workspace: "ws1", branch: { base: "main" } } } });
    const name = worktreeNameFor(params.request_id);
    expect(await sessionCreate(deps(node, abp), caller, params)).toMatchObject({ ok: false, error: "worktree_created_session_failed", data: { worktree: { name, branch: name } } });
    const again = await sessionCreate(deps(node, abp), caller, params);
    expect(again.ok && again.value.result.worktree?.name).toBe(name);
    expect(node.sent).toEqual([{ workspace: "ws1", name, branch: { base: "main" }, request_id: `${params.request_id}/worktree` }]);
  });

  test("Bridge launches before the hub has the answer: parameters and attachments are there, for this node only", async () => {
    const { store, ref } = await uploadSpec("spec");
    const launches = new InFlightLaunches(clock);
    const access = { db, store, launching: (d: string, r: string) => launches.carries(d, r) };
    const seen: unknown[] = [];
    const abp = new ScriptedAbp();
    abp.answers.push(async (params) => {
      const launch = String(cove(params).launch);
      seen.push(await launchParams({ db, launches, secretBox: testSecretBox }, "d1", { session: "s-launch", launch_id: launch }));
      seen.push((await nodeDownload(access, "d1", { ref })).ok);
      seen.push(await launchParams({ db, launches, secretBox: testSecretBox }, "d2", { session: "s-launch", launch_id: launch }));
      seen.push((await nodeDownload(access, "d2", { ref })).ok);
      return started("s-launch")();
    });
    const firstInput = {
      input_id: "in-1",
      parts: [
        { type: "text" as const, text: "read this" },
        { type: "attachment" as const, ref, name: "spec.md" },
      ],
    };
    const out = await sessionCreate(deps(new ScriptedNode(), abp, launches), caller, createParams({ subdir: "docs", first_input: firstInput }));
    expect(out.ok).toBe(true);
    expect(seen).toEqual([{ ok: true, value: { subdir: "docs", env: {} } }, true, { ok: false, error: "forbidden" }, false]);
    // Afterwards the row and the uses answer instead of the note.
    expect(await sessionsUsing(db, ref)).toEqual(["s-launch"]);
    expect((await nodeDownload(access, "d1", { ref })).ok).toBe(true);
  });

  test("an attachment the caller may not send stops it before the node", async () => {
    const abp = new ScriptedAbp();
    const firstInput = { input_id: "in-2", parts: [{ type: "image" as const, ref: "f".repeat(64), mime: "image/png" }] };
    expect(await sessionCreate(deps(new ScriptedNode(), abp), caller, createParams({ first_input: firstInput }))).toEqual({ ok: false, error: "attachment_unavailable" });
    expect(abp.calls).toEqual([]);
  });

  test("an answer lost after dispatch leaves the request unknown", async () => {
    const abp = new ScriptedAbp();
    abp.answers.push(() => ({ kind: "lost" }));
    const params = createParams();
    const request = await claimed(params.request_id);
    expect(await sessionCreate(deps(new ScriptedNode(), abp), caller, params, request)).toEqual({ ok: false, error: "result_unknown", data: { request_id: params.request_id } });
    expect((await getRequest(db, scope, params.request_id))?.state).toBe("unknown");
    expect((await getRequest(db, scope, params.request_id))?.node_device_id).toBe("d1");
  });

  for (const order of ["summary", "reply", "lost"]) {
    test(`a hosted create commits once with ${order} first`, async () => {
      const abp = new ScriptedAbp();
      const d = deps(new ScriptedNode(), abp);
      const id = "recover-" + order;
      const { ref } = await uploadSpec(id);
      const params = createParams({
        name: id,
        subdir: "docs",
        config: { effort: "high" },
        first_input: { input_id: `input-${id}`, parts: [{ type: "attachment", ref, name: "spec.md" }] },
      });
      const request = await claimed(params.request_id);
      const watched = new WatchedStore(
        db,
        () => undefined,
        () => undefined,
        d,
        () => "host-d1",
      );
      const summary = (presence: string) =>
        SessionSummarySchema.parse({
          ...session(id),
          state: { ...session(id).state, presence },
          pending_inputs: 0,
          pending_interactions: 0,
          read_only: false,
          ext: abp.calls[0]?.params.ext,
        });
      abp.answers.push(async () => {
        for (const presence of ["starting", "exited"]) await watched.putSummary(summary(presence));
        await watched.putSummary({ ...summary("live"), host: { id: "host-d2", name: "d2" } });
        expect(await sessionLocation(db, id)).toBeUndefined();
        if (order === "summary") {
          await watched.putSummary(summary("live"));
          expect(await sessionsUsing(db, ref)).toEqual([id]);
          expect((await getRequest(db, scope, params.request_id))?.state).toBe("done");
        }
        return order === "lost" ? { kind: "lost" } : started(id)();
      });
      const out = await sessionCreate(d, caller, params, request);
      expect(out.ok).toBe(order !== "lost");
      if (order === "lost") {
        expect((await getRequest(db, scope, params.request_id))?.state).toBe("unknown");
        d.launches.remove(String(cove(abp.calls[0]?.params).launch));
      }
      await watched.putSummary(summary("live"));
      expect(await sessionLocation(db, id)).toMatchObject({ name: id, device: "d1", subdir: "docs", workspace_id: "ws1", worktree_id: "wt-main", model_effort: "high" });
      expect(await getRequest(db, scope, params.request_id)).toMatchObject({ state: "done", result: { session: { id, state: { presence: order === "reply" ? "starting" : "live" } } } });
      await archiveSession(db, id, clock.now());
      await watched.putSummary(summary("live"));
      expect((await sessionLocation(db, id))?.archived_at).toBe(NOW);
      expect((await db.query("select request_id, created_by from sessions where id=$1", [id])).rows).toEqual([{ request_id: params.request_id, created_by: caller.actor }]);
    });
  }

  test("a failed probe blocks create, resume and confirmed fork before reserving a name or touching a worktree", async () => {
    const node = new ScriptedNode();
    const abp = new ScriptedAbp();
    const d = deps(node, abp);
    const id = "unavailable-parent";
    const agent = "claude-code";
    const device = "d1";
    const probe = (installed: boolean, state: "required" | "expired" | "unknown") =>
      replaceAgents(db, device, [{ agent, name: "Claude Code", installed, installable: true, login: { state }, checked_at: NOW }], clock.now());
    const unavailable = (reason: string) => ({ ok: false as const, error: "agent_unavailable" as const, data: { device, agent, reasons: [reason] } });
    const params = createParams({ name: "unavailable", place: { new_worktree: { workspace: "ws1" } } });
    const request = await claimed(params.request_id);
    const watched = new WatchedStore(
      db,
      () => undefined,
      () => undefined,
      d,
      () => "host-d1",
    );
    await insertSession(db, { id, device, created_by: caller.actor }, clock.now());
    await watched.putSummary(SessionSummarySchema.parse({ ...session(id), pending_inputs: 0, pending_interactions: 0, read_only: false }));
    try {
      await probe(true, "required");
      expect(await sessionCreate(d, caller, params, request)).toEqual(unavailable("auth_required"));
      expect((await db.query("select session_name from requests where request_id=$1", [params.request_id])).rows).toEqual([{ session_name: null }]);
      expect(await prepareFork(d, caller, { parent: id, preview: true })).toEqual({ ok: true, value: undefined });
      expect(await prepareFork(d, caller, { parent: id })).toEqual(unavailable("auth_required"));
      await archiveSession(db, id, clock.now());
      await probe(true, "expired");
      expect(await sessionResume(d, { session: id, request_id: "blocked-resume" })).toEqual(unavailable("auth_required"));
      await probe(false, "required");
      expect(await sessionCreate(d, caller, { ...params, service: "provider" })).toEqual(unavailable("not_installed"));
      expect(node.made).toBe(0);
      expect(abp.calls).toEqual([]);
      await probe(true, "unknown");
      abp.answers.push(started("unchecked-login"));
      expect((await sessionCreate(d, caller, createParams())).ok).toBe(true);
    } finally {
      await replaceAgents(db, device, [], clock.now());
    }
  });

  test("an offline node: host_unreachable, nothing written", async () => {
    const abp = new ScriptedAbp();
    abp.answers.push(() => ({ kind: "unreachable" }));
    expect(await sessionCreate(deps(new ScriptedNode(), abp), caller, createParams())).toEqual({ ok: false, error: "host_unreachable" });
  });
});

describe("session names", () => {
  test("a lost launch holds its name until the node settles it", async () => {
    const name = "uncertain";
    const creating = await claimed("create-lost");
    const competing = await claimed("competing-launch");
    expect(await reserveSessionName(db, name, creating)).toBe(true);
    await markDispatched(db, scope, creating.request_id, "d1", clock.now());
    await markUnknown(db, scope, creating.request_id, clock.now());
    expect(await reserveSessionName(db, name, competing)).toBe(false);
    await settleRequest(db, scope, creating.request_id, { ok: false, error: { name: "launch_failed" } }, clock.now());
    expect(await reserveSessionName(db, name, competing)).toBe(true);
  });

  test("a failed resume keeps its archived name and a later resume can reclaim it", async () => {
    const name = "resume-worker";
    const id = "archived-worker";
    const named = { device: "d1", created_by: caller.actor, name };
    await insertSession(db, { ...named, id }, clock.now());
    await archiveSession(db, id, clock.now());
    await insertSession(db, { ...named, id: "active-worker" }, clock.now());
    const abp = new ScriptedAbp();
    const d = deps(new ScriptedNode(), abp);
    abp.answers.push(() => ({ kind: "error", name: "launch_failed", data: { name: "launch_failed" } }));
    expect(await sessionResume(d, { session: id, request_id: "resume-fail" }, await claimed("resume-fail"))).toMatchObject({ ok: false, error: "launch_failed" });
    expect(await sessionLocation(db, id)).toMatchObject({ archived_at: NOW, name });
    expect(abp.calls.map((call) => call.method)).toEqual(["session/resume"]);
    await archiveSession(db, "active-worker", clock.now());
    abp.answers.push(() => ({ kind: "ok", result: jsonObject({ session: { ...session(id), ext: { [COVE_EXT]: { name } } } }) }));
    const result = await sessionResume(d, { session: id, request_id: "resume-free" }, await claimed("resume-free"));
    expect(result.ok && result.value.result.session.ext?._cove).toEqual({ name });
    expect(result.ok && result.value.result).not.toHaveProperty("dropped_name");
    expect(await sessionLocation(db, id)).toMatchObject({ archived_at: null, name });
  });

  test("a live name wins over archived history; repeated archived names require an id", async () => {
    const named = { device: "d1", created_by: caller.actor, name: "worker" };
    await insertSession(db, { ...named, id: "worker-first" }, clock.now());
    await archiveSession(db, "worker-first", clock.now());
    expect(await resolveSessionRef(db, "worker")).toEqual({ ok: true, value: "worker-first" });
    await insertSession(db, { ...named, id: "worker-second" }, clock.now());
    expect(await resolveSessionRef(db, "worker")).toEqual({ ok: true, value: "worker-second" });
    await archiveSession(db, "worker-second", clock.now());
    expect(await resolveSessionRef(db, "worker")).toMatchObject({ ok: false, error: "conflict" });
    expect(await resolveSessionRef(db, "worker-first")).toEqual({ ok: true, value: "worker-first" });
  });

  test.each([
    { method: "session/read", key: "session" },
    { method: "session/list", key: "by" },
  ])("cliParams refuses an ambiguous archived name in $method", async ({ method, key }) => {
    const named = { device: "d1", created_by: caller.actor, name: `archived-${key}` };
    for (const id of [`${key}-one`, `${key}-two`]) {
      await insertSession(db, { ...named, id }, clock.now());
      await archiveSession(db, id, clock.now());
    }
    expect(await cliParams({ db, nodes: new ScriptedNode() }, { kind: "person", device: "d1" }, method, { [key]: named.name })).toMatchObject({ ok: false, error: "conflict" });
  });
});

describe("session/fork", () => {
  test("the new session is the caller's and runs where the parent ran", async () => {
    const launches = new InFlightLaunches(clock);
    const d = deps(new ScriptedNode(), new ScriptedAbp(), launches);
    expect(await prepareFork(d, caller, { parent: "s-existing", preview: true })).toEqual({ ok: true, value: undefined });
    expect(await prepareFork(d, caller, { parent: "s-none" })).toEqual({ ok: false, error: "not_found" });
    const other: SessionCaller = { actor: { kind: "agent", session: "s-existing" } };
    const plan = await prepareFork(d, other, { parent: "s-existing" });
    if (!plan.ok || plan.value === undefined) throw new Error("no plan");
    expect(launches.pendingIn("d1", "ws1")).toBe(1);
    expect(plan.value.stamp).toEqual({ created_by: other.actor, worktree: "wt-main" });
    expect(await launchParams({ db, launches, secretBox: testSecretBox }, "d1", { session: "s-fork", launch_id: plan.value.launch })).toEqual({
      ok: true,
      value: { worktree: "wt-main", subdir: "app", env: {} },
    });
    expect(await recordFork(d, other, plan.value, { result: jsonObject({ session: session("s-fork") }) })).toEqual({ result: undefined, effects: { sessions: ["s-fork"] } });
    expect(await sessionLocation(db, "s-fork")).toEqual({
      id: "s-fork",
      device: "d1",
      name: null,
      workspace_id: "ws1",
      worktree_id: "wt-main",
      subdir: "app",
      archived_at: null,
      service_id: null,
      model_id: null,
      model_effort: null,
      purpose: null,
    });
    expect(launches.find(plan.value.launch)).toBeUndefined();
  });

  test("it is in the topic its parent is in by then", async () => {
    const topic = { id: "t-fork", name: "Payments", main_session: "s-existing" };
    const forkOf = async (id: string, meanwhile: () => Promise<unknown>) => {
      const d = deps(new ScriptedNode(), new ScriptedAbp(), new InFlightLaunches(clock));
      const plan = await prepareFork(d, caller, { parent: "s-existing" });
      if (!plan.ok || plan.value === undefined) throw new Error("no plan");
      await meanwhile();
      await recordFork(d, caller, plan.value, { result: jsonObject({ session: session(id) }) });
      return topicOfSession(db, id);
    };
    await insertTopic(db, topic, clock.now());
    expect(await forkOf("s-fork-in", () => gatherTopic(db, topic.id, "s-existing", clock.now()))).toBe(topic.id);
    expect(await forkOf("s-fork-out", () => deleteTopic(db, topic.id))).toBeUndefined();
  });

  test("a failed fork only drops its launch", async () => {
    const launches = new InFlightLaunches(clock);
    const d = deps(new ScriptedNode(), new ScriptedAbp(), launches);
    const plan = await prepareFork(d, caller, { parent: "s-existing" });
    if (!plan.ok || plan.value === undefined) throw new Error("no plan");
    expect(await recordFork(d, caller, plan.value, {})).toEqual({ result: undefined });
    expect(launches.find(plan.value.launch)).toBeUndefined();
  });
});

describe("archive on end", () => {
  test("an ended session is archived once, and ABP's mark follows", async () => {
    const abp = new ScriptedAbp();
    expect(hasEnded({ state: { presence: "exited", activity: "idle", since: NOW, fresh: true } })).toBe(true);
    expect(hasEnded({ state: { presence: "live", activity: "idle", since: NOW, fresh: true } })).toBe(false);
    expect(await archiveEnded(deps(new ScriptedNode(), abp), "s-fork")).toEqual({ result: { archived_at: NOW }, effects: { sessions: ["s-fork"] } });
    expect(abp.calls).toEqual([{ method: "session/set_meta", params: { session: "s-fork", archived: true, idempotency_key: `archive/s-fork/${NOW}` } }]);
    expect((await sessionLocation(db, "s-fork"))?.archived_at).toBe(NOW);
    expect(await archiveEnded(deps(new ScriptedNode(), abp), "s-fork")).toEqual({ result: {} });
    expect(await archiveEnded(deps(new ScriptedNode(), abp), "s-not-the-hubs")).toEqual({ result: {} });
    expect(abp.calls.length).toBe(1);
  });
});
