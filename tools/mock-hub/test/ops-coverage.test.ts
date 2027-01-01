// Full operation schema coverage, HTTP auth routes, scenarios, echo triggers, and fixture sync tests.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ClientEngine, type ClientOutput } from "@agent-bridge/client";
import { isJsonObject, type JsonValue } from "@agent-bridge/protocol";
import { CLIENT_ROUTES, COVE_API_VERSION, type Domain, OPS, type OpName, parseConnectLink, SESSION_EVENT_TYPES, workspacePageToken } from "@cove/backend/ops";
import { buildFixtureBundle, MOCK_DEFAULTS, MockHub, SCENARIO_NAMES } from "../src/index.js";
import { prepareHome } from "../src/topic-homes.js";

const FIXED_NOW = MOCK_DEFAULTS.baseTimeMs;

function connectEngine(hub: MockHub, token: string = MOCK_DEFAULTS.defaultToken) {
  const cred = hub.state.credentials.get(token);
  if (!cred) throw new Error(`missing test credential: ${token}`);
  const engine = new ClientEngine({ capabilities: { "stream.delta@1": {}, "session.status@1": {} } });
  engine.tick(FIXED_NOW);
  const notifications: { method: string; params?: JsonValue }[] = [];
  const waiting = new Map<string, (outcome: Extract<ClientOutput, { type: "response" }>) => void>();
  let closedReason: string | undefined;

  const handleOutputs = (outputs: ClientOutput[]) => {
    for (const out of outputs) {
      if (out.type === "send") hub.onClientBytes(connId, out.bytes);
      else if (out.type === "response") waiting.get(String(out.request))?.(out);
      else if (out.type === "notification") notifications.push({ method: out.method, ...(out.params === undefined ? {} : { params: out.params }) });
      else if (out.type === "protocol_error") throw new Error(`client protocol_error: ${out.message}`);
      else if (out.type === "fatal") throw new Error(`client fatal: ${out.error.kind}`);
    }
  };

  const connId = hub.openClient(cred, {
    send: (bytes) => handleOutputs(engine.onBytes(bytes)),
    close: (reason) => {
      closedReason = reason;
    },
  });

  function call(send: (e: ClientEngine) => ClientOutput[]): Promise<{ ok: true; value: JsonValue } | { ok: false; error: { code: number; message: string; data?: JsonValue } }> {
    const outputs = send(engine);
    const req = outputs.find((o): o is Extract<ClientOutput, { type: "send" }> & { request: string | number } => o.type === "send" && o.request !== undefined);
    if (!req) throw new Error("no request sent");
    return new Promise((resolvePromise) => {
      waiting.set(String(req.request), (res) => {
        waiting.delete(String(req.request));
        resolvePromise(res.outcome);
      });
      handleOutputs(outputs);
    });
  }

  return {
    engine,
    notifications,
    get closedReason() {
      return closedReason;
    },
    call,
    async init() {
      const r1 = await call((e) => e.initialize({ name: "cove-test", version: "0.2.0" }));
      expect(r1.ok).toBe(true);
      const r2 = await call((e) => e.request("_cove/hello", { api: [COVE_API_VERSION], client: { kind: "desktop", version: "0.2.0" } }));
      expect(r2.ok).toBe(true);
    },
  };
}

