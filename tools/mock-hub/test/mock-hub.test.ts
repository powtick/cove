// Unit and contract-conformance tests for the development mock hub.
// Drives `MockHub` directly in-process with `@agent-bridge/client` and a fixed clock; verifies every wire response
// and notification parses against `@cove/backend/ops` and `@agent-bridge/protocol` schemas.
import { describe, expect, test } from "bun:test";
import { ClientEngine, type ClientOutput } from "@agent-bridge/client";
import { type JsonObject, type JsonValue, utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import {
  AuthInfoSchema,
  ChangedParamsSchema,
  CLIENT_ROUTES,
  CODE_FREE_FAILURES_PER_ADDRESS,
  COVE_API_VERSION,
  HelloResultSchema,
  OPS,
  type OpName,
  parseConnectLink,
  UploadDoneSchema,
} from "@cove/backend/ops";
import { syncInbox } from "../src/inbox.js";
import { MOCK_DEFAULTS, MockHub, startMockHub } from "../src/index.js";
import { hostInfoOf } from "../src/state.js";

const NOW = MOCK_DEFAULTS.baseTimeMs;

/** Connects a real `ClientEngine` to an in-process `MockHub` without opening any sockets. */
function connectInProcess(hub: MockHub, token: string = MOCK_DEFAULTS.defaultToken) {
  const cred = hub.state.credentials.get(token);
  if (!cred) throw new Error(`missing test credential ${token}`);
  const engine = new ClientEngine({ capabilities: { "stream.delta@1": {}, "session.status@1": {} } });
  engine.tick(NOW);
  const notifications: { method: string; params?: JsonValue }[] = [];
  const terminalOutputs: { channel: number; text: string }[] = [];
  const waiting = new Map<string, (outcome: Extract<ClientOutput, { type: "response" }>) => void>();
  let closedReason: string | undefined;

  const handleOutputs = (outputs: ClientOutput[]) => {
    for (const out of outputs) {
      if (out.type === "send") hub.onClientBytes(connId, out.bytes);
      else if (out.type === "response") waiting.get(String(out.request))?.(out);
      else if (out.type === "notification") notifications.push({ method: out.method, ...(out.params === undefined ? {} : { params: out.params }) });
      else if (out.type === "terminal") terminalOutputs.push({ channel: out.channel, text: utf8Decode(out.bytes) });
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
    return new Promise((resolve) => {
      waiting.set(String(req.request), (res) => {
        waiting.delete(String(req.request));
        resolve(res.outcome);
      });
      handleOutputs(outputs);
    });
  }

  return {
    engine,
    notifications,
    terminalOutputs,
    get closedReason() {
      return closedReason;
    },
    call,
    request: (method: string, params: JsonObject = {}) => call((e) => e.request(method, params)),
    sendTerminal: (channel: number, text: string) => handleOutputs(engine.terminalInput(channel, utf8Encode(text))),
    close: () => hub.closeClient(connId),
  };
}

async function initClient(hub: MockHub, token?: string) {
  const client = connectInProcess(hub, token);
  const initRes = await client.call((e) => e.initialize({ name: "cove-desktop", version: "0.2.0" }));
  expect(initRes.ok).toBe(true);
  const helloRes = await client.request("_cove/hello", { api: [COVE_API_VERSION], client: { kind: "desktop", version: "0.2.0" } });
  expect(helloRes.ok).toBe(true);
  if (helloRes.ok) {
    expect(HelloResultSchema.safeParse(helloRes.value).success).toBe(true);
  }
  return client;
}

describe("mock hub handshake and policy", () => {
  test("refuses calls before initialize and _cove/hello", async () => {
    const hub = new MockHub({ now: () => NOW });
    const client = connectInProcess(hub);
    const early = await client.request("_cove/device/list", {});
    expect(early.ok).toBe(false);
    if (!early.ok) expect((early.error.data as { name?: string })?.name).toBe("not_initialized");
  });

  test("enforces ABP gateway policy rejections", async () => {
    const hub = new MockHub({ now: () => NOW });
    const client = await initClient(hub);
    for (const method of ["sessions/list", "sessions/watch", "sessions/import", "session/create", "session/resume", "session/adopt"]) {
      const res = await client.request(method, {});
      expect(res.ok).toBe(false);
      if (!res.ok) expect((res.error.data as { name?: string })?.name).toBe("forbidden");
    }
    const hosts = await client.request("hosts/list", {});
    expect(hosts.ok).toBe(true);
    if (hosts.ok) {
      const list = (hosts.value as { hosts: { host: { id: string } }[] }).hosts;
      expect(list.length).toBeGreaterThanOrEqual(3);
    }
  });

  test("session model choices match the host's native model ids", () => {
    const hub = new MockHub({ now: () => NOW });
    const native: Record<string, string[]> = { "claude-code": ["opus", "fable", "sonnet", "haiku"], codex: ["gpt-6.2-sol", "gpt-6.2-sol-mini"], agy: ["gemini-4-neon", "gemini-4-carbon"] };
    for (const rec of hub.state.sessions.values()) {
      const expected = native[rec.session.agent.id];
      const model = rec.session.config?.find((c) => c.category === "model");
      expect(model?.choices?.map((c) => c.value)).toEqual(expected);
      if (expected) expect(model?.value).toBe(expected[0]);
    }
    for (const device of hub.state.devices.values()) {
      const agents = hostInfoOf(device)?.capabilities?.["bridge.lifecycle@1"];
      for (const agent of (agents as { agents: { id: string; config?: { category: string; choices?: { value: string }[] }[] }[] } | undefined)?.agents ?? []) {
        expect(agent.config?.find((c) => c.category === "model")?.choices?.map((c) => c.value)).toEqual(native[agent.id]);
      }
    }
  });

  test("devices, hosts and sessions agree on distinct ABP host ids", () => {
    const hub = new MockHub({ now: () => NOW, scenarios: ["comms"] });
    const hosts = new Set<string>();
    for (const device of hub.state.devices.values()) {
      if (!device.node) continue;
      const host = hostInfoOf(device)?.host;
      expect(host?.id).toBeString();
      expect(host?.id).toBe(device.node.host_id);
      expect(hub.state.devices.has(host!.id)).toBe(false);
      expect(hosts.has(host!.id)).toBe(false);
      hosts.add(host!.id);
      for (const rec of hub.state.sessions.values()) {
        if (rec.device === device.id) expect(rec.session.host).toEqual(host);
      }
    }
  });

  test("enforces client_outdated and unsupported_version", async () => {
    const hub = new MockHub({ now: () => NOW, scenarios: ["client-outdated"] });
    const client = connectInProcess(hub);
    const res = await client.call((e) => e.initialize({ name: "cove-desktop", version: "0.2.0" }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect((res.error.data as { name?: string; min_version?: string })?.name).toBe("client_outdated");

    const hub2 = new MockHub({ now: () => NOW });
    const c2 = connectInProcess(hub2);
    await c2.call((e) => e.initialize({ name: "cove-desktop", version: "0.2.0" }));
    const badApi = await c2.request("_cove/hello", { api: [99], client: { kind: "desktop", version: "0.2.0" } });
    expect(badApi.ok).toBe(false);
    if (!badApi.ok) expect((badApi.error.data as { name?: string; api?: number[] })?.name).toBe("unsupported_version");
  });
});

describe("mock hub core _cove ops and watches", () => {
  test("lists sessions, devices, domain, worktrees and pushes _cove/changed on mutation", async () => {
    const hub = new MockHub({ now: () => NOW });
    const client = await initClient(hub);

    const sessionsRes = await client.request("_cove/session/list", { limit: 200 });
    expect(sessionsRes.ok).toBe(true);
    if (!sessionsRes.ok) return;
    const sessionsPage = OPS["session/list"].result.parse(sessionsRes.value);
    expect(sessionsPage.items.length).toBeGreaterThanOrEqual(8);
    expect(sessionsPage.cursor).toBeDefined();

    const devicesRes = await client.request("_cove/device/list", {});
    expect(devicesRes.ok).toBe(true);
    if (!devicesRes.ok) return;
    const devicesPage = OPS["device/list"].result.parse(devicesRes.value);
    expect(devicesPage.items.length).toBe(4);

    const domainRes = await client.request("_cove/domain/get", {});
    expect(domainRes.ok).toBe(true);
    if (!domainRes.ok) return;
    const domainData = OPS["domain/get"].result.parse(domainRes.value);

    const watchRes = await client.request("_cove/watch", {
      subscriptions: [
        { topic: "sessions", ...(sessionsPage.cursor ? { after: sessionsPage.cursor } : {}) },
        { topic: "devices", after: devicesPage.cursor },
        { topic: "domain", after: domainData.cursor },
        { topic: "device_resources", live: true },
      ],
    });
    expect(watchRes.ok).toBe(true);
    await Promise.resolve();

    const renamed = await client.request("_cove/domain/rename", { name: "Workshop" });
    expect(renamed.ok).toBe(true);
    const domainChanges = client.notifications.filter((n) => n.method === "_cove/changed" && (n.params as { topic?: string })?.topic === "domain");
    expect(domainChanges.length).toBeGreaterThanOrEqual(1);
    for (const n of client.notifications.filter((x) => x.method === "_cove/changed")) {
      expect(ChangedParamsSchema.safeParse(n.params).success).toBe(true);
    }
  });

  test("devices topic replay marks the caller's own device and client", async () => {
    const hub = new MockHub({ now: () => NOW });
    const client = await initClient(hub);

    const devicesRes = await client.request("_cove/device/list", {});
    expect(devicesRes.ok).toBe(true);
    if (!devicesRes.ok) return;
    const devicesPage = OPS["device/list"].result.parse(devicesRes.value);

    const renamed = await client.request("_cove/device/rename", { device: MOCK_DEFAULTS.deviceMbpId, name: "Work Mac", version: 1 });
    expect(renamed.ok).toBe(true);

    const watched = await client.request("_cove/watch", { subscriptions: [{ topic: "devices", after: devicesPage.cursor }] });
    expect(watched.ok).toBe(true);
    await Promise.resolve();

    const replayed = client.notifications.filter((n) => n.method === "_cove/changed" && (n.params as { topic?: string })?.topic === "devices");
    const upserts = replayed.flatMap((n) => (n.params as { upserts?: { id: string; local: boolean; clients: { id: string; current: boolean }[] }[] }).upserts ?? []);
    const mine = upserts.find((d) => d.id === MOCK_DEFAULTS.deviceMbpId);
    expect(mine?.local).toBe(true);
    expect(mine?.clients.find((c) => c.id === MOCK_DEFAULTS.clientDesktopId)?.current).toBe(true);
  });

  test("device/rename enforces optimistic version conflict and unique name", async () => {
    const hub = new MockHub({ now: () => NOW });
    const client = await initClient(hub);

    const badVer = await client.request("_cove/device/rename", { device: MOCK_DEFAULTS.deviceMbpId, name: "Work Mac", version: 99 });
    expect(badVer.ok).toBe(false);
    if (!badVer.ok) expect((badVer.error.data as { name?: string })?.name).toBe("conflict");

    const dup = await client.request("_cove/device/rename", { device: MOCK_DEFAULTS.deviceMbpId, name: "mac mini", version: 1 });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect((dup.error.data as { name?: string })?.name).toBe("name_taken");

    const okRes = await client.request("_cove/device/rename", { device: MOCK_DEFAULTS.deviceMbpId, name: "Work Mac", version: 1 });
    expect(okRes.ok).toBe(true);
  });

  test.each(["node/create_join", "client/create_pairing"] as const)("%s returns a secret only on the original call", async (op) => {
    const client = await initClient(new MockHub({ now: () => NOW }));
    const params = { request_id: "one-time" };
    expect((await client.request(`_cove/${op}`, params)).ok).toBe(true);
    expect(await client.request("_cove/request/get", params)).toEqual({ ok: true, value: { op: `_cove/${op}`, state: "done" } });
    expect(await client.request(`_cove/${op}`, params)).toMatchObject({ ok: false, error: { data: { name: "result_unknown", request_id: params.request_id } } });
  });

  test("switch history and the triggering user message share one receipt across clients", async () => {
    const hub = new MockHub({ now: () => NOW });
    const client = await initClient(hub);
    const session = "0190a8f0-0000-7000-8000-000000000204";
    const target = { service: null, model: "sonnet", effort: "low" };
    const prompt = { session, input_id: "after-switch", parts: [{ type: "text", text: "hello" }] };
    expect((await client.request("_cove/session/switch_service", { session, ...target })).ok).toBe(true);
    const result = await client.request("session/prompt", prompt);
    expect(result).toMatchObject({ ok: true, value: { ext: { _cove: { service_switch: { target, input_id: prompt.input_id } } } } });
    expect(await client.request("session/prompt", prompt)).toMatchObject({ ok: true, value: { replayed: true } });
    const other = await initClient(hub);
    const history = await other.request("_cove/session/switch_history", { session });
    if (!history.ok) throw new Error("expected a history page");
    const { items } = OPS["session/switch_history"].result.parse(history.value);
    expect(items).toMatchObject([{ input_id: prompt.input_id, target, outcome: "switched" }]);
    await other.request("session/subscribe", { session });
    expect(other.engine.session(session)?.items.filter((item) => item.fallback === "hello")).toMatchObject([{ ext: { _cove: { service_switch: items[0] } } }]);
  });

  test("session/create supports idempotency and rejects mismatched reuse", async () => {
    const hub = new MockHub({ now: () => NOW });
    const client = await initClient(hub);
    const reqId = "0190a8f0-0000-7000-8000-000000009999";

    const first = await client.request("_cove/session/create", {
      request_id: reqId,
      device: MOCK_DEFAULTS.deviceMiniId,
      agent: "claude-code",
      place: { worktree: "0190a8f0-0000-7000-8000-000000000101" },
    });
    expect(first.ok).toBe(true);

    const replay = await client.request("_cove/session/create", {
      request_id: reqId,
      device: MOCK_DEFAULTS.deviceMiniId,
      agent: "claude-code",
      place: { worktree: "0190a8f0-0000-7000-8000-000000000101" },
    });
    expect(replay.ok).toBe(true);
    if (first.ok && replay.ok) {
      expect((replay.value as { session: { id: string } }).session.id).toBe((first.value as { session: { id: string } }).session.id);
    }

    const mismatch = await client.request("_cove/session/create", {
      request_id: reqId,
      device: MOCK_DEFAULTS.deviceMiniId,
      agent: "codex",
      place: { worktree: "0190a8f0-0000-7000-8000-000000000101" },
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect((mismatch.error.data as { name?: string })?.name).toBe("idempotency_mismatch");

    const status = await client.request("_cove/request/get", { request_id: reqId });
    expect(status.ok).toBe(true);
    if (status.ok) expect((status.value as { state: string }).state).toBe("done");
  });

  test("first input appears when creating, forking a selected turn and resuming", async () => {
    const hub = new MockHub({ now: () => NOW });
    const c = await initClient(hub);
    const first = (id: string) => ({ input_id: id, parts: [{ type: "text", text: id }] });
    const get = async (method: string, params: JsonObject) => {
      const result = await c.request(method, params);
      if (!result.ok) throw new Error(JSON.stringify(result.error));
      return result.value as { token?: string; session?: { id: string }; turns?: number };
    };
    const created = await get("_cove/session/create", {
      request_id: "new-first",
      agent: "claude-code",
      config: { model: "sonnet", effort: "low" },
      form: "terminal",
      device: MOCK_DEFAULTS.deviceMiniId,
      place: { worktree: "0190a8f0-0000-7000-8000-000000000101" },
      first_input: first("one"),
    });
    const session = created.session!.id;
    await get("session/subscribe", { session });
    const original = c.engine.session(session)!;
    expect(original.items.map((i) => i.fallback)).toEqual(["one", "echo: one"]);
    expect(original.session.capabilities["session.prompt@1"]).toBeDefined();
    expect(original.session.capabilities["interaction.release@1"]).toBeDefined();
    expect(original.session.config?.map((c) => [c.id, c.value])).toContainEqual(["effort", "low"]);
    await get("session/prompt", { session, ...first("two") });
    const preview = await get("session/fork", { session, at: original.turns[0]!.id, preview: true });
    expect(preview.turns).toBe(1);
    const fork = await get("session/fork", { session, token: preview.token!, idempotency_key: "make-fork", first_input: first("fork-first") });
    await get("session/subscribe", { session: fork.session!.id });
    expect(c.engine.session(fork.session!.id)?.items.map((i) => i.fallback)).toEqual(["one", "echo: one", "fork-first", "echo: fork-first"]);
    await get("session/close", { session, mode: "terminate", idempotency_key: "close" });
    const archive = hub.state.sessions.get(session)!;
    const tree = hub.state.workspaces.get(archive.session.workspace!.id)!.worktrees.find((w) => w.id === archive.worktree!.id)!;
    tree.branch = "switched";
    archive.branch_gone = true;
    expect(await get("_cove/session/resume_preview", { session })).toMatchObject({ needs: "ready" });
    await get("_cove/session/resume", { session, request_id: "resume-first", first_input: first("resume-first") });
    await get("session/subscribe", { session });
    expect(c.engine.session(session)?.items.map((i) => i.fallback)).toContain("echo: resume-first");
    expect(c.engine.session(session)?.session.workspace?.branch).toBe("switched");
    expect(archive.worktree?.branch).toBe("switched");
  });

  test("terminal drafts hold inputs on both devices and draining skips the cancelled one", async () => {
    const hub = new MockHub({ now: () => NOW });
    const desk = await initClient(hub);
    const phone = await initClient(hub);
    const session = "0190a8f0-0000-7000-8000-000000000204";
    await desk.request("session/subscribe", { session, terminal: true });
    await phone.request("session/subscribe", { session });
    const ch = desk.engine.terminalChannel(session)!;
    desk.sendTerminal(ch, "desk draft");
    expect(phone.engine.status(session)?.input_draft).toBe(true);
    for (const id of ["a", "b", "c"])
      expect(await phone.request("session/prompt", { session, input_id: id, parts: [{ type: "text", text: id }] })).toMatchObject({ ok: true, value: { state: "queued" } });
    await phone.request("input/cancel", { session, input_id: "c" });
    expect(
      desk.engine
        .session(session)
        ?.inputs.filter((i) => i.state === "queued")
        .sort((a, b) => a.position! - b.position!)
        .map((i) => i.id),
    ).toEqual(["a", "b"]);
    desk.sendTerminal(ch, "\r");
    const messages = phone.engine
      .session(session)
      ?.items.filter((i) => i.body.type === "user_message")
      .map((i) => i.fallback);
    expect(messages?.slice(-3)).toEqual(["desk draft", "a", "b"]);
  });

  test("ABP session subscribe, echo prompt, permission card, item/content and terminal echo work", async () => {
    const hub = new MockHub({ now: () => NOW });
    const client = await initClient(hub);
    const sid = "0190a8f0-0000-7000-8000-000000000204";

    const sub = await client.request("session/subscribe", { session: sid, terminal: true });
    expect(sub.ok).toBe(true);
    expect(client.engine.session(sid)).toBeDefined();
    const channel = client.engine.terminalChannel(sid);
    expect(channel).toBeDefined();

    // Terminal input echoes back over FrameKind.TerminalOutput.
    if (channel !== undefined) {
      client.sendTerminal(channel, "ls\r");
      expect(client.terminalOutputs.some((o) => o.channel === channel && o.text.includes("ls"))).toBe(true);
    }

    // Normal echo prompt.
    const prompt1 = await client.request("session/prompt", { session: sid, input_id: "in-1", parts: [{ type: "text", text: "hello cove" }] });
    expect(prompt1.ok).toBe(true);
    const snap1 = client.engine.session(sid);
    expect(snap1?.items.some((it) => it.body.type === "agent_message" && it.body.text === "echo: hello cove")).toBe(true);

    const item = snap1?.items.find((it) => it.body.type === "agent_message" && it.body.text === "echo: hello cove");
    const shortPage = await client.request("item/content", { session: sid, item: item!.id, field: "text", offset: 6, length: 5 });
    expect(shortPage).toMatchObject({ ok: true, value: { text: "hello", total_bytes: 16, eof: false } });

    // Permission trigger + respond.
    const prompt2 = await client.request("session/prompt", { session: sid, input_id: "in-2", parts: [{ type: "text", text: "ask git status" }] });
    expect(prompt2.ok).toBe(true);
    const pendingInt = client.engine.session(sid)?.interactions.find((i) => i.state === "pending");
    expect(pendingInt).toBeDefined();
    if (pendingInt) {
      const answered = await client.request("interaction/respond", { session: sid, interaction: pendingInt.id, occurrence: pendingInt.occurrence, option: "allow" });
      expect(answered.ok).toBe(true);
      expect(client.engine.session(sid)?.interactions.find((i) => i.id === pendingInt.id)?.state).toBe("resolved");
    }

    // Long tool output read via `item/content`.
    const content = await client.request("item/content", { session: "0190a8f0-0000-7000-8000-000000000203", item: "i2", field: "output" });
    expect(content.ok).toBe(true);
    if (content.ok) {
      expect((content.value as { text: string; eof: boolean }).eof).toBe(true);
      expect((content.value as { text: string }).text).toContain("test/retry.test.ts:45");
    }
  });

  test("runtime client offers can be set and cleared on the public discovery route", async () => {
    const hub = new MockHub({ now: () => NOW });
    const client = await initClient(hub);
    const info = async () => AuthInfoSchema.parse(await (await hub.handleHttp(new Request("https://127.0.0.1/auth/info"))).json());
    expect((await info()).latest_client).toBeUndefined();
    const latest_client = { ios: { version: "1.0.2" } };
    expect((await client.request("_cove/_mock/set", { latest_client })).ok).toBe(true);
    expect((await info()).latest_client).toEqual(latest_client);
    expect((await client.request("_cove/_mock/set", { latest_client: null })).ok).toBe(true);
    expect((await info()).latest_client).toBeUndefined();
  });

  test("runtime _cove/_mock/set switches scenarios and replay-reset triggers watch reset", async () => {
    const hub = new MockHub({ now: () => NOW });
    const client = await initClient(hub);

    const before = await client.request("_cove/domain/get", {});
    expect(before.ok).toBe(true);
    const oldCursor = before.ok ? (before.value as { cursor: { epoch: number; seq: number } }).cursor : { epoch: 1, seq: 0 };

    const switched = await client.request("_cove/_mock/set", { scenario: ["offline-node", "backup-failed", "update-failed", "replay-reset"] });
    expect(switched.ok).toBe(true);

    const after = await client.request("_cove/domain/get", {});
    expect(after.ok).toBe(true);
    if (after.ok) {
      const dom = (after.value as { domain: { backup: { last?: { ok: boolean } }; update: { round?: { state: string } } } }).domain;
      expect(dom.backup.last?.ok).toBe(false);
      expect(dom.update.round?.state).toBe("failed");
    }

    const watchAgain = await client.request("_cove/watch", { subscriptions: [{ topic: "domain", after: oldCursor }] });
    expect(watchAgain.ok).toBe(true);
    if (watchAgain.ok) {
      expect((watchAgain.value as { subscriptions: { reset: boolean }[] }).subscriptions[0]?.reset).toBe(true);
    }
  });
});

describe("mock hub HTTP endpoints and contract suite", () => {
  test("failed pairing attempts from one address wait, and a good code works once the wait is over", async () => {
    let t = NOW;
    const hub = new MockHub({ now: () => t });
    const attempt = async (code: string) =>
      hub.handleHttp(
        new Request("https://127.0.0.1/auth/pair", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            code,
            client: { kind: "desktop", app_version: "0.2.0", device_name: "Test Mac", platform: "macos", os_version: "26.1" },
          }),
        }),
        "10.0.0.9",
      );
    for (let i = 0; i <= CODE_FREE_FAILURES_PER_ADDRESS; i++) expect((await attempt("cvt_wrong_" + i)).status).toBe(409);
    const limited = await attempt("cvt_wrong_again");
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ error: { name: "rate_limited", retry_after_s: 30 } });
    t += 30_000;
    expect((await attempt(MOCK_DEFAULTS.pairingCode)).status).toBe(200);
  });

  test("HTTP /healthz, /auth/info, /auth/pair, resumable /files upload/download and /notify sync", async () => {
    const hub = new MockHub({ now: () => NOW });

    const health = await hub.handleHttp(new Request("https://127.0.0.1/healthz"));
    expect(health.status).toBe(200);

    const infoRes = await hub.handleHttp(new Request("https://127.0.0.1/auth/info"));
    expect(infoRes.status).toBe(200);
    expect(AuthInfoSchema.safeParse(await infoRes.json()).success).toBe(true);

    const pairRes = await hub.handleHttp(
      new Request("https://127.0.0.1/auth/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: MOCK_DEFAULTS.pairingCode,
          client: { kind: "desktop", app_version: "0.2.0", device_name: "Test Mac", platform: "macos", os_version: "26.1" },
        }),
      }),
    );
    expect(pairRes.status).toBe(200);
    const paired = CLIENT_ROUTES["POST /auth/pair"].response.parse(await pairRes.json());
    const authHeader = { authorization: `Bearer ${paired.credential}` };

    // Resumable two-chunk file upload + Range download.
    const payload = utf8Encode("hello-attachment-bytes");
    const createUpload = await hub.handleHttp(
      new Request("https://127.0.0.1/files/uploads", {
        method: "POST",
        headers: { ...authHeader, "content-type": "application/json" },
        body: JSON.stringify({ name: "note.txt", mime: "text/plain", size: payload.length }),
      }),
    );
    expect(createUpload.status).toBe(201);
    const { upload } = CLIENT_ROUTES["POST /files/uploads"].response.parse(await createUpload.json());

    const p1 = await hub.handleHttp(
      new Request(`https://127.0.0.1/files/uploads/${upload}`, {
        method: "PATCH",
        headers: { ...authHeader, "upload-offset": "0" },
        body: payload.subarray(0, 6),
      }),
    );
    expect(p1.status).toBe(204);
    expect(p1.headers.get("upload-offset")).toBe("6");

    const head = await hub.handleHttp(new Request(`https://127.0.0.1/files/uploads/${upload}`, { method: "HEAD", headers: authHeader }));
    expect(head.headers.get("upload-offset")).toBe("6");

    const p2 = await hub.handleHttp(
      new Request(`https://127.0.0.1/files/uploads/${upload}`, {
        method: "PATCH",
        headers: { ...authHeader, "upload-offset": "6" },
        body: payload.subarray(6),
      }),
    );
    expect(p2.status).toBe(200);
    const done = UploadDoneSchema.parse(await p2.json());
    expect(done.kind).toBe("file");
    expect(done.ref).toMatch(/^[0-9a-f]{64}$/);

    const dl = await hub.handleHttp(new Request(`https://127.0.0.1/files/${done.ref}`, { headers: { ...authHeader, range: "bytes=0-4" } }));
    expect(dl.status).toBe(206);
    expect(await dl.text()).toBe("hello");

    // SSE `/notify` pushes `sync` immediately.
    const auth = hub.authenticate(new Request("https://127.0.0.1/notify", { headers: authHeader }));
    expect(auth.ok).toBe(true);
    if (auth.ok) {
      const sse = hub.createNotifyResponse(auth.cred);
      const reader = sse.body!.getReader();
      const firstChunk = await reader.read();
      const text = utf8Decode(firstChunk.value ?? new Uint8Array());
      expect(text).toContain("event: sync");
      await reader.cancel();
    }
  });

  test("validates core M1 operations directly against @cove/backend/ops schemas", () => {
    const hub = new MockHub({ now: () => NOW, scenarios: ["single-device", "empty"] });
    const missing = "0190a8f0-0000-7000-8000-000000000000";
    const checks: { op: OpName; params: unknown; expectError?: string }[] = [
      { op: "request/get", params: { request_id: missing }, expectError: "not_found" },
      { op: "session/list", params: { limit: 200 } },
      { op: "session/list", params: { archived: true } },
      { op: "session/list", params: { limit: 201 }, expectError: "invalid_params" },
      { op: "device/list", params: {} },
      { op: "device/get", params: { device: missing }, expectError: "not_found" },
      { op: "domain/get", params: {} },
      { op: "client/create_pairing", params: { request_id: "0190a8ff-0000-7000-8000-0000000000aa" } },
      { op: "worktree/list", params: {} },
      { op: "client/notify_prefs", params: {} },
      { op: "provider/list", params: {} },
      { op: "task/list", params: {} },
    ];
    for (const c of checks) {
      const outcome = hub.callOp(c.op, c.params);
      if (c.expectError) {
        expect(outcome.ok).toBe(false);
        if (!outcome.ok) expect(outcome.error.name).toBe(c.expectError);
      } else {
        expect(outcome.ok).toBe(true);
        if (outcome.ok) expect(OPS[c.op].result.safeParse(outcome.result).success).toBe(true);
      }
    }
  });

  test("starts self-signed TLS server with a base64 SPKI fingerprint in its connect link", async () => {
    const running = startMockHub({ port: 0, tls: true, now: () => NOW });
    try {
      expect(running.fingerprint).toMatch(/^[A-Za-z0-9+/]{43}=$/);
      expect(running.pinnedPubKey).toBe(`sha256//${running.fingerprint}`);
      expect(parseConnectLink(running.connectLink)).toEqual({
        ok: true,
        target: { hub_id: expect.any(String), addrs: [expect.stringMatching(/^127\.0\.0\.1:\d+$/)], fingerprint: running.fingerprint, code: MOCK_DEFAULTS.pairingCode },
      });
      const res = await fetch(`${running.url}/healthz`, { tls: { rejectUnauthorized: false } } as RequestInit);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: "ok" });
    } finally {
      await running.stop();
    }
  });
});

