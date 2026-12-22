// B6 acceptance: the real gateway and NodeRuntime, with local PGlite, memory links, a fake clock and scripted PTYs.
import { expect, test } from "bun:test";
import { access } from "node:fs/promises";
import { isJsonObject, METHODS, SessionResultSchema } from "@agent-bridge/protocol";

import { ControlRequestError } from "../../src/node/hub-link/control.js";
import type { NodeRuntime } from "../../src/node/runtime.js";
import { OPS, opMethod } from "../../src/ops/index.js";
import { RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { addService, claudeId, createWith, deviceCode, loginUrl, ModelHarness } from "./b6-harness.js";
import { expectError, readResult } from "./case.js";
import { ids } from "./fixtures.js";
import { peerCli } from "./peer-cli.js";
import { changes, type Subscriber, watch } from "./topics.js";

const oldKey = "fixture-third-party-old-1111";
const newKey = "fixture-third-party-new-2222";
const failingKey = "fixture-third-party-fails-3333";
const model = "deepseek-v4-pro";
const COVE = "_cove";

async function runB6(run: (h: ModelHarness, node: NodeRuntime, client: Subscriber) => Promise<void>): Promise<void> {
  const f = await RealHubNodeFixture.create();
  try {
    const h = new ModelHarness(f);
    const node = await h.start();
    const client = await f.openOwner();
    try {
      await run(h, node, client);
    } finally {
      await client.peer.close();
    }
  } finally {
    await f.close();
  }
}

function listed(client: Subscriber, archived = false) {
  return client.call(opMethod("session/list"), { archived }).then((reply) => readResult(reply, OPS["session/list"].result));
}

function permissionMode(args: readonly string[]) {
  const flag = args.indexOf("--permission-mode");
  return flag < 0 ? undefined : args[flag + 1];
}

function refusedLaunch(node: NodeRuntime, session: string, launchId: string) {
  return node.control.requestLaunchParams({ session, launch_id: launchId }).catch((error: unknown) => {
    if (!(error instanceof ControlRequestError)) throw error;
    return error.nodeError;
  });
}

test("B6 real node and hub: P11 while logged out, credentials only to the launch's node, and fork inherits the same service", async () => {
  await runB6(async (h, node, client) => {
    const other = await h.f.startNode({ identity: { device: ids.otherDevice, host: ids.otherHost } });
    await h.f.waitForLinks(other);
    expectError(await createWith(client, "subscription-no-login"), "agent_unavailable", { agent: claudeId, device: ids.personalDevice, reasons: ["auth_required"] });
    expect(h.launches).toHaveLength(0);

    const launches: unknown[] = [];
    node.bridge.onOutput((output) => {
      if (output.type === "launch") launches.push(output);
    });
    const service = await addService(client, "First service", oldKey);
    const observed = Promise.withResolvers<{ readonly session: string; readonly launch_id: string }>();
    const allow = Promise.withResolvers<void>();
    h.f.wire.beforeNodeFrame = (device, frame) => {
      if (device !== ids.personalDevice || frame.type !== "launch_params" || frame.launch_id === undefined) return undefined;
      observed.resolve({ session: frame.session, launch_id: frame.launch_id });
      return allow.promise;
    };
    const opening = createWith(client, "third-party-start", service, model);
    const early = await Promise.race([
      observed.promise,
      opening.then((reply) => {
        throw new Error("opening completed before requesting launch parameters: " + (reply.error?.data.name ?? "unexpected success"));
      }),
    ]);
    try {
      expect(h.f.hub.launches.find(early.launch_id)).toMatchObject({ service, agent: claudeId, model, device: ids.personalDevice });
      expect(await refusedLaunch(other, early.session, early.launch_id)).toMatchObject({ name: "forbidden" });
    } finally {
      allow.resolve();
      delete h.f.wire.beforeNodeFrame;
    }
    const created = readResult(await opening, OPS["session/create"].result);
    const parent = created.session.id;
    expect(parent).toBe(early.session);
    expect(created.session.ext?._cove).toMatchObject({ service, model });
    expect(launches).toMatchObject([{ external_auth: true, ext: { [COVE]: { service, model } } }]);
    expect(h.last().env).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: oldKey,
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_MODEL: model,
      CLAUDE_CODE_EFFORT_LEVEL: "high",
      ANTHROPIC_DEFAULT_OPUS_MODEL: model,
      ANTHROPIC_DEFAULT_FABLE_MODEL: model,
      ANTHROPIC_DEFAULT_SONNET_MODEL: model,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
      ANTHROPIC_SMALL_FAST_MODEL: model,
      CLAUDE_CODE_SUBAGENT_MODEL: model,
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: "1048576",
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: "786432",
    });
    const args = h.last().request.args;
    expect(args).toContain("--allow-dangerously-skip-permissions");
    expect(permissionMode(args)).toBe("bypassPermissions");
    expect(h.last().env).not.toHaveProperty("CLAUDE_CODE_SUBPROCESS_ENV_SCRUB");
    expect(h.last().request.cwd).toBe(h.subdir);
    expect(await refusedLaunch(node, parent, early.launch_id)).toMatchObject({ name: "forbidden" });

    await h.hook(node, parent, "SessionStart", { permission_mode: "acceptEdits" });
    await h.tick(node);
    const preview = readResult(await client.call("session/fork", { session: parent, preview: true }), METHODS["session/fork"].result);
    if (!("token" in preview)) throw new Error("no ABP fork preview");
    const registrations = readResult(await client.call(opMethod("model/list"), { provider: service }), OPS["model/list"].result).items;
    const original = registrations.find((entry) => entry.name === model);
    if (!original) throw new Error("Missing model registration");
    const name = "org/renamed-model";
    const edited = { model: original.id, version: original.version, name };
    readResult(await client.call(opMethod("model/update"), edited), OPS["model/update"].result);
    expectError(await client.call(opMethod("model/update"), edited), "conflict");
    const menu = readResult(await client.call(opMethod("model/menu"), { device: ids.personalDevice, agent: claudeId, provider: service }), OPS["model/menu"].result);
    expect(menu.items).toContainEqual({ name, efforts: ["low", "high"], default_effort: "high", image_input: false });
    expect(menu.items.map((entry) => entry.name)).not.toContain(model);
    const fork = readResult(
      await client.call("session/fork", {
        session: parent,
        token: preview.token,
        idempotency_key: "fork-b6",
        ext: { [COVE]: { service: ids.missing, model: "spoofed-model", launch: "spoofed-launch" } },
      }),
      SessionResultSchema,
    ).session;
    expect(fork.ext?._cove).toMatchObject({ service, model: name, effort: "high" });
    expect(permissionMode(h.last().request.args)).toBe("acceptEdits");
    expect(h.last().request.args).not.toContain("--allow-dangerously-skip-permissions");
    expect(fork.config?.find((option) => option.id === "mode")?.value).toBe("acceptEdits");
    expect(h.last().env?.ANTHROPIC_MODEL).toBe(name);
    expect(JSON.stringify(fork)).not.toContain("spoofed-");
    expect(h.last().request.session).toBe(fork.id);
    expect(h.last().request.cwd).toBe(h.subdir);
    expect(h.last().env?.ANTHROPIC_AUTH_TOKEN).toBe(oldKey);
    const usage = await h.f.db.query("select service_id, subdir from sessions where id in ($1,$2) order by id", [parent, fork.id]);
    expect(usage.rows).toEqual([
      { service_id: service, subdir: "docs" },
      { service_id: service, subdir: "docs" },
    ]);

    const ciphertext = await h.f.db.query("select secrets_ciphertext, config_text from providers where id = $1", [service]);
    const stored = ciphertext.rows[0]?.secrets_ciphertext;
    expect(stored).toBeInstanceOf(Uint8Array);
    if (stored instanceof Uint8Array) expect(new TextDecoder().decode(stored)).not.toContain(oldKey);
    const records = await h.f.db.query("select to_jsonb(audit_log) as item from audit_log union all select result from requests union all select summary::jsonb from abp_summaries");
    const list = await client.call(opMethod("provider/list"), {});
    expect(JSON.stringify([records.rows, created, fork, list, launches, h.logs, h.launches.map((spawn) => spawn.request.args)])).not.toContain(oldKey);

    const onlyLaunchParams = h.f.wire.down.filter((frame) => JSON.stringify(frame).includes(oldKey));
    expect(onlyLaunchParams).toHaveLength(2);
    expect(onlyLaunchParams.every((frame) => frame.type === "launch_params_result" && frame.ok)).toBe(true);
  });
});