describe("mock-hub complete OPS coverage", () => {
  test("launch errors identify the agent, target and probe reason on the wire", async () => {
    const hub = new MockHub({ now: () => FIXED_NOW });
    const client = connectEngine(hub);
    await client.init();
    const device = MOCK_DEFAULTS.deviceMiniId;
    const agent = "claude-code";
    const node = hub.state.devices.get(device)?.node;
    const probe = node?.agents.find((entry) => entry.agent === agent);
    const provider = [...hub.state.providers.values()].find((entry) => entry.agent === agent);
    if (!node || !probe || !provider) throw new Error("missing fixture agent or provider");
    const place = { worktree: "0190a8f0-0000-7000-8000-000000000101" };
    const create = (request_id: string, service?: string) => client.call((e) => e.request("_cove/session/create", { device, agent, request_id, place, ...(service && { service }) }));
    const opened = await create("open");
    if (!opened.ok) throw new Error(opened.error.message);
    const session = OPS["session/create"].result.parse(opened.value).session.id;
    const unavailable = (reason: string) => ({ ok: false, error: { data: { name: "agent_unavailable", device, agent, reasons: [reason] } } });

    probe.login.state = "expired";
    node.online = false;
    expect(await create("expired")).toMatchObject(unavailable("auth_required"));
    expect(await create("offline", provider.id)).toMatchObject({ ok: false, error: { data: { name: "host_unreachable" } } });
    const preview = await client.call((e) => e.request("session/fork", { session, preview: true }));
    if (!preview.ok || !isJsonObject(preview.value) || typeof preview.value.token !== "string") throw new Error("missing fork token");
    const token = preview.value.token;
    expect(await client.call((e) => e.request("session/fork", { session, token, idempotency_key: "fork" }))).toMatchObject(unavailable("auth_required"));
    hub.state.sessions.get(session)!.archived_at = new Date(FIXED_NOW).toISOString();
    expect(await client.call((e) => e.request("_cove/session/resume", { session, request_id: "resume" }))).toMatchObject(unavailable("auth_required"));

    node.online = true;
    expect(await create("external", provider.id)).toMatchObject({ ok: true });
    probe.installed = false;
    expect(await create("missing", provider.id)).toMatchObject(unavailable("not_installed"));
  });

  test("subscription menus page reported models and keep an empty group for an agent with no models", () => {
    const hub = new MockHub({ now: () => FIXED_NOW });
    const device = MOCK_DEFAULTS.deviceMiniId;
    const agent = hub.state.devices.get(device)?.node?.agents.find((entry) => entry.agent === "claude-code");
    if (!agent) throw new Error("missing fixture agent");
    const alpha = { name: "alpha", efforts: ["high"], default_effort: "high", image_input: true };
    const zeta = { name: "zeta", efforts: [], default_effort: null, image_input: false };
    const menu = (after?: string) => {
      const reply = hub.callOp("model/menu", { device, agent: agent.agent, limit: 1, after });
      if (!reply.ok) throw new Error(reply.error.name);
      return OPS["model/menu"].result.parse(reply.result);
    };
    agent.models = [zeta, alpha];
    const first = menu();
    expect(first).toMatchObject({ provider: null, name: null, items: [zeta] });
    expect(typeof first.next).toBe("string");
    const last = menu(first.next);
    expect(last).toMatchObject({ provider: null, name: null, items: [alpha] });
    expect(last.next).toBeUndefined();
    agent.models = [];
    const empty = menu();
    expect(empty).toMatchObject({ provider: null, name: null, items: [] });
    expect(empty.next).toBeUndefined();
  });

  test("project import creates one folder and exposes it to the browser", () => {
    const hub = new MockHub({ now: () => FIXED_NOW });
    const device = MOCK_DEFAULTS.deviceMiniId;
    const path = "~/code/new-project";
    const create = () => hub.callOp("repo/add", { device, path, create: true });
    expect(hub.callOp("fs/browse", { device, path })).toMatchObject({ ok: false, error: { name: "not_found" } });
    expect(create()).toMatchObject({ ok: true, result: { workspace: { kind: "dir", path: "/home/dev/code/new-project" } } });
    expect(create()).toMatchObject({ ok: false, error: { name: "file_exists" } });
    expect(hub.callOp("fs/browse", { device, path })).toMatchObject({ ok: true, result: { items: [], path: "/home/dev/code/new-project" } });
    expect(hub.callOp("repo/add", { device, path: "~/absent/new", create: true })).toMatchObject({ ok: false, error: { name: "not_found" } });
  });

  test("an archive returns a removed project only on resume and follows the new checkout id", () => {
    const hub = new MockHub({ now: () => FIXED_NOW });
    const device = MOCK_DEFAULTS.deviceMiniId;
    const path = "/home/dev/code/compass";
    const call = (op: OpName, params: unknown) => {
      const response = hub.callOp(op, params);
      if (!response.ok) throw new Error(response.error.name);
      return response.result;
    };
    const { workspace } = OPS["repo/add"].result.parse(call("repo/add", { device, path }));
    const original = workspace.worktrees[0]!;
    const { session } = OPS["session/create"].result.parse(call("session/create", { device, agent: "claude-code", request_id: "open", place: { worktree: original.id } }));
    const rec = hub.state.sessions.get(session.id)!;
    rec.archived_at = new Date(FIXED_NOW).toISOString();
    call("repo/remove", { workspace: workspace.id });
    expect(call("session/resume_preview", { session: session.id })).toMatchObject({ needs: "ready" });
    const projects = () => OPS["worktree/list"].result.parse(call("worktree/list", { device })).items;
    expect(projects().some((ws) => ws.path === path)).toBe(false);
    const resumed = OPS["session/resume"].result.parse(call("session/resume", { session: session.id, request_id: "restore" }));
    const current = projects().at(-1)!;
    expect(current.id).not.toBe(workspace.id);
    expect(current.path).toBe(path);
    expect(current.worktrees[0]?.id).not.toBe(original.id);
    expect(resumed.session.workspace).toMatchObject({ id: current.id, worktree: { id: current.worktrees[0]!.id } });
    expect(hub.callOp("repo/remove", { workspace: current.id })).toMatchObject({ ok: false, error: { name: "repo_has_sessions" } });
  });

  test("failed topic starts leave no home behind and a ready home keeps its file target", () => {
    const hub = new MockHub({ now: () => FIXED_NOW });
    const params = { device: MOCK_DEFAULTS.deviceMiniId, agent: "claude-code", topic_name: "Billing" };
    const before = [...hub.state.fs.keys()];
    const registered = [...hub.state.workspaces.keys()];
    const failed = hub.callOp("topic/start", { ...params, request_id: "mock-topic-fail", place: { workspace: "missing" } });
    expect(failed).toMatchObject({ ok: false, error: { name: "not_found" } });
    expect([...hub.state.workspaces.keys()]).toEqual(registered);
    expect([...hub.state.fs.keys()]).toEqual(before);
    expect(hub.callOp("topic/start", { ...params, request_id: "mock-topic-ok" }).ok).toBe(true);
    const topic = [...hub.state.topics.values()][0]!;
    expect(prepareHome(hub.state, topic.id, params.device, true)).toEqual(topic.home);
  });

  test("every op in OPS executes, validates against OPS[op].result, and rejects invalid params", () => {
    const hub = new MockHub({ now: () => FIXED_NOW });
    const covered = new Set<OpName>();

    const callOk = <T = Record<string, unknown>>(
      op: OpName,
      params: unknown,
      token = MOCK_DEFAULTS.defaultToken,
      options?: { caller?: "client" | "cli" | "task"; clientKind?: "desktop" | "ios" },
    ): T => {
      covered.add(op);
      const res = hub.callOp(op, params, token, options);
      if (!res.ok) throw new Error(`op ${op} unexpectedly failed: ${res.error.name}`);
      return res.result as T;
    };

    const callErr = (op: OpName, params: unknown, expected: string, token = MOCK_DEFAULTS.defaultToken) => {
      const res = hub.callOp(op, params, token);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.name).toBe(expected);
    };

    // 1. Domain & connection settings
    const domRes = callOk<{ domain: { hub_id: string; addrs: string[]; fingerprint: string; settings: { connection: { version: number; value: Record<string, unknown> } } } }>("domain/get", {});
    callOk("domain/rename", { name: "Harbor Lab" });
    callErr("domain/rename", { name: "Harbor Laboratories" }, "name_too_long");
    expect(callOk<{ domain: { logo?: string } }>("domain/set_logo", { logo: "a".repeat(64) }).domain.logo).toBe("a".repeat(64));
    expect(callOk<{ domain: { logo?: string } }>("domain/set_logo", {}).domain.logo).toBeUndefined();
    callOk("domain/update_settings", {
      key: "connection",
      value: { ...domRes.domain.settings.connection.value, attachment_max_bytes: 250 * 1024 * 1024 },
      version: domRes.domain.settings.connection.version,
    });
    const pairing = callOk<{ code: string; link: string; expires_at: string }>("client/create_pairing", { request_id: "0190a8ff-0000-7000-8000-000000000100" });
    const parsedLink = parseConnectLink(pairing.link);
    expect(parsedLink.ok).toBe(true);
    if (parsedLink.ok) {
      expect(parsedLink.target.hub_id).toBe(domRes.domain.hub_id);
      expect(parsedLink.target.code).toBe(pairing.code);
    }
    callOk("backup/run", { request_id: "0190a8ff-0000-7000-8000-000000000101" });

    // 2. Updates (switch to update-available, start, then simulate failed and retry)
    hub.setScenario("update-available");
    expect(callOk<{ domain: Domain }>("update/check", {}).domain.update.available?.version).toBe("0.3.0");
    callOk("update/start", { request_id: "0190a8ff-0000-7000-8000-000000000102", version: "0.3.0" });
    hub.setScenario("update-failed");
    callOk("update/retry", { request_id: "0190a8ff-0000-7000-8000-000000000103" });
    hub.setScenario("default", { reset: true });

    // 3. Request tracking & session lifecycle
    const cli = { caller: "cli" } as const;
    const start = OPS["session/events"].result.parse(callOk("session/events", {}, MOCK_DEFAULTS.defaultToken, cli));
    const createReqId = "0190a8ff-0000-7000-8000-000000000001";
    const created = callOk<{ session: { id: string } }>("session/create", {
      device: MOCK_DEFAULTS.deviceMiniId,
      agent: "claude-code",
      place: { worktree: "0190a8f0-0000-7000-8000-000000000101" },
      request_id: createReqId,
      first_input: { input_id: createReqId, parts: [{ type: "text", text: "Review the project." }] },
    });
    const reqCheck = callOk<{ state: string }>("request/get", { request_id: createReqId });
    expect(reqCheck.state).toBe("done");

    const listed = callOk<{ items: { summary: { id: string } }[] }>("session/list", { archived: false });
    expect(listed.items.some((s) => s.summary.id === created.session.id)).toBe(true);
    const target = { session: created.session.id };
    const updates = OPS["session/events"].result.parse(callOk("session/events", { cursor: start.cursor, sessions: [target.session] }, MOCK_DEFAULTS.defaultToken, cli));
    expect(updates.items).toContainEqual(expect.objectContaining({ type: SESSION_EVENT_TYPES.changed, session: target.session }));
    expect(updates.items).toContainEqual(expect.objectContaining({ type: SESSION_EVENT_TYPES.timeline, envelope: expect.objectContaining(target) }));
    expect(OPS["session/get"].result.parse(callOk("session/get", target, MOCK_DEFAULTS.defaultToken, cli)).session.id).toBe(target.session);
    expect(callOk("session/report_wait", target, MOCK_DEFAULTS.defaultToken, cli)).toEqual({});
    const keys = { ...target, keys: ["enter"], request_id: "mock-keys" };
    for (const op of ["session/events", "session/get", "session/keys", "session/report_wait"] as const) {
      callErr(op, [], "forbidden");
      expect(hub.callOp(op, [], MOCK_DEFAULTS.defaultToken, cli)).toMatchObject({ ok: false, error: { name: "invalid_params" } });
    }
    callErr("session/keys", keys, "forbidden");
    const firstKeys = callOk("session/keys", keys, MOCK_DEFAULTS.defaultToken, cli);
    expect(firstKeys).toEqual({});
    expect(callOk("session/keys", keys, MOCK_DEFAULTS.defaultToken, cli)).toEqual(firstKeys);
    callOk("session/mark_seen", { session: created.session.id, seen_at: "2026-12-07T02:00:00.000Z" });
    callOk("session/ops", { session: created.session.id });
    const current = hub.state.sessions.get(target.session)!;
    current.session.state.background = {
      tasks: [
        { id: "worker", kind: "task", last_line: "ready" },
        { id: "mon", kind: "monitor", last_event_text: "test" },
      ],
    };
    expect(callOk("session/task_output", { ...target, task: "worker" })).toEqual({ items: ["ready"] });
    expect(callOk("session/monitor_events", { ...target, task: "mon" })).toEqual({ items: [{ text: "test" }] });
    callErr("session/task_output", { ...target, task: "mon" }, "unknown_task");
    const read = OPS["session/read"].result.parse(callOk("session/read", target, MOCK_DEFAULTS.defaultToken, cli));
    expect(read.turns[0]?.replies).toEqual(["echo: Review the project."]);
    callOk("session/read", { session: created.session.id, turns: 2, screen: true }, MOCK_DEFAULTS.defaultToken, { caller: "cli" });
    const answered = listed.items.find((entry) => entry.summary.id !== created.session.id)?.summary.id;
    if (answered !== undefined) {
      const latest = callOk<{ turns: { replies: string[] }[] }>("session/read", { session: answered, latest: true }, MOCK_DEFAULTS.defaultToken, { caller: "cli" });
      expect(latest.turns.length).toBeLessThanOrEqual(1);
    }

    // Resume preview & resume on archived session
    const archivedList = callOk<{ items: { summary: { id: string }; branch_gone: boolean }[] }>("session/list", { archived: true });
    const archivedItem = archivedList.items.find((s) => !s.branch_gone) ?? archivedList.items[0]!;
    callOk("session/resume_preview", { session: archivedItem.summary.id });
    callOk("session/resume", { session: archivedItem.summary.id, request_id: "0190a8ff-0000-7000-8000-000000000002" });

    expect(callOk<{ items: unknown[] }>("provider/list", {}).items.length).toBeGreaterThan(0);
    const { provider } = callOk<{ provider: { id: string; version: number } }>("provider/create", {
      request_id: "register-test",
      name: "Staging",
      agent: "claude-code",
      config_text: "ANTHROPIC_BASE_URL=https://fixture.invalid\nANTHROPIC_AUTH_TOKEN=test-987654",
    });
    callOk("provider/update", { provider: provider.id, name: "Prod", version: provider.version });
    const { model } = callOk<{ model: { id: string; name: string; version: number } }>("model/create", {
      provider: provider.id,
      request_id: "register-model",
      name: "example-model",
      context_window: 4096,
      efforts: [],
      default_effort: null,
      image_input: false,
    });
    callOk("model/list", { provider: provider.id });
    expect(callOk("model/menu", { device: MOCK_DEFAULTS.deviceMiniId, agent: "claude-code", provider: provider.id })).toMatchObject({ provider: provider.id, name: "Prod" });
    callOk("model/update", { model: model.id, version: model.version, image_input: true });
    callOk("session/switch_service", { session: created.session.id, service: provider.id, model: model.name });
    expect(callOk("session/switch_history", { session: created.session.id })).toEqual({ items: [] });
    callOk("model/remove", { model: model.id });
    callErr("provider/remove", { provider: provider.id, unexpected: true }, "invalid_params");
    callOk("provider/remove", { provider: provider.id });

    const notes = callOk<{ workspace: { id: string; kind: string; worktrees: unknown[] } }>("repo/add", { device: MOCK_DEFAULTS.deviceMiniId, path: "/home/dev/notes" }).workspace;
    expect(notes).toMatchObject({ kind: "dir", worktrees: [] });
    expect(callOk<{ workspace: { id: string } }>("repo/add", { device: MOCK_DEFAULTS.deviceMiniId, path: "/home/dev/notes" }).workspace.id).toBe(notes.id);
    callErr("repo/branches", { workspace: notes.id }, "not_a_repo");

    // Worktrees & repos
    const wsList = callOk<{ items: { id: string; device: string }[] }>("worktree/list", {});
    expect(wsList.items.length).toBeGreaterThan(0);
    const listedProjects = () => callOk<{ items: { id: string; position: number }[] }>("worktree/list", { device: MOCK_DEFAULTS.deviceMiniId }).items;
    const first = listedProjects()[0]!.id;
    callOk("repo/move", { workspace: notes.id, before: first });
    expect(listedProjects().map((ws) => [ws.id, ws.position])).toEqual([
      [notes.id, 0],
      [first, 1],
    ]);
    const otherDevice = wsList.items.find((item) => item.device !== MOCK_DEFAULTS.deviceMiniId)!;
    callErr("repo/move", { workspace: notes.id, before: otherDevice.id }, "not_found");
    callErr("worktree/list", { after: "invalid-cursor" }, "invalid_params");
    callErr("repo/move", { workspace: notes.id, before: "missing" }, "not_found");
    callOk("repo/move", { workspace: notes.id });
    expect(listedProjects().map((ws) => ws.id)).toEqual([first, notes.id]);
    const addedRepo = callOk<{ workspace: { id: string } }>("repo/add", { device: MOCK_DEFAULTS.deviceMiniId, path: "/home/dev/code/compass" });
    const lastOnPage = hub.state.workspaces.get(notes.id)!;
    const { next } = callOk<{ next: string }>("worktree/list", { device: lastOnPage.device, limit: 2 });
    expect(next).toBe(workspacePageToken(lastOnPage.device, lastOnPage.position));
    const finalPage = callOk<{ items: { id: string }[]; next?: string }>("worktree/list", { device: lastOnPage.device, after: next, limit: 2 });
    expect(finalPage.items.map((ws) => ws.id)).toEqual([addedRepo.workspace.id]);
    expect(finalPage.next).toBeUndefined();
    expect(callOk<{ items: { name: string; worktree?: string }[] }>("repo/branches", { workspace: addedRepo.workspace.id }).items).toContainEqual({ name: "main", worktree: expect.any(String) });
    const createdWt = callOk<{ worktree: { id: string } }>("worktree/create", {
      workspace: addedRepo.workspace.id,
      name: "mock-test",
      branch: { new: "feat/mock-test" },
      request_id: "0190a8ff-0000-7000-8000-000000000003",
    });
    const available = callOk<{ items: { name: string; remote?: string }[] }>("repo/branches", { workspace: addedRepo.workspace.id, query: "upstream" });
    expect(available.items).toEqual([{ name: "origin/upstream", remote: "origin" }]);
    expect(
      callOk<{ worktree: { branch: string } }>("worktree/create", { workspace: addedRepo.workspace.id, request_id: "checkout-upstream", name: "upstream-v2", branch: { existing: "origin/upstream" } })
        .worktree.branch,
    ).toBe("upstream");
    // Both the directory and the branch are taken: the directory is checked first, as on a node.
    callErr("worktree/create", { workspace: addedRepo.workspace.id, name: "mock-test", branch: { new: "main" }, request_id: "0190a8ff-0000-7000-8000-000000000004" }, "file_exists");
    const removal = { worktree: createdWt.worktree.id };
    callErr("worktree/remove", removal, "forbidden");
    callOk("worktree/remove", removal, MOCK_DEFAULTS.defaultToken, cli);
    callErr("repo/remove", { workspace: first }, "repo_has_sessions");
    expect(callOk("repo/remove", { workspace: notes.id })).toEqual({});
    callErr("repo/remove", { workspace: notes.id }, "not_found");
    expect(listedProjects().map((ws) => [ws.id, ws.position])).toEqual([
      [first, 0],
      [addedRepo.workspace.id, 1],
    ]);
    const readded = callOk<{ workspace: { id: string } }>("repo/add", { device: MOCK_DEFAULTS.deviceMiniId, path: "/home/dev/notes" });
    expect(listedProjects().map((ws) => ws.id)).toEqual([first, addedRepo.workspace.id, readded.workspace.id]);
    callOk("repo/remove", { workspace: addedRepo.workspace.id });
    const imported = callOk<{ workspace: { worktrees: { branch: string }[] } }>("repo/add", { device: MOCK_DEFAULTS.deviceMiniId, path: "/home/dev/code/compass" });
    expect(imported.workspace.worktrees.map((tree) => tree.branch)).toEqual(["main", "upstream"]);

    // File system & git panel
    callOk("fs/browse", { device: MOCK_DEFAULTS.deviceMiniId, path: "/home/dev/code" });
    callOk("fs/search", { session: created.session.id, query: "harbor" });
    callOk("fs/list", { session: created.session.id, path: "/home/dev/code/harbor" });
    const readRes = callOk<{ version: string; editable: boolean }>("fs/read", { session: created.session.id, path: "/home/dev/code/harbor/README.md" });
    expect(readRes.editable).toBe(true);
    const { upload } = callOk<{ upload: string }>("fs/write_chunk", {
      session: created.session.id,
      path: "/home/dev/code/harbor/notes.txt",
      offset: 0,
      total_bytes: 6,
      content_base64: "aGVsbG8K",
    });
    callOk("fs/write", {
      request_id: "0190a8ff-0000-7000-8000-000000000107",
      session: created.session.id,
      path: "/home/dev/code/harbor/notes.txt",
      upload,
      base_version: null,
    });
    callErr("fs/write", { request_id: "0190a8ff-0000-7000-8000-000000000108", session: created.session.id, path: "/home/dev/.ssh/id_ed25519", text: "nope", base_version: null }, "path_denied");
    callErr("fs/write", { request_id: "0190a8ff-0000-7000-8000-000000000109", session: created.session.id, path: "/etc/hosts", text: "nope", base_version: null }, "read_only_path");
    const watchRes = callOk<{ watch: string }>("fs/watch", { session: created.session.id, path: "/home/dev/code/harbor" });
    callOk("fs/unwatch", { watch: watchRes.watch });
    callOk("fs/download", { session: created.session.id, path: "/home/dev/code/harbor/notes.txt" });
    callOk("fs/trash", { session: created.session.id, path: "/home/dev/code/harbor/notes.txt" });
    callOk("fs/git_status", { session: created.session.id });
    callOk("fs/git_diff", { session: created.session.id, path: "/home/dev/code/harbor/src/main.ts" });

    // Devices, nodes, agents, clients
    const devs = callOk<{ items: { id: string; version: number }[] }>("device/list", {});
    expect(devs.items.length).toBeGreaterThan(0);
    const mbp = callOk<{ device: { id: string; version: number } }>("device/get", { device: MOCK_DEFAULTS.deviceMbpId });
    callOk("device/rename", { device: mbp.device.id, name: "MacBook Pro Dev", version: mbp.device.version });
    const joinRes = callOk<{ command: string; token: string }>("node/create_join", { request_id: "0190a8ff-0000-7000-8000-000000000110" });
    expect(joinRes.command).toContain(`sha256//${domRes.domain.fingerprint}`);
    expect(joinRes.command).toContain(`https://${domRes.domain.addrs[0]}/install.sh`);
    // The token is asked for by the script, never part of the command line.
    expect(joinRes.token.length).toBeGreaterThan(0);
    expect(joinRes.command).not.toContain(joinRes.token);
    callOk("agent/install", { request_id: "0190a8ff-0000-7000-8000-000000000111", device: MOCK_DEFAULTS.deviceBuildId, agent: "codex" });
    callErr("agent/update", { request_id: "0190a8ff-0000-7000-8000-000000000118", device: MOCK_DEFAULTS.deviceMiniId, agent: "shell" }, "not_installable");
    callOk("agent/update", { request_id: "0190a8ff-0000-7000-8000-000000000119", device: MOCK_DEFAULTS.deviceBuildId, agent: "claude-code" });
    callOk("agent/login", { request_id: "0190a8ff-0000-7000-8000-000000000112", device: MOCK_DEFAULTS.deviceMiniId, agent: "agy" });
    callOk("node/remove", { request_id: "0190a8ff-0000-7000-8000-000000000120", device: MOCK_DEFAULTS.deviceBuildId });
    callOk("client/revoke", { client: MOCK_DEFAULTS.clientIosId });

    // Audit & doctor (CLI-only: desktop client is forbidden)
    callErr("audit/list", {}, "forbidden");
    callErr("doctor/run", {}, "forbidden");
    callOk("audit/list", {}, MOCK_DEFAULTS.defaultToken, { caller: "cli" });
    const doctor = OPS["doctor/run"].result.parse(callOk("doctor/run", {}, MOCK_DEFAULTS.defaultToken, cli));
    expect(doctor.checks.filter((check) => check.name === "connection")).toEqual([{ scope: MOCK_DEFAULTS.deviceMbpId, name: "connection", ok: true }]);

    // Scheduled tasks (list, preview, create, get, update, pause, resume, run, runs, mark_seen, duplicate, delete)
    callOk("task/list", {});
    const preview = callOk<{ next: string[] }>("task/preview", { rule: { kind: "daily", time: "09:00" }, timezone: "UTC", count: 3 });
    expect(preview.next).toHaveLength(3);
    const newTask = callOk<{ task: { id: string; version: number } }>("task/create", {
      request_id: "0190a8ff-0000-7000-8000-000000000113",
      name: "Nightly Lint",
      triggers: [{ kind: "schedule", rule: { kind: "weekdays", time: "08:30" }, timezone: "UTC" }],
      action: {
        kind: "create",
        device: MOCK_DEFAULTS.deviceMiniId,
        agent: "claude-code",
        workspace: wsList.items[0]!.id,
        new_worktree: false,
        config: {},
        prompt: "Run lint",
        attachments: [],
      },
    });
    callOk("task/get", { task: newTask.task.id });
    const updTask = callOk<{ task: { version: number } }>("task/update", {
      task: newTask.task.id,
      version: newTask.task.version,
      changes: { name: "Morning Lint" },
    });
    expect(updTask.task.version).toBe(newTask.task.version + 1);
    callOk("task/pause", { task: newTask.task.id });
    callOk("task/resume", { task: newTask.task.id });
    callOk("task/run", { request_id: "0190a8ff-0000-7000-8000-000000000114", task: newTask.task.id });
    // The seeded run is still going on: the one started by hand waits, and can be taken out of the queue.
    const [seeded] = callOk<{ items: { id: string }[] }>("task/list", {}).items;
    const running = hub.state.taskRuns.get(seeded!.id)!;
    running[0] = { ...running[0]!, state: "running" };
    const waiting = callOk<{ run: { id: string; state: string } }>("task/run", { request_id: "0190a8ff-0000-7000-8000-000000000116", task: seeded!.id });
    expect(waiting.run.state).toBe("queued");
    callOk("task/cancel_run", { run: waiting.run.id });
    callOk("task/runs", { task: newTask.task.id });
    callOk("task/mark_seen", { task: newTask.task.id });
    const dup = callOk<{ task: { id: string } }>("task/duplicate", { request_id: "0190a8ff-0000-7000-8000-000000000115", task: newTask.task.id });
    callOk("task/delete", { task: dup.task.id });

    // Topics (list, start, get, create, replace, repos, rename, dissolve)
    const launch = { device: MOCK_DEFAULTS.deviceMiniId, agent: "claude-code", place: { workspace: wsList.items[0]!.id } };
    const begun = callOk<{ session: { id: string }; topic: { id: string } }>("topic/start", { ...launch, request_id: "0190a8ff-0000-7000-8000-0000000001a7", topic_name: "Payments" });
    expect(callOk<{ items: unknown[] }>("topic/list", {}).items).toHaveLength(1);
    callErr("topic/create", { session: begun.session.id, name: "Again" }, "conflict");
    const replacing = { ...launch, request_id: "0190a8ff-0000-7000-8000-0000000001a8", topic: begun.topic.id, replaces: begun.session.id };
    const taken = callOk<{ session: { id: string }; topic: { version: number } }>("topic/replace", replacing);
    callErr("topic/replace", { ...replacing, request_id: "0190a8ff-0000-7000-8000-0000000001a9" }, "conflict");
    const saved = callOk<{ topic: { version: number } }>("topic/repos", { topic: begun.topic.id, version: taken.topic.version, repos: [{ device: launch.device, workspace: launch.place.workspace }] });
    expect(saved.topic.version).toBe(taken.topic.version + 1);
    callOk("topic/rename", { topic: begun.topic.id, name: "Billing", version: saved.topic.version });
    const { sessions } = callOk<{ sessions: { id: string; main: boolean; status: string }[] }>("topic/get", { topic: begun.topic.id });
    expect(sessions.map(({ id, main, status }) => [id, main, status])).toEqual([
      [taken.session.id, true, "idle"],
      [begun.session.id, false, "closed"],
    ]);
    callOk("topic/dissolve", { topic: begun.topic.id, close_sessions: true });
    expect(hub.state.sessions.get(taken.session.id)?.archived_at).toBeDefined();
    callOk("topic/create", { session: taken.session.id, name: "Once more" });

    // Inbox (list, later, restore, done): what waits can be put off, but not ticked off
    type Entry = { id: string; version: number; state: string; waits: boolean };
    // The ends so far went as their sessions were seen: one is back for this.
    const end = [...hub.state.inbox.values()].find((e) => e.kind === "done");
    if (end) end.state = "open";
    const entries = callOk<{ items: Entry[] }>("inbox/list", {}).items;
    const over = entries.find((e) => !e.waits);
    expect(callOk<{ entry: Entry }>("inbox/done", { entry: over!.id, version: over!.version }).entry.state).toBe("done");
    const entry = entries.find((e) => e.waits);
    expect(entry).toMatchObject({ state: "open" });
    const off = callOk<{ entry: Entry }>("inbox/later", { entry: entry!.id, version: entry!.version }).entry;
    expect(off.state).toBe("later");
    callErr("inbox/done", { entry: off.id, version: entry!.version }, "conflict");
    callErr("inbox/done", { entry: off.id, version: off.version }, "forbidden");
    expect(callOk<{ entry: Entry }>("inbox/restore", { entry: off.id, version: off.version }).entry.state).toBe("open");

    // Push, notifications & presence (push/register is iOS-only)
    callErr("push/register", { token: "cafebeef", environment: "sandbox", key_id: "key-1", public_key: "CQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" }, "forbidden");
    callOk("push/register", { token: "cafebeef", environment: "sandbox", key_id: "key-1", public_key: "CQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" }, MOCK_DEFAULTS.defaultToken, {
      clientKind: "ios",
    });
    callOk("push/unregister", {});
    callOk("client/notify_prefs", {});
    callOk("client/set_notify_prefs", { prefs: { pending: true, done: false, error: true, sound: false } });
    callOk("presence/report", { active: true, foreground_session: null });

    // Plugins: installing, signing in with one wrong answer, events, tools and removing
    type InstalledPlugin = { plugin: { id: string; state: string; version: number; login?: { id: string; turn: number; error?: string; step?: { kind: string } } } };
    const libraries = callOk<{ items: { id: string; offers: { path: string }[] }[] }>("plugin/library_list", {});
    const library = libraries.items[0]!.id;
    callOk("plugin/library_refresh", { library });
    callOk("plugin/library_add", { request_id: "plugins-1", url: "github.com/you/more" });
    callErr("plugin/library_add", { request_id: "plugins-2", url: "nonsense" }, "library_unreachable");
    callOk("plugin/preview", { package: "upload" });
    callOk("plugin/icon", { icon: "notes-icon" });
    const source = { from: "library", library, path: "plugins/notes" };
    const installed = callOk<InstalledPlugin>("plugin/install", { request_id: "plugins-3", source });
    expect(installed.plugin.state).toBe("needs_login");
    const plugin = installed.plugin.id;
    callErr("plugin/install", { request_id: "plugins-4", source }, "name_taken");
    const login = () => callOk<InstalledPlugin>("plugin/get", { plugin }).plugin.login!;
    const answer = (value: string) => callOk("plugin/login_answer", { plugin, login: login().id, turn: login().turn, values: { value } });
    callOk("plugin/login_start", { plugin });
    answer("wrong");
    expect(login()).toMatchObject({ error: expect.any(String), step: { kind: "form" } });
    answer("right");
    callOk("plugin/login_cancel", { plugin, login: login().id });
    callOk("plugin/login_start", { plugin });
    answer("right");
    answer("code");
    expect(callOk<InstalledPlugin>("plugin/restart", { plugin }).plugin.state).toBe("running");
    callOk("plugin/config_options", { plugin, key: "books" });
    callOk("plugin/recent", { plugin });
    callOk("plugin/inbox", { request_id: "inbox-tick", plugin, type: "tick", enabled: true }, MOCK_DEFAULTS.defaultToken, cli);
    const { event } = callOk<{ event: { id: string } }>("plugin/send_test", { plugin, type: "tick" });
    const destination = { kind: "session", ...target };
    expect(callOk("plugin/forward", { request_id: "forward-tick", events: [{ plugin, id: event.id }], target: destination }, MOCK_DEFAULTS.defaultToken, cli)).toMatchObject(target);
    expect(callOk("plugin/deliver", { request_id: "deliver-tick", events: [event.id], target: destination })).toMatchObject(target);
    const approval = { approval: "fixture-approval" };
    expect(callOk("plugin/approval", approval)).toMatchObject({ title: "Review message" });
    callOk("plugin/answer", { ...approval, allow: false });
    expect(callOk<{ items: unknown[] }>("plugin/events", { plugin, type: "tick" }).items).toHaveLength(1);
    expect(callOk<{ tools: unknown[] }>("plugin/tools", {}, MOCK_DEFAULTS.defaultToken, cli).tools.length).toBeGreaterThan(0);
    callOk("plugin/call_tool", { request_id: "plugins-5", plugin, tool: "list", arguments: {} });
    callOk("plugin/logs", { plugin });
    const { version } = callOk<InstalledPlugin>("plugin/get", { plugin }).plugin;
    expect(callOk<InstalledPlugin>("plugin/update", { plugin, version, enabled: false }).plugin.state).toBe("disabled");
    callErr("plugin/recent", { plugin }, "plugin_not_running");
    callOk("plugin/upgrade", { request_id: "plugins-6", plugin });
    callOk("plugin/sign_out", { plugin });
    callOk("plugin/remove", { plugin });
    callOk("plugin/library_remove", { library });
    expect(callOk<{ items: { id: string }[] }>("plugin/list", {}).items.map((one) => one.id)).not.toContain(plugin);

    // Assert 100% of OPS were covered!
    const allOps = Object.keys(OPS) as OpName[];
    const missing = allOps.filter((op) => !covered.has(op));
    expect(missing).toEqual([]);

    // Assert bad params return `invalid_params` on ops that require fields
    callErr("session/create", { device: 123 }, "invalid_params");
    callErr("device/rename", { device: "x" }, "invalid_params");
    callErr("task/create", { name: "" }, "invalid_params");
    callErr("fs/write", { session: "x" }, "invalid_params");
  });
});