describe("mock hub /notify (api.md §4.3, §4.4, §5.1)", () => {
  const AUTH = { authorization: `Bearer ${MOCK_DEFAULTS.defaultToken}` };
  const posted = (id: string, session: string, kind: "pending" | "done" | "error" = "pending") => ({ id, kind, session, title: "t", device: "Mac mini", sound: true });

  /** The desktop's stream, read event by event. */
  function open(hub: MockHub, headers: Record<string, string> = AUTH) {
    const auth = hub.authenticate(new Request("https://mock.local/notify", { headers }));
    if (!auth.ok) throw new Error("not authenticated");
    const res = hub.createNotifyResponse(auth.cred);
    let reader: { read(): Promise<{ done: true; value?: undefined } | { done: false; value: Uint8Array }> } | undefined;
    let buffered = "";
    /** The next event, or null once the stream has ended. */
    const next = async (): Promise<{ event: string; data: unknown } | null> => {
      for (;;) {
        const end = buffered.indexOf("\n\n");
        if (end >= 0) {
          const block = buffered.slice(0, end);
          buffered = buffered.slice(end + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1] ?? "message";
          const data = /^data: (.*)$/m.exec(block)?.[1];
          return { event, data: data === undefined ? undefined : JSON.parse(data) };
        }
        reader ??= res.body?.getReader();
        const chunk = await reader?.read();
        if (!chunk || chunk.done) return null;
        buffered += utf8Decode(chunk.value);
      }
    };
    return { res, next };
  }

  test("a phone is refused with 403 forbidden, and a hub with push off with 409 module_disabled", async () => {
    const hub = new MockHub({ now: () => NOW });
    hub.state.credentials.set("ios-token", { token: "ios-token", clientId: MOCK_DEFAULTS.clientIosId, deviceId: MOCK_DEFAULTS.devicePhoneId, revoked: false });
    const phone = open(hub, { authorization: "Bearer ios-token" }).res;
    expect(phone.status).toBe(403);
    expect(((await phone.json()) as { error: { name: string } }).error.name).toBe("forbidden");

    hub.setScenario(undefined, { modules: ["automations", "backup"] });
    const off = open(hub).res;
    expect(off.status).toBe(409);
    expect(((await off.json()) as { error: { name: string; module?: string } }).error).toMatchObject({ name: "module_disabled", module: "push" });
    // Where the person is belongs to the hub itself, whatever is told about it.
    expect(hub.callOp("presence/report", { active: true })).toMatchObject({ ok: true });
  });

  test("notification answers have no HTTP route", async () => {
    const hub = new MockHub({ now: () => NOW });
    const response = await hub.handleHttp(new Request("https://mock.local/actions/respond", { method: "POST", headers: AUTH, body: "{}" }));
    expect(response.status).toBe(404);
  });

  test("POST /presence requires the reporting desktop's own open stream and never marks a session seen", async () => {
    const hub = new MockHub({ now: () => NOW });
    const post = (body: unknown, headers = AUTH) => hub.handleHttp(new Request("https://mock.local/presence", { method: "POST", headers, body: JSON.stringify(body) }));
    const unseen = hub.state.notifications.map((n) => n.id);
    expect((await post({ active: true })).status).toBe(403);
    const stream = open(hub);
    expect((await stream.next())?.event).toBe("sync");
    expect((await post({ active: true })).status).toBe(204);
    expect((await post({ active: false })).status).toBe(204);
    expect((await post({ active: true, foreground_session: "other" })).status).toBe(400);
    expect((await post({ active: true }, { authorization: "Bearer unknown" })).status).toBe(401);
    hub.state.credentials.set("phone", { token: "phone", clientId: MOCK_DEFAULTS.clientIosId, deviceId: MOCK_DEFAULTS.devicePhoneId, revoked: false });
    expect((await post({ active: true }, { authorization: "Bearer phone" })).status).toBe(403);
    expect(hub.state.notifications.map((n) => n.id)).toEqual(unseen);
    hub.announceRestart();
    expect((await post({ active: true })).status).toBe(403);
    hub.setScenario(undefined, { modules: ["automations"] });
    expect((await post({ active: true })).status).toBe(409);
  });

  test("the stream says why before it closes: hub_restarting, then credential_revoked", async () => {
    const hub = new MockHub({ now: () => NOW });
    const first = open(hub);
    expect((await first.next())?.event).toBe("sync");
    hub.announceRestart();
    expect(await first.next()).toEqual({ event: "_cove/connection/closing", data: { reason: "hub_restarting" } });
    expect(await first.next()).toBeNull();

    const second = open(hub);
    expect((await second.next())?.event).toBe("sync");
    const logout = await hub.handleHttp(new Request("https://mock.local/auth/logout", { method: "POST", headers: AUTH }));
    expect(logout.status).toBe(204);
    expect(await second.next()).toEqual({ event: "_cove/connection/closing", data: { reason: "credential_revoked" } });
    expect(await second.next()).toBeNull();
  });

  test("seeing a session withdraws every notification of it: mark_seen, or a report with it in front", async () => {
    const hub = new MockHub({ now: () => NOW });
    const [a, b] = [...hub.state.sessions.keys()];
    if (!a || !b) throw new Error("two sessions expected");
    hub.state.notifications = [];
    const stream = open(hub);
    expect(await stream.next()).toEqual({ event: "sync", data: { items: [] } });
    hub.pushNotification(posted("n1", a, "pending"));
    hub.pushNotification(posted("n2", a, "error"));
    hub.pushNotification(posted("n3", b, "done"));
    for (const id of ["n1", "n2", "n3"]) expect(await stream.next()).toMatchObject({ event: "posted", data: { id } });

    expect(hub.callOp("presence/report", { active: false, foreground_session: b })).toMatchObject({ ok: true });
    expect(hub.callOp("session/mark_seen", { session: a, seen_at: "2030-01-01T00:00:00Z" })).toMatchObject({ ok: true });
    expect(await stream.next()).toEqual({ event: "withdrawn", data: { ids: ["n1", "n2"] } });
    expect(hub.callOp("presence/report", { active: true, foreground_session: b })).toMatchObject({ ok: true });
    expect(await stream.next()).toEqual({ event: "withdrawn", data: { ids: ["n3"] } });
    expect(hub.state.notifications).toEqual([]);
  });

  test("the mock inbox keeps async questions through other sessions' letters until the person replies", () => {
    const { state } = new MockHub({ now: () => NOW });
    const rec = [...state.sessions.values()].find((s) => !s.purpose && !s.archived_at && s.items.length)!;
    const base = { ...rec.items[0]!, final: true, id: "async-ask", created_at: "2030-01-01T00:00:00Z" };
    rec.items.push({ ...base, body: { type: "agent_message", delivery: "async", text: "", questions: [{ title: "Ship?" }] } });
    syncInbox(state, undefined, rec);
    const entry = [...state.inbox.values()].find((e) => e.request === base.id)!;
    expect(entry).toMatchObject({ state: "open", interaction_kind: "question", waits: false });
    for (const kind of ["agent", "device"]) {
      rec.items.push({ ...base, id: kind, created_at: "2030-01-01T00:01:00Z", body: { type: "user_message", text: "Yes", origin: "client" }, ext: { _cove: { from: { kind } } } });
      syncInbox(state, undefined, rec);
      expect(entry.state).toBe(kind === "agent" ? "open" : "gone");
    }
  });

  test.each(["session/prompt", "session/steer"])("the mock inbox keeps the other question after a targeted %s until an ordinary message follows", async (method) => {
    const hub = new MockHub({ now: () => NOW });
    const client = await initClient(hub);
    const session = method === "session/steer" ? "0190a8f0-0000-7000-8000-000000000203" : "0190a8f0-0000-7000-8000-000000000204";
    const rec = hub.state.sessions.get(session)!;
    for (const id of ["one", "two"]) {
      rec.items.push({ ...rec.items[0]!, id, created_at: new Date(NOW - 1000).toISOString(), final: true, body: { type: "agent_message", delivery: "async", text: "", questions: [{ title: id }] } });
    }
    syncInbox(hub.state, undefined, rec);
    const shown = () => [...hub.state.inbox.values()].filter((e) => e.session === session && e.interaction_kind === "question" && e.state === "open").map((e) => e.request);
    expect(shown()).toEqual(["one", "two"]);
    const parts = [{ type: "text", text: "Yes" }];
    const ext = { _cove_async: { reply_to: "two" } };
    expect(await client.request(method, { session, input_id: "reply", parts, ext })).toMatchObject({ ok: true });
    expect(shown()).toEqual(["one"]);
    expect(await client.request(method, { session, input_id: "ordinary", parts })).toMatchObject({ ok: true });
    expect(shown()).toEqual([]);
  });

  test("the mock inbox compares the queued input time, not the time of delivery", async () => {
    let time = NOW;
    const hub = new MockHub({ now: () => time });
    const client = await initClient(hub);
    const session = "0190a8f0-0000-7000-8000-000000000203";
    const rec = hub.state.sessions.get(session)!;
    const ask = (id: string) => {
      rec.items.push({ ...rec.items[0]!, id, final: true, created_at: new Date(time).toISOString(), body: { type: "agent_message", delivery: "async", text: "", questions: [{ title: id }] } });
      syncInbox(hub.state, undefined, rec);
    };
    ask("earlier");
    time += 1000;
    expect(await client.request("session/prompt", { session, input_id: "queued", parts: [{ type: "text", text: "Blue" }], when_busy: "queue" })).toMatchObject({
      ok: true,
      value: { state: "queued" },
    });
    time += 1000;
    ask("later");
    time += 1000;
    expect(await client.request("input/send_now", { session, input_id: "queued" })).toMatchObject({ ok: true });
    expect([...hub.state.inbox.values()].filter((e) => e.session === session && e.interaction_kind === "question" && e.state === "open").map((e) => e.request)).toEqual(["later"]);
  });

  test("seeing a session takes how it ended out of the inbox, and nothing else", () => {
    const hub = new MockHub({ now: () => NOW });
    const [a, b] = [...hub.state.sessions.keys()];
    if (!a || !b) throw new Error("two sessions expected");
    const at = "2026-12-01T00:00:00Z";
    const entry = (id: string, session: string, over: object) =>
      hub.state.inbox.set(id, { id, session, kind: "done", state: "open", version: 1, request: id, occurrence: "", waits: false, at, ...over });
    hub.state.inbox.clear();
    entry("marked", a, {});
    entry("shown", b, {});
    entry("later", b, { state: "later" });
    entry("failed", b, { kind: "error" });
    const open = () => [...hub.state.inbox.values()].filter((e) => e.state !== "gone").map((e) => e.id);
    hub.callOp("presence/report", { active: false, foreground_session: b });
    expect(open()).toEqual(["marked", "shown", "later", "failed"]);
    hub.callOp("session/mark_seen", { session: a, seen_at: "2030-01-01T00:00:00Z" });
    expect(open()).not.toContain("marked");
    hub.callOp("presence/report", { active: true, foreground_sessions: [a, b] });
    expect(open()).toEqual(expect.arrayContaining(["later", "failed"]));
    expect(open()).not.toContain("shown");
  });
});