test("B6 real node and hub: next prompt waits for exit, reaches the new run once, and failed launch rolls back without sending it", async () => {
  await runB6(async (h, node, client) => {
    const service = await addService(client, "Old", oldKey);
    const live = await addService(client, "New", newKey);
    const broken = await addService(client, "Fails", failingKey);
    const created = readResult(await createWith(client, "switch-start", service, "deepseek-flash"), OPS["session/create"].result);
    const session = created.session.id;
    const initial = h.last();
    await h.hook(node, session);
    initial.pty.ready();
    await h.tick(node);

    const cursor = (await listed(client)).cursor;
    await watch(client, "sessions", cursor);
    const choose = (service: string, model?: string) => client.call(opMethod("session/switch_service"), { session, service, ...(model === undefined ? {} : { model }) });
    expect(readResult(await choose(live, model), OPS["session/switch_service"].result).pending).toEqual({ service: live, model });
    const pending = changes(client.peer, "sessions");
    expect(pending.at(-1)?.raw.upserts).toMatchObject([{ service, pending_switch: { service: live, model } }]);
    const prompt = (inputId: string, text: string) => client.call("session/prompt", { session, input_id: inputId, parts: [{ type: "text", text }] });
    expectError(await prompt("", "invalid"), "invalid_params");
    expect(readResult(await client.call(opMethod("session/switch_history"), { session }), OPS["session/switch_history"].result).items).toEqual([]);

    const switched = waitForLaunch(node, session);
    const firstPrompt = prompt("new-service-message", "sent exactly once to the new run");
    await waitForStop(Promise.race([initial.pty.written("/exit"), initial.pty.stopped.promise]), firstPrompt);
    expect(h.launches).toHaveLength(1);
    await h.exit(node, session, initial.pty);
    expect(await switched).toBe(true);
    const active = h.last();
    expect(active.request.cwd).toBe(h.subdir);
    expect(active.env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: newKey, ANTHROPIC_MODEL: model });
    active.pty.ready();
    await h.tick(node);
    const receipt = readResult(await firstPrompt, METHODS["session/prompt"].result);
    expect(receipt.input_id).toBe("new-service-message");
    const switchedTo = { input_id: receipt.input_id, outcome: "switched", target: { service: live, model, effort: "high" } };
    expect(receipt.ext).toMatchObject({ [COVE]: { service_switch: switchedTo, from: { kind: "device" } } });
    await active.pty.written("sent exactly once to the new run");
    await h.hook(node, session, "UserPromptSubmit", { prompt_id: "native-prompt", prompt: "sent exactly once to the new run" });
    await h.hook(node, session, "Stop", { permission_mode: "plan" });
    active.pty.ready();
    await h.tick(node);
    expect(active.pty.writes.join("").split("sent exactly once to the new run")).toHaveLength(2);
    expect(initial.pty.writes.join("")).not.toContain("sent exactly once");
    const selected = (await listed(client)).items.find((row) => row.summary.id === session);
    expect(selected?.service).toBe(live);
    expect(selected?.pending_switch).toBeUndefined();
    expect((await listed(client, true)).items.some((row) => row.summary.id === session)).toBe(false);

    const history = async (reader: Subscriber, after?: string) =>
      readResult(await reader.call(opMethod("session/switch_history"), { session, limit: 2, ...(after && { after }) }), OPS["session/switch_history"].result);
    const phone = await h.f.openClient("phone");
    const firstPage = await history(phone);
    expect(firstPage.items).toMatchObject([switchedTo]);
    const verifyMessage = async (reader: Subscriber) => {
      const sub = readResult(await reader.call("session/subscribe", { session }), METHODS["session/subscribe"].result);
      if (sub.mode !== "snapshot") throw new Error("expected a snapshot");
      const messages = sub.snapshot.items.filter((item) => item.body.type === "user_message");
      expect(messages).toMatchObject([{ body: { input_id: receipt.input_id }, ext: { [COVE]: { service_switch: firstPage.items[0] } } }]);
    };
    await verifyMessage(phone);
    h.rejectKey = failingKey;
    readResult(await choose(broken), OPS["session/switch_service"].result);
    const replay = readResult(await prompt(receipt.input_id, "sent exactly once to the new run"), METHODS["session/prompt"].result);
    expect(replay).toMatchObject({ replayed: true, ext: receipt.ext });
    expect(await history(phone)).toEqual(firstPage);
    const recovered = waitForLaunch(node, session, true);
    const rejected = prompt("must-not-send", "this text must not reach any PTY");
    await waitForStop(Promise.race([active.pty.written("/exit"), active.pty.stopped.promise]), rejected);
    await h.exit(node, session, active.pty);
    expect(await recovered).toBe(true);
    await h.tick(node);
    expectError(await rejected, "service_switch_failed", { service: broken, reason: "launch_failed" });
    expect(h.launches.map((spawn) => spawn.env?.ANTHROPIC_AUTH_TOKEN)).toEqual([oldKey, newKey, failingKey, newKey]);
    expect(h.launches.map((spawn) => permissionMode(spawn.request.args))).toEqual(["bypassPermissions", "bypassPermissions", "plan", "plan"]);
    expect(active.request.args).toContain("--allow-dangerously-skip-permissions");
    expect(h.last().env?.ANTHROPIC_MODEL).toBe(model);
    expect(h.launches.every((spawn) => !spawn.pty.writes.join("").includes("this text must not reach"))).toBe(true);
    expect((await listed(client)).items.find((row) => row.summary.id === session)?.service).toBe(live);
    expect((await listed(client)).items.find((row) => row.summary.id === session)?.pending_switch).toBeUndefined();
    expect((await listed(client, true)).items.some((row) => row.summary.id === session)).toBe(false);
    expect(h.logs.join("\n")).not.toContain(failingKey);
    const failed = await history(phone);
    expect(failed.items).toMatchObject([{ input_id: "must-not-send", outcome: "failed", target: { service: broken }, reason: "launch_failed", restored: switchedTo.target }, switchedTo]);
    expect(JSON.stringify(failed)).not.toContain(failingKey);
    expect(JSON.stringify(failed)).not.toContain("this text must not reach");
    await phone.peer.close();

    const removed = await addService(client, "Removed between pick and send", "fixture-removed-between-4444");
    readResult(await choose(removed), OPS["session/switch_service"].result);
    expect((await client.call(opMethod("provider/remove"), { provider: removed })).error).toBeUndefined();
    expectError(await prompt("removed-target", "do not send either"), "service_switch_failed", { service: removed, reason: "service_removed" });
    expect(h.launches).toHaveLength(4);
    expect(h.last().pty.writes.join("")).not.toContain("do not send either");

    await node.stop({ detachTerminals: true });
    await h.f.stopHub();
    const restarted = await h.start();
    await h.tick(restarted);
    const other = await h.f.openClient("phone");
    try {
      const recent = await history(other);
      expect(recent.items).toMatchObject([{ input_id: "removed-target", outcome: "failed", reason: "service_removed" }, failed.items[0]]);
      expect(recent.next).toBeDefined();
      expect(await history(other, recent.next)).toEqual(firstPage);
      expectError(await other.call(opMethod("session/switch_history"), { session, after: "bad-page" }), "invalid_params");
      await verifyMessage(other);
      // A lost refusal must not send the original draft to the old model or consume the next selection.
      readResult(await other.call(opMethod("session/switch_service"), { session, service, model }), OPS["session/switch_service"].result);
      const retry = await other.call("session/prompt", { session, input_id: "must-not-send", parts: [{ type: "text", text: "this text must not reach any PTY" }] });
      expectError(retry, "service_switch_failed", { service: broken, reason: "launch_failed" });
      expect((await listed(other)).items.find((row) => row.summary.id === session)?.pending_switch).toMatchObject({ service, model });
      expect(await history(other)).toEqual(recent);
      expect(h.launches).toHaveLength(4);
    } finally {
      await other.peer.close();
    }
  });
});