describe("mock-hub pairing and HTTP auth routes", () => {
  const clientInfo = { kind: "desktop", app_version: "0.2.0", device_name: "New Laptop", platform: "macos", os_version: "26.0" };

  function pairRequest(hub: MockHub, code: string, client: unknown = clientInfo): Promise<Response> {
    return hub.handleHttp(
      new Request("https://mock.local/auth/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, client }),
      }),
    );
  }

  test("pairs with a one-time code, revives the client, and rejects invalid, reused and expired codes", async () => {
    let clock = FIXED_NOW;
    const hub = new MockHub({ now: () => clock });

    const pairedRes = await pairRequest(hub, MOCK_DEFAULTS.pairingCode);
    expect(pairedRes.status).toBe(200);
    const paired = CLIENT_ROUTES["POST /auth/pair"].response.parse(await pairedRes.json());
    expect(hub.state.devices.get(paired.device_id)?.clients.some((c) => c.id === paired.client_id)).toBe(true);

    // The domain has one user: a newly paired client sees every session.
    const seen = hub.callOp("session/list", { limit: 200 }, paired.credential);
    expect(seen.ok).toBe(true);
    if (seen.ok) expect((seen.result as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(8);

    // A code is used once.
    const reused = await pairRequest(hub, MOCK_DEFAULTS.pairingCode);
    expect(reused.status).toBe(409);
    expect(((await reused.json()) as { error: { name: string } }).error.name).toBe("code_invalid");

    const unknown = await pairRequest(hub, "cvt_not_a_code");
    expect(unknown.status).toBe(409);
    expect(((await unknown.json()) as { error: { name: string } }).error.name).toBe("code_invalid");

    // Pairing again with the same client_id keeps the client row and device and replaces the credential.
    const againRes = await pairRequest(hub, MOCK_DEFAULTS.secondPairingCode, { ...clientInfo, client_id: paired.client_id });
    expect(againRes.status).toBe(200);
    const again = CLIENT_ROUTES["POST /auth/pair"].response.parse(await againRes.json());
    expect(again.client_id).toBe(paired.client_id);
    expect(again.device_id).toBe(paired.device_id);
    const stale = hub.authenticate(new Request("https://mock.local/abp", { headers: { authorization: `Bearer ${paired.credential}` } }));
    if (stale.ok) throw new Error("the old credential is still accepted");
    expect(stale.response.status).toBe(401);
    expect(((await stale.response.json()) as { error: { name: string } }).error.name).toBe("credential_revoked");

    // `client/create_pairing` makes a fresh code that expires after ten minutes.
    const created = hub.callOp("client/create_pairing", { request_id: "0190a8ff-0000-7000-8000-000000000201" });
    expect(created.ok).toBe(true);
    const fresh = created.ok ? (created.result as { code: string; expires_at: string; link: string }) : { code: "", expires_at: "", link: "" };
    expect(parseConnectLink(fresh.link).ok).toBe(true);
    clock += 10 * 60_000 + 1;
    const expired = await pairRequest(hub, fresh.code);
    expect(expired.status).toBe(409);
    expect(((await expired.json()) as { error: { name: string } }).error.name).toBe("code_expired");

    // Logging out revokes this client's credential.
    const logout = await hub.handleHttp(new Request("https://mock.local/auth/logout", { method: "POST", headers: { authorization: `Bearer ${again.credential}` } }));
    expect(logout.status).toBe(204);
    const revoked = hub.authenticate(new Request("https://mock.local/notify", { headers: { authorization: `Bearer ${again.credential}` } }));
    if (revoked.ok) throw new Error("logged-out credential still accepted");
    expect(revoked.response.status).toBe(401);
    expect(((await revoked.response.json()) as { error: { name: string } }).error.name).toBe("credential_revoked");
  });

  test("pairing rejects an outdated client version", async () => {
    const hub = new MockHub({ now: () => FIXED_NOW, scenarios: ["client-outdated"] });
    const res = await pairRequest(hub, MOCK_DEFAULTS.pairingCode);
    expect(res.status).toBe(426);
    const body = (await res.json()) as { error: { name: string; min_version?: string } };
    expect(body.error.name).toBe("client_outdated");
    expect(body.error.min_version).toBe("99.0.0");
  });

  test("all SCENARIO_NAMES apply cleanly, and hub-unreachable toggles via /_mock/set", async () => {
    for (const scenario of SCENARIO_NAMES) {
      const hub = new MockHub({ now: () => FIXED_NOW, scenarios: [scenario] });
      expect(hub.state.scenarios.has(scenario)).toBe(true);
    }

    const hub = new MockHub({ now: () => FIXED_NOW });
    const client = connectEngine(hub);
    await client.init();

    // Switch to hub-unreachable
    const down = await hub.handleHttp(
      new Request("https://mock.local/_mock/set", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scenario: "hub-unreachable" }),
      }),
    );
    expect(down.status).toBe(200);
    expect(client.closedReason).toBe("hub_restarting");
    expect((await hub.handleHttp(new Request("https://mock.local/healthz"))).status).toBe(503);
    expect(hub.authenticate(new Request("https://mock.local/abp", { headers: { authorization: `Bearer ${MOCK_DEFAULTS.defaultToken}` } })).ok).toBe(false);

    // Recover via /_mock/set
    const up = await hub.handleHttp(
      new Request("https://mock.local/_mock/set", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scenario: "default", reset: true }),
      }),
    );
    expect(up.status).toBe(200);
    expect((await hub.handleHttp(new Request("https://mock.local/healthz"))).status).toBe(200);
  });

  test("offline-node answers a prompt with host_unreachable and keeps nothing; credential-revoked closes connections", async () => {
    const hub = new MockHub({ now: () => FIXED_NOW, scenarios: ["offline-node"] });
    const client = connectEngine(hub);
    await client.init();

    // A session hosted on offline build-01: the message is refused at once, nothing is queued for later.
    const buildSession = [...hub.state.sessions.values()].find((s) => s.device === MOCK_DEFAULTS.deviceBuildId && !s.archived_at)!;
    const before = buildSession.inputs.length;
    const promptRes = await client.call((e) => e.request("session/prompt", { session: buildSession.id, input_id: "in-offline-1", parts: [{ type: "text", text: "sent while offline" }] }));
    expect(promptRes.ok).toBe(false);
    if (!promptRes.ok) expect((promptRes.error.data as { name?: string })?.name).toBe("host_unreachable");
    expect(buildSession.inputs).toHaveLength(before);

    // Revoking the credential closes connections with a `credential_revoked` notice.
    const revokeRes = await client.call((e) => e.request("_cove/_mock/set", { scenario: "credential-revoked" }));
    expect(revokeRes.ok).toBe(true);
    expect(client.notifications.some((n) => n.method === "_cove/connection/closing")).toBe(true);
    expect(client.closedReason).toBe("credential_revoked");
  });
});