test.each([
  { label: "explicit effort", efforts: ["low", "high"], defaultEffort: "high", selected: "low", expected: "low" },
  { label: "model default", efforts: ["low", "max"], defaultEffort: "max", selected: undefined, expected: "max" },
  { label: "no effort levels", efforts: [], defaultEffort: null, selected: undefined, expected: undefined },
])("B6 real node and hub: switching models within a provider uses $label", async ({ efforts, defaultEffort, selected, expected }) => {
  await runB6(async (h, node, client) => {
    const provider = await addService(client, "Gateway", oldKey);
    const models = readResult(await client.call(opMethod("model/list"), { provider }), OPS["model/list"].result);
    const target = models.items.find((m) => m.name === model);
    if (!target) throw new Error("missing target model");
    readResult(await client.call(opMethod("model/update"), { model: target.id, version: target.version, efforts: [...efforts], default_effort: defaultEffort }), OPS["model/update"].result);
    const { session } = readResult(await createWith(client, "start", provider, "deepseek-flash"), OPS["session/create"].result);
    const initial = h.last();
    expect(initial.env).toMatchObject({ ANTHROPIC_MODEL: "deepseek-flash", CLAUDE_CODE_EFFORT_LEVEL: "high" });
    await h.hook(node, session.id, "SessionStart", { model: "deepseek-flash" });
    initial.pty.ready();
    await h.tick(node);

    const choice = { service: provider, model, ...(selected ? { effort: selected } : {}) };
    readResult(await client.call(opMethod("session/switch_service"), { session: session.id, ...choice }), OPS["session/switch_service"].result);
    expect(h.launches).toHaveLength(1);
    const switched = waitForLaunch(node, session.id);
    const prompt = client.call("session/prompt", { session: session.id, input_id: "switch", parts: [{ type: "text", text: "use the selected model" }] });
    await waitForStop(Promise.race([initial.pty.written("/exit"), initial.pty.stopped.promise]), prompt);
    await h.exit(node, session.id, initial.pty);
    expect(await switched).toBe(true);
    const active = h.last();
    expect(active.request.session).toBe(session.id);
    expect(active.env).toMatchObject({ ANTHROPIC_MODEL: model, ANTHROPIC_AUTH_TOKEN: oldKey });
    expect(active.env?.CLAUDE_CODE_EFFORT_LEVEL).toBe(expected);
    expect(permissionMode(active.request.args)).toBe("bypassPermissions");
    active.pty.ready();
    await h.tick(node);
    const receipt = readResult(await prompt, METHODS["session/prompt"].result);
    expect(receipt.input_id).toBe("switch");
    expect(receipt.ext).toMatchObject({ [COVE]: { service_switch: { input_id: "switch", target: { service: provider, model, ...(expected && { effort: expected }) } } } });
    await active.pty.written("use the selected model");
    expect(h.launches).toHaveLength(2);
  });
});

function waitForLaunch(node: NodeRuntime, session: string, onlySuccess = false): Promise<boolean> {
  const result = Promise.withResolvers<boolean>();
  const off = node.bridge.onInput((input) => {
    if (input.type !== "launch_result" || input.session !== session || (onlySuccess && !input.ok)) return;
    off();
    result.resolve(input.ok);
  });
  return result.promise;
}

async function waitForStop(stopped: Promise<void>, reply: ReturnType<Subscriber["call"]>): Promise<void> {
  await Promise.race([
    stopped,
    reply.then((early) => {
      throw new Error("prompt replied before terminating the old run: " + (early.error?.data.name ?? "unexpected success"));
    }),
  ]);
}

test("B6 close acknowledges before exit: resume can change providers once the session is archived", async () => {
  await runB6(async (h, node, client) => {
    const cli = peerCli(h.f, h.subdir);
    const original = await addService(client, "Original", oldKey);
    const replacement = await addService(client, "Replacement", newKey);
    const { session } = OPS["session/create"].result.parse(await cli(["create", "--agent", "claude", "--service", "Original", "--model", "deepseek-flash"]));
    expect(session.ext?._cove).toMatchObject({ service: original, model: "deepseek-flash" });
    const initial = h.last();
    await h.hook(node, session.id);
    initial.pty.ready();
    await h.tick(node);
    expect(await cli(["close", session.id])).toEqual({ items: [{ session: session.id, ok: true }] });

    // Hold the process open after the close acknowledgement, with and without a change of service.
    const change = { session: session.id, service: replacement, config: { model }, request_id: "early-switch" };
    expectError(await client.call(opMethod("session/resume"), change), "already_live");
    expectError(await client.call(opMethod("session/resume"), { session: session.id, request_id: "early-keep" }), "already_live");
    expect(h.launches).toHaveLength(1);

    await h.exit(node, session.id, initial.pty);
    const { items } = OPS["session/list"].result.parse(await cli(["ls", "--all"]));
    expect(items.find((row) => row.summary.id === session.id)?.archived_at).toBeDefined();
    // Reusing the request ID replays the original refusal. A fresh CLI request can now resume.
    expectError(await client.call(opMethod("session/resume"), change), "already_live");
    const resumed = OPS["session/resume"].result.parse(await cli(["resume", session.id, "--service", "Replacement", "--model", model]));
    expect(resumed.session.id).toBe(session.id);
    expect(resumed.session.ext?._cove).toMatchObject({ service: replacement, model });
    expect(h.launches).toHaveLength(2);
    expect(h.last().env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: newKey, ANTHROPIC_MODEL: model });
  });
});