describe("mock-hub interactive echo agent triggers & fixture bundle", () => {
  test("form, plan, and tool prompt triggers work end-to-end including item/content", async () => {
    const hub = new MockHub({ now: () => FIXED_NOW });
    const client = connectEngine(hub);
    await client.init();

    const createdRes = await client.call((e) =>
      e.request("_cove/session/create", {
        device: MOCK_DEFAULTS.deviceMiniId,
        agent: "claude-code",
        place: { worktree: "0190a8f0-0000-7000-8000-000000000101" },
        request_id: "0190a8ff-0000-7000-8000-000000000010",
      }),
    );
    expect(createdRes.ok).toBe(true);
    if (!createdRes.ok) return;
    const sid = (createdRes.value as { session: { id: string } }).session.id;

    const subRes = await client.call((e) => e.request("session/subscribe", { session: sid }));
    expect(subRes.ok).toBe(true);

    // Trigger form card and answer it
    const pForm = await client.call((e) => e.request("session/prompt", { session: sid, input_id: "in-form", parts: [{ type: "text", text: "form Deploy config" }] }));
    expect(pForm.ok).toBe(true);
    const formInt = hub.state.sessions.get(sid)!.interactions.find((i) => i.kind === "form");
    expect(formInt?.state).toBe("pending");
    const rForm = await client.call((e) => e.request("interaction/respond", { session: sid, interaction: formInt!.id, occurrence: formInt!.occurrence, values: { target: "staging", dry_run: true } }));
    expect(rForm.ok).toBe(true);

    // Trigger plan card and approve it
    const pPlan = await client.call((e) => e.request("session/prompt", { session: sid, input_id: "in-plan", parts: [{ type: "text", text: "plan Rollout" }] }));
    expect(pPlan.ok).toBe(true);
    const planInt = hub.state.sessions.get(sid)!.interactions.find((i) => i.kind === "plan_approval");
    expect(planInt?.state).toBe("pending");
    const rPlan = await client.call((e) => e.request("interaction/respond", { session: sid, interaction: planInt!.id, occurrence: planInt!.occurrence, option: "approve" }));
    expect(rPlan.ok).toBe(true);

    // Trigger truncated tool output and read full text via item/content
    const pTool = await client.call((e) => e.request("session/prompt", { session: sid, input_id: "in-tool", parts: [{ type: "text", text: "tool bun test" }] }));
    expect(pTool.ok).toBe(true);
    const toolItem = hub.state.sessions.get(sid)!.items.find((it) => it.body.type === "tool_call");
    expect(toolItem).toBeDefined();
    const contentRes = await client.call((e) => e.request("item/content", { session: sid, item: toolItem!.id, field: "content.0", offset: 0, length: 64 * 1024 }));
    expect(contentRes.ok).toBe(true);
    if (contentRes.ok) {
      const content = contentRes.value as { text: string; eof: boolean };
      expect(content.eof).toBe(true);
      expect(content.text).toContain("[180] bun test: check passed");
    }
  });

  test("checked-in fixtures/default.json matches buildFixtureBundle('default')", () => {
    const fixturePath = resolve(import.meta.dir, "../fixtures/default.json");
    const onDisk = JSON.parse(readFileSync(fixturePath, "utf8")) as unknown;
    const fresh = buildFixtureBundle("default");
    expect(onDisk).toEqual(fresh);
    expect(fresh.sessions.length).toBeGreaterThanOrEqual(8);
    expect(Object.keys(fresh.abp_snapshots)).toHaveLength(fresh.sessions.length);
  });
});