test("B6 real node and hub: a removed service keeps its archive reference and either explicit replacement preserves subdir", async () => {
  await runB6(async (h, node, client) => {
    const service = await addService(client, "Service to remove", oldKey);
    const replacement = await addService(client, "Replacement", newKey);
    const { session } = readResult(await createWith(client, "archive-first", service), OPS["session/create"].result);
    await h.hook(node, session.id);
    const initial = h.last();
    await h.exit(node, session.id, initial.pty);
    if (initial.settingsPath === undefined) throw new Error("no temporary settings file");
    await expect(access(initial.settingsPath)).rejects.toMatchObject({ code: "ENOENT" });
    const rowModel = readResult(await client.call(opMethod("model/list"), { provider: service }), OPS["model/list"].result).items[0]!;
    readResult(await client.call(opMethod("model/remove"), { model: rowModel.id }), OPS["model/remove"].result);
    expect(readResult(await client.call(opMethod("session/resume_preview"), { session: session.id }), OPS["session/resume_preview"].result).service_removed).toBe(true);
    expectError(await client.call(opMethod("session/resume"), { session: session.id, request_id: "deleted-model" }), "service_removed");
    await removeAndRefuse(service, "first");

    const resumed = readResult(await client.call(opMethod("session/resume"), { session: session.id, request_id: "resume-replacement", service: replacement }), OPS["session/resume"].result);
    expect(resumed.session.ext?._cove).toMatchObject({ service: replacement });
    expect(permissionMode(h.last().request.args)).toBe("bypassPermissions");
    expect(h.last().request.cwd).toBe(h.subdir);
    expect(h.last().env?.ANTHROPIC_AUTH_TOKEN).toBe(newKey);
    await h.exit(node, session.id, h.last().pty);
    await removeAndRefuse(replacement, "second");

    expectError(await client.call(opMethod("session/resume"), { session: session.id, request_id: "signed-out", service: null }), "agent_unavailable", {
      agent: claudeId,
      device: ids.personalDevice,
      reasons: ["auth_required"],
    });
    h.signedIn = true;
    await node.agents.probeNow();
    await h.f.wire.settled();
    const subscription = readResult(
      await client.call(opMethod("session/resume"), { session: session.id, request_id: "resume-subscription", service: null, config: { mode: "default" } }),
      OPS["session/resume"].result,
    );
    expect(subscription.session.id).toBe(session.id);
    expect(permissionMode(h.last().request.args)).toBe("default");
    expect(subscription.session.config?.find((c) => c.id === "mode")?.value).toBe("default");
    expect(subscription.session.ext?._cove).not.toHaveProperty("service");
    expect(h.last().request.cwd).toBe(h.subdir);
    expect(h.last().env?.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    const row = await h.f.db.query("select service_id, subdir, archived_at from sessions where id = $1", [session.id]);
    expect(row.rows).toEqual([{ service_id: null, subdir: "docs", archived_at: null }]);

    async function removeAndRefuse(id: string, requestId: string) {
      expect((await client.call(opMethod("provider/remove"), { provider: id })).error).toBeUndefined();
      const row = await h.f.db.query("select s.service_id, v.secrets_ciphertext, v.secrets_nonce, v.key_last4 from sessions s join providers v on s.service_id = v.id where s.id = $1", [session.id]);
      expect(row.rows).toEqual([{ service_id: id, secrets_ciphertext: null, secrets_nonce: null, key_last4: null }]);
      const preview = await client.call(opMethod("session/resume_preview"), { session: session.id });
      expect(readResult(preview, OPS["session/resume_preview"].result)).toMatchObject({ service_removed: true, needs: "ready" });
      expectError(await client.call(opMethod("session/resume"), { session: session.id, request_id: requestId }), "service_removed");
    }
  });
});

test("B6 real node and hub: install and login are attachable and hidden, and early login hints only reach the initiating connection", async () => {
  await runB6(async (h, node, client) => {
    const otherConnection = await h.f.openOwner();
    try {
      for (const c of [client, otherConnection]) await watch(c, "sessions", (await listed(c)).cursor);
      const args = { device: ids.personalDevice, agent: claudeId };
      expectError(await client.call(opMethod("agent/install"), { ...args, agent: "shell", request_id: "manual-install" }), "not_installable");
      const install = readResult(await client.call(opMethod("agent/install"), { ...args, request_id: "install" }), OPS["agent/install"].result).session;
      expect(h.last().request.program).toBe("fixture-install");
      expect(readResult(await client.call("terminal/attach", { session: install }), METHODS["terminal/attach"].result).writable).toBe(true);
      await h.exit(node, install, h.last().pty);
      const login = readResult(await client.call(opMethod("agent/login"), { ...args, request_id: "login" }), OPS["agent/login"].result).session;
      expect(h.last().request.program).toBe("fixture-login");
      expect(readResult(await client.call("terminal/attach", { session: login }), METHODS["terminal/attach"].result).writable).toBe(true);
      await h.f.wire.settled();
      const hints = client.peer.drain().filter((frame) => isJsonObject(frame) && frame.method === opMethod("agent/login_hinted"));
      expect(hints).toContainEqual({ jsonrpc: "2.0", method: opMethod("agent/login_hinted"), params: { session: login, kind: "device_code", url: loginUrl, code: deviceCode } });
      expect(JSON.stringify(hints)).toContain(loginUrl);
      expect(otherConnection.peer.drain().filter((frame) => isJsonObject(frame) && frame.method === opMethod("agent/login_hinted"))).toEqual([]);
      const reported = h.f.wire.up.findIndex((frame) => frame.type === "login_hint" && frame.session === login);
      const returned = h.f.wire.up.findIndex((frame) => frame.type === "op_call_result" && frame.ok && isJsonObject(frame.result) && frame.result.session === login);
      expect(reported).toBeGreaterThanOrEqual(0);
      expect(returned).toBeGreaterThan(reported);
      await h.exit(node, login, h.last().pty);
      const setups = await h.f.db.query("select purpose, archived_at from sessions where id in ($1,$2)", [install, login]);
      expect(setups.rows).toEqual([
        { purpose: "agent_setup", archived_at: null },
        { purpose: "agent_setup", archived_at: null },
      ]);
      const lists = await Promise.all([listed(client), listed(client, true)]);
      expect(lists.every((page) => page.items.every((row) => row.summary.id !== login && row.summary.id !== install))).toBe(true);
      // A setup terminal is never listed: no session upsert may carry it to any connection.
      const upserts = otherConnection.peer.drain().flatMap((frame) => {
        if (!isJsonObject(frame) || frame.method !== opMethod("changed") || !isJsonObject(frame.params)) return [];
        if (frame.params.topic !== "sessions" || !Array.isArray(frame.params.upserts)) return [];
        return frame.params.upserts;
      });
      expect(JSON.stringify(upserts)).not.toContain(login);
    } finally {
      await otherConnection.peer.close();
    }
  });
});