describe("mock-hub desktop D0/D4 scenarios (credential persistence, setup-pending, api range)", () => {
  const clientInfo = { kind: "desktop", app_version: "0.2.0", device_name: "Desk Mac", platform: "macos", os_version: "26.0" };

  test("issued credentials persist across /_mock/set reset and across persistDir restarts (including revocations)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cove-mock-persist-"));
    try {
      const hub1 = new MockHub({ now: () => FIXED_NOW, persistDir: dir });
      const pairResp = await hub1.handleHttp(
        new Request("https://mock.local/auth/pair", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: MOCK_DEFAULTS.pairingCode, client: clientInfo }),
        }),
      );
      expect(pairResp.status).toBe(200);
      const { credential, client_id } = (await pairResp.json()) as { credential: string; client_id: string };

      // Survives in-process /_mock/set { reset: true }
      const resetResp = await hub1.handleHttp(
        new Request("https://mock.local/_mock/set", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scenario: "default", reset: true }),
        }),
      );
      expect(resetResp.status).toBe(200);
      expect(hub1.authenticate(new Request("https://mock.local/abp", { headers: { authorization: `Bearer ${credential}` } })).ok).toBe(true);

      // Survives simulated process restart with the same persistDir (--cert-dir)
      const hub2 = new MockHub({ now: () => FIXED_NOW, persistDir: dir });
      const auth2 = hub2.authenticate(new Request("https://mock.local/abp", { headers: { authorization: `Bearer ${credential}` } }));
      expect(auth2.ok).toBe(true);
      if (auth2.ok) expect(auth2.cred.clientId).toBe(client_id);

      // Revocation via /auth/logout persists across restart too
      const logoutResp = await hub2.handleHttp(
        new Request("https://mock.local/auth/logout", {
          method: "POST",
          headers: { authorization: `Bearer ${credential}` },
        }),
      );
      expect(logoutResp.status).toBe(204);

      const hub3 = new MockHub({ now: () => FIXED_NOW, persistDir: dir });
      const auth3 = hub3.authenticate(new Request("https://mock.local/abp", { headers: { authorization: `Bearer ${credential}` } }));
      expect(auth3.ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("setup-pending makes /auth/info return setup_done: false until cleared", async () => {
    const hub = new MockHub({ now: () => FIXED_NOW, scenarios: ["setup-pending"] });
    const info1 = (await (await hub.handleHttp(new Request("https://mock.local/auth/info"))).json()) as { setup_done: boolean };
    expect(info1.setup_done).toBe(false);

    await hub.handleHttp(
      new Request("https://mock.local/_mock/set", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ setup_done: true }),
      }),
    );
    const info2 = (await (await hub.handleHttp(new Request("https://mock.local/auth/info"))).json()) as { setup_done: boolean };
    expect(info2.setup_done).toBe(true);
  });

  test("api range is configurable via options, scenario api-newer, and /_mock/set, and enforced in /auth/info and _cove/hello", async () => {
    const hub = new MockHub({ now: () => FIXED_NOW, apiMin: 2, apiMax: 3 });
    const info1 = (await (await hub.handleHttp(new Request("https://mock.local/auth/info"))).json()) as { api: { min: number; max: number } };
    expect(info1.api).toEqual({ min: 2, max: 3 });

    // Client speaking [1] gets unsupported_version; client speaking [2] negotiates 2
    const client = connectEngine(hub);
    expect((await client.call((e) => e.initialize({ name: "cove-test", version: "0.2.0" }))).ok).toBe(true);
    const helloV1 = await client.call((e) => e.request("_cove/hello", { api: [1], client: { kind: "desktop", version: "0.2.0" } }));
    expect(helloV1.ok).toBe(false);
    if (!helloV1.ok) expect((helloV1.error.data as { name?: string })?.name).toBe("unsupported_version");

    const helloV2 = await client.call((e) => e.request("_cove/hello", { api: [2], client: { kind: "desktop", version: "0.2.0" } }));
    expect(helloV2.ok).toBe(true);
    if (helloV2.ok) expect((helloV2.value as { api: number }).api).toBe(2);

    // Runtime /_mock/set toggles api_min/api_max and api-newer scenario
    await hub.handleHttp(
      new Request("https://mock.local/_mock/set", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scenario: "default" }),
      }),
    );
    const infoDefault = (await (await hub.handleHttp(new Request("https://mock.local/auth/info"))).json()) as { api: { min: number; max: number } };
    expect(infoDefault.api).toEqual({ min: COVE_API_VERSION, max: COVE_API_VERSION });

    await hub.handleHttp(
      new Request("https://mock.local/_mock/set", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scenario: "api-newer" }),
      }),
    );
    const infoNewer = (await (await hub.handleHttp(new Request("https://mock.local/auth/info"))).json()) as { api: { min: number; max: number } };
    expect(infoNewer.api).toEqual({ min: COVE_API_VERSION + 1, max: COVE_API_VERSION + 1 });
  });

  test("task/preview aligns to clock hours, honors IANA time zones and DST, and rejects invalid time zones", () => {
    let clock = Date.parse("2030-01-07T08:01:00.000Z");
    const hub = new MockHub({ now: () => clock });
    const preview = (rule: unknown, timezone: string, count = 1) => hub.callOp("task/preview", { rule, timezone, count });

    expect(preview({ kind: "daily", time: "09:00" }, "UTC")).toEqual({ ok: true, result: { next: ["2030-01-07T09:00:00.000Z"] } });
    expect(preview({ kind: "every", minutes: 30 }, "UTC")).toEqual({ ok: true, result: { next: ["2030-01-07T08:30:00.000Z"] } });
    expect(preview({ kind: "once", at: "2030-01-07T09:00" }, "UTC")).toEqual({ ok: true, result: { next: ["2030-01-07T09:00:00.000Z"] } });
    expect(preview({ kind: "cron", expr: "0 9 * * *" }, "UTC")).toEqual({ ok: true, result: { next: ["2030-01-07T09:00:00.000Z"] } });
    expect(preview({ kind: "daily", time: "09:00" }, "Invalid/Zone")).toEqual({ ok: false, error: { name: "invalid_rule" } });

    clock = Date.parse("2030-03-09T13:00:00.000Z");
    expect(preview({ kind: "daily", time: "09:00" }, "America/New_York", 2)).toEqual({
      ok: true,
      result: { next: ["2030-03-09T14:00:00.000Z", "2030-03-10T13:00:00.000Z"] },
    });
  });

  test("a CLI agent can manage providers and models without reading back credentials", () => {
    const hub = new MockHub({ now: () => FIXED_NOW });
    const call = (op: OpName, params: unknown) => {
      const response = hub.callOp(op, params, MOCK_DEFAULTS.defaultToken, { agentSession: "fixture" });
      if (!response.ok) throw new Error(`${op} failed with ${response.error.name}`);
      return response.result;
    };
    const created = call("provider/create", {
      request_id: "0190a8ff-0000-7000-8000-000000000801",
      name: "Custom Proxy",
      agent: "claude-code",
      config_text: "ANTHROPIC_BASE_URL=https://proxy.example\nANTHROPIC_AUTH_TOKEN=sk-secret-9a8b",
    });
    const { provider } = OPS["provider/create"].result.parse(created);
    expect(JSON.stringify(created)).not.toContain("sk-secret-9a8b");
    expect(provider.key_last4).toBe("9a8b");
    call("provider/update", { provider: provider.id, version: provider.version, name: "Updated Proxy" });
    expect(JSON.stringify(call("provider/list", {}))).not.toContain("sk-secret-9a8b");
    const fields = { provider: provider.id, request_id: "model", name: "test-model", context_window: 4096, efforts: [], default_effort: null, image_input: false };
    const { model } = OPS["model/create"].result.parse(call("model/create", fields));
    call("model/update", { model: model.id, version: model.version, image_input: true });
    call("model/remove", { model: model.id });
    call("provider/remove", { provider: provider.id });
  });

  test("hello requires initialize", async () => {
    const hub = new MockHub({ now: () => FIXED_NOW });
    const rawClient = connectEngine(hub);
    const earlyHello = await rawClient.call((e) => e.request("_cove/hello", { api: [COVE_API_VERSION], client: { kind: "desktop", version: "0.2.0" } }));
    expect(earlyHello.ok).toBe(false);
    if (!earlyHello.ok) expect((earlyHello.error.data as { name?: string })?.name).toBe("not_initialized");
  });
});
