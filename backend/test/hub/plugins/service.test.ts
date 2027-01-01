import { bindLegacy, identify, readRoute, storeRoute } from "../../../src/hub/db/repos/plugin-accounts.js";
import { deliveryEvents } from "../../../src/hub/db/repos/plugin-deliveries.js";
import { eventPage } from "../../../src/hub/db/repos/plugin-events.js";
import { inboxRules } from "../../../src/hub/db/repos/plugin-inbox.js";
import { accountRows } from "../../../src/hub/db/repos/plugins.js";
import { pluginCallTool, pluginSendTest } from "../../../src/hub/modules/plugins/ops.js";
import { ToolUploads } from "../../../src/hub/modules/plugins/uploads.js";
// Plugins against a real database, with their processes in memory: what is stored, what survives a failure.

import { afterEach, expect, test } from "bun:test";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { forgetInbox, listEntries } from "../../../src/hub/db/repos/inbox.js";
import { desktopSnapshot } from "../../../src/hub/db/repos/notifications.js";
import { pendingApproval } from "../../../src/hub/db/repos/plugin-approvals.js";
import { listPluginEvents } from "../../../src/hub/db/repos/plugin-events.js";
import { findPlugin } from "../../../src/hub/db/repos/plugins.js";
import { decideOp } from "../../../src/hub/gateway/policy/index.js";
import { Approvals } from "../../../src/hub/modules/plugins/approvals.js";
import { Libraries } from "../../../src/hub/modules/plugins/libraries.js";
import { toolEntries } from "../../../src/hub/modules/plugins/tools.js";
import { PushCoordinator } from "../../../src/hub/modules/push/coordinator.js";
import { Presence } from "../../../src/hub/presence.js";
import { OPS } from "../../../src/ops/index.js";
import { PLUGIN_APPROVAL_TTL_MS, PLUGIN_APPROVAL_WAIT_MS, PLUGIN_PREVIEW_TIMEOUT_MS, PLUGIN_TOOL_TIMEOUT_MS } from "../../../src/shared/constants.js";
import { noopLogger } from "../../../src/shared/log.js";
import { packed } from "../../contract/hub-plugins.js";
import { png } from "../../png.js";
import { testSecretBox } from "../support/fakes.js";
import { answered, obliging, settled } from "./fake.js";
import { ada, closeFixture, event, fixture, manifest, unpacked } from "./service-fixture.js";

afterEach(closeFixture);

test("a plugin gets its credentials in the greeting, never in its environment, and receives only once signed in", async () => {
  const { service, fake, db, installed, signIn, view } = await fixture();
  const id = await installed();
  expect((await view(id)).state).toBe("needs_login");
  expect(fake.last.methods()).toEqual(["initialize"]);
  expect(fake.last.spec.env).toEqual({ PATH: "/bin", BUN_BE_BUN: "1" });
  await signIn(id);
  expect(await view(id)).toMatchObject({ state: "running", account: ada, version: 2 });
  expect(fake.last.paramsOf("initialize")).toMatchObject({ account: ada, secrets: { token: "s3cret-token" } });
  expect(fake.last.paramsOf("events/start")).toEqual({ cursor: null });
  const stored = JSON.stringify((await db.query("select * from plugins")).rows, (_, value: unknown) => (value instanceof Uint8Array ? Buffer.from(value).toString("latin1") : value));
  expect(stored).not.toContain("s3cret-token");
  fake.last.events.error("using s3cret-token");
  expect(service.logs(id).at(-1)?.text).toBe("using •••");
});

test("an event is answered once it is stored, kept once, and moves the cursor", async () => {
  const { fake, db, installed, signIn, row, received, service, restarted } = await fixture();
  const id = await installed();
  await signIn(id);
  expect(await fake.last.request("event", event)).toMatchObject({ result: {} });
  expect(await fake.last.request("event", event)).toMatchObject({ result: {} });
  expect(await fake.last.request("event", { ...event, id: "m2", cursor: "2", title: "x".repeat(300), link: { label: "Open", url: "file:///etc/passwd" } })).toMatchObject({ result: {} });
  const kept = await listPluginEvents(db, id, { limit: 10 });
  expect(kept.map((one) => one.title.length)).toEqual([200, 2]);
  expect(kept[0]?.link).toBeUndefined();
  expect(received).toHaveLength(2);
  expect((await row()).cursor).toBe("2");
  // Where it goes on after a restart, whatever the reason.
  await restarted(id, () => service.restart(id));
  expect(fake.last.paramsOf("events/start")).toEqual({ cursor: "2" });
});

test("an event the manifest does not have, or that is malformed, is refused with the reason", async () => {
  const { fake, installed, signIn, row } = await fixture();
  await signIn(await installed());
  expect(await fake.last.request("event", { ...event, type: "other" })).toMatchObject({ error: { code: -32602, message: "type: the manifest has no event other" } });
  expect(await fake.last.request("event", { ...event, at: "yesterday" })).toMatchObject({ error: { code: -32602 } });
  expect(await fake.last.request("session/create", {})).toMatchObject({ error: { code: -32601 } });
  expect((await row()).cursor).toBeNull();
});

test("a plugin that does not start is not installed, and leaves nothing behind", async () => {
  const { service, fake, db, folders } = await fixture();
  fake.behaviour = () => ({ error: "needs a config file" });
  expect(await service.install(await unpacked(), "chat", null)).toEqual({ ok: false, error: "plugin_failed", data: { reason: "needs a config file" } });
  expect(await findPlugin(db, "chat")).toBeUndefined();
  expect(await folders()).toEqual([]);
});

test("an upgrade keeps account, settings and cursor; one that does not start puts the old version back", async () => {
  const { service, fake, installed, signIn, row, folders, view } = await fixture();
  const id = await installed();
  await signIn(id);
  await fake.last.request("event", event);
  expect((await service.upgrade(await row(), await unpacked({ version: "1.1.0" }), null)).ok).toBe(true);
  expect(await view(id)).toMatchObject({ installed_version: "1.1.0", account: ada, state: "running" });
  expect(fake.last.paramsOf("events/start")).toEqual({ cursor: "1" });

  const good = fake.behaviour;
  const before = await row();
  const broken = fake.children.length + 1;
  fake.behaviour = (method, params) => (fake.children.length === broken && method === "initialize" ? { error: "broken build" } : good(method, params));
  expect(await service.upgrade(before, await unpacked({ version: "1.2.0" }), null)).toMatchObject({ ok: false, error: "plugin_failed", data: { reason: "broken build" } });
  expect(await view(id)).toMatchObject({ installed_version: "1.1.0", state: "running" });
  expect(await folders()).toEqual([before.folder]);
  expect(await service.upgrade(await row(), await unpacked({ id: "other" }), null)).toMatchObject({ ok: false, error: "plugin_invalid", data: { field: "id" } });
});

test("signing in again must be the same account; signing out first allows another", async () => {
  const { service, fake, installed, signIn, view, restarted } = await fixture();
  const id = await installed();
  await signIn(id);
  fake.last.notify("login/expired", {});
  while ((await view(id)).state !== "login_expired") await new Promise((resolve) => setImmediate(resolve));
  expect((await service.tools()).tools).toEqual([]);
  const other = { id: "u2", name: "Bob" };
  await signIn(id, other, true);
  expect(await view(id)).toMatchObject({ state: "login_expired", account: ada, login: { failure: "other_account" } });
  await signIn(id);
  expect(await view(id)).toMatchObject({ state: "running", account: ada });
  await restarted(id, () => service.apply(id, { account: null, sealed: null, login_expired: false, cursor: null }));
  await signIn(id, other);
  expect(await view(id)).toMatchObject({ state: "running", account: other });
});

test("what was asked last is what runs: nothing outlives a removal, and the newest settings win", async () => {
  const { service, fake, installed, row, folders } = await fixture();
  const id = await installed();
  const rest = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  await Promise.all([service.apply(id, { settings: { room: "old" } }), service.restart(id), service.apply(id, { settings: { room: "new" } })]);
  await rest();
  expect(service.live(id)?.phase).toBe("ready");
  expect(fake.last.paramsOf("initialize")).toMatchObject({ settings: { room: "new" } });
  expect(fake.children.filter((child) => child.signals.length === 0)).toEqual([fake.last]);
  await Promise.all([service.apply(id, { settings: {} }), service.restart(id), service.remove(await row(), false)]);
  await rest();
  expect(fake.children.filter((child) => child.signals.length === 0)).toEqual([]);
  expect(await folders()).toEqual([]);
});

test("what a plugin keeps stays through upgrades and a removal, until it is removed with it", async () => {
  const { service, fake, root, installed, row } = await fixture();
  const data = join(root, "data", "chat");
  const id = await installed();
  expect(fake.last.paramsOf("initialize")).toMatchObject({ data_dir: data });
  await writeFile(join(data, "kept.md"), "kept");
  expect(await service.upgrade(await row(), await unpacked({ version: "1.1.0" }), null)).toEqual({ ok: true, value: id });
  expect(fake.last.paramsOf("initialize")).toMatchObject({ data_dir: data });
  await service.remove(await row(), false);
  expect(await readFile(join(data, "kept.md"), "utf8")).toBe("kept");
  await installed();
  expect(await readFile(join(data, "kept.md"), "utf8")).toBe("kept");
  await service.remove(await row(), true);
  expect(await readdir(join(root, "data"))).toEqual([]);
});

test("a plugin that kept nothing leaves no folder", async () => {
  const { service, root, installed, row } = await fixture();
  await installed();
  await service.remove(await row(), false);
  expect(await readdir(join(root, "data"))).toEqual([]);
});

test("sessions get the skill of a plugin that can work, as its installed version has it", async () => {
  const { service, installed, signIn, row } = await fixture();
  const skill = (text: string) => ({ "skill/SKILL.md": new TextEncoder().encode(`---\ndescription: Chat\n---\n${text}\n`) });
  const id = await installed();
  await service.upgrade(await row(), await unpacked({ skill: "./skill/SKILL.md" }, skill("One")), null);
  expect(await service.launchParams()).toEqual({ tools: true, skills: [] });
  await signIn(id);
  expect((await service.launchParams()).skills).toEqual([{ plugin: "chat", text: "---\ndescription: Chat\n---\nOne\n" }]);
  await service.upgrade(await row(), await unpacked({ skill: "skill/SKILL.md" }, skill("Two")), null);
  expect((await service.launchParams()).skills).toEqual([{ plugin: "chat", text: "---\ndescription: Chat\n---\nTwo\n" }]);
  await service.apply(id, { enabled: false });
  expect(await service.launchParams()).toEqual({ skills: [] });
});

test("a start throws away the pictures that no plugin and no library shows", async () => {
  const { service, db, root, installed } = await fixture();
  await installed();
  await db.query("update plugins set icon = 'shown'");
  await mkdir(join(root, "icons"));
  for (const name of ["shown.png", "old.png"]) await writeFile(join(root, "icons", name), "");
  await service.start();
  expect(await readdir(join(root, "icons"))).toEqual(["shown.png"]);
});

test("tools are there while a plugin is set up, through its restarts too, and their revision follows", async () => {
  const { service, fake, installed, signIn, view } = await fixture();
  expect(await service.launchParams()).toEqual({ skills: [] });
  const id = await installed();
  const before = await service.tools();
  expect(before.tools).toEqual([]);
  await signIn(id);
  const after = await service.tools();
  expect(after.tools).toMatchObject([{ plugin: id, plugin_key: "chat", plugin_name: "Chat", name: "send", account: "Ada" }]);
  expect(after.revision).not.toBe(before.revision);
  expect(await service.launchParams()).toEqual({ tools: true, skills: [] });
  fake.last.exit(1);
  expect((await view(id)).state).toBe("starting");
  expect(await service.tools()).toEqual(after);
  await service.apply(id, { enabled: false });
  await settled();
  expect((await view(id)).state).toBe("disabled");
  expect(await service.launchParams()).toEqual({ skills: [] });
  expect(await service.call(id, "tools/call", {})).toMatchObject({ ok: false, reason: "closed" });
});

async function gateFixture() {
  const f = await fixture();
  const tool = { ...manifest.tools[0]!, confirm: true };
  const installed = await f.service.install(await unpacked({ tools: [tool] }), "chat", null);
  if (!installed.ok) throw Error(installed.error);
  await f.signIn(installed.value);
  f.fake.behaviour = obliging((method) => (method === "tools/preview" ? { error: "unsupported", code: -32601 } : answered({ content: [{ type: "text", text: "ok" }] })));
  const announced = Promise.withResolvers<string>();
  const told: string[] = [];
  const errors: unknown[] = [];
  const gate = new Approvals(
    {
      ...f,
      log: { ...noopLogger, error: (event, fields) => errors.push({ event, fields }) },
      inboxChanged: async () => undefined,
      announce: async (id) => announced.resolve(id),
      tell: async (_id, _session, text) => {
        told.push(text);
        return true;
      },
    },
    f.service,
  );
  return { ...f, gate, tool, announced, told, errors };
}

async function confirmation(session?: string) {
  const f = await gateFixture();
  const { gate, tool, announced, told } = f;
  const args = { text: "original" };
  const row = await f.row();
  if (session) {
    const at = f.clock.now().toISOString();
    await f.db.query("insert into devices (id,name,platform,version,created_at,updated_at) values ('mac','Mac','macos',1,$1,$1)", [at]);
    await f.db.query("insert into nodes (device_id,host_id,version,protocol,install,joined_at,created_at,updated_at) values ('mac','host','1.0.0',1,'direct',$1,$1,$1)", [at]);
    await f.db.query(`insert into sessions (id,node_device_id,created_by,opened_at,created_at,updated_at) values ($1,'mac','{"kind":"device","device":"mac"}',$2,$2,$2)`, [session, at]);
  }
  const result = gate.ask(row, tool, args, session ? { session } : {});
  const id = await announced.promise;
  const calls = () => f.fake.children.flatMap((child) => child.received.filter((r) => r.method === "tools/call"));
  expect(calls()).toHaveLength(0);
  const entries = await listEntries(f.db, undefined, 10);
  expect(entries[0]).toMatchObject({ kind: "pending", interaction_kind: "plugin", waits: true, request: id });
  expect(entries[0]).toMatchObject({ plugin: row.id, plugin_name: "Chat" });
  if (!session) expect(entries[0]?.title).toBe("Chat · Send");
  return { ...f, gate, result, id, args, calls, told };
}

test("two apps decide on one immutable snapshot, without a session", async () => {
  const { gate, args, id, calls, result } = await confirmation();
  args.text = "changed";
  const snapshot = await gate.get(id);
  expect(snapshot).not.toHaveProperty("value.result.verb");
  expect(snapshot).toMatchObject({ ok: true, value: { result: { plugin: "Chat", blocks: [{ kind: "fields", items: [{ label: "text", value: "original" }] }] } } });
  const answer = { approval: id, allow: true };
  expect(OPS["plugin/answer"].params.safeParse({ ...answer, arguments: {} }).success).toBe(false);
  const decisions = await Promise.all([gate.answer(answer), gate.answer(answer)]);
  expect(decisions.filter((d) => d.ok)).toHaveLength(1);
  expect((await gate.answer(answer)).ok).toBe(false);
  expect(calls()).toHaveLength(1);
  expect(calls()[0]?.params).toMatchObject({ arguments: { text: "original" }, caller: { approved: true } });
  expect((await result).content[0]).toEqual({ type: "text", text: "ok" });
});

test("decline passes the exact note, and CLI and agent principals cannot answer", async () => {
  const { gate, result, id, calls } = await confirmation();
  await gate.answer({ approval: id, allow: false, reason: "  try at 2pm  " });
  expect((await result).content[0]).toMatchObject({ text: "Revise and resubmit.\n  try at 2pm  " });
  expect(calls()).toHaveLength(0);
  for (const kind of ["agent", "person"] as const) {
    expect(decideOp({ principal: { kind, device: "dev", session: "session" }, op: "plugin/answer", stage: "ready" })).toMatchObject({ kind: "refuse", error: "forbidden" });
  }
});

test("a decision after the initial wait still runs once and leaves a receipt", async () => {
  const { gate, result, id, calls, advance, db } = await confirmation();
  advance(PLUGIN_APPROVAL_WAIT_MS);
  expect(JSON.stringify(await result)).toContain("Do not retry");
  await gate.answer({ approval: id, allow: true });
  expect(calls()).toHaveLength(1);
  expect((await listEntries(db, undefined, 10))[0]?.kind).toBe("done");
});

test("a late decision returns to the originating session once", async () => {
  const { gate, result, id, calls, advance, db, told } = await confirmation("source");
  advance(PLUGIN_APPROVAL_WAIT_MS);
  await result;
  await gate.answer({ approval: id, allow: true });
  await gate.answer({ approval: id, allow: true });
  expect(calls()).toHaveLength(1);
  expect(told).toEqual(["Chat · Send · ok"]);
  expect(await listEntries(db, undefined, 10)).toHaveLength(0);
});

test("restart never retries a claimed action", async () => {
  const { gate, result, id, calls, db, clock } = await confirmation();
  expect(await pendingApproval(db, id, clock.now(), true)).toBeDefined();
  await gate.sweep(true);
  expect(JSON.stringify(await result)).toContain("uncertain");
  expect((await gate.answer({ approval: id, allow: true })).ok).toBe(false);
  expect(calls()).toHaveLength(0);
  expect((await listEntries(db, undefined, 10))[0]?.kind).toBe("error");
});

test("24 hour limit is enforced before the next sweep", async () => {
  const { gate, result, id, calls, advance } = await confirmation();
  advance(PLUGIN_APPROVAL_TTL_MS);
  await result;
  expect((await gate.answer({ approval: id, allow: true })).ok).toBe(false);
  await gate.sweep(false);
  expect(calls()).toHaveLength(0);
});

for (const change of [{ enabled: false }, { account: { id: "other", name: "Other" } }]) {
  test("rechecks " + Object.keys(change)[0] + " before executing", async () => {
    const { gate, result, id, calls, service, row } = await confirmation();
    const plugin = await row();
    await service.apply(plugin.id, change);
    await gate.answer({ approval: id, allow: true });
    expect((await result).isError).toBe(true);
    expect(calls()).toHaveLength(0);
  });
}

test("a sessionless request posts a generic pending notice and withdraws it", async () => {
  const f = await fixture();
  const at = f.clock.now().toISOString();
  await f.db.query("insert into devices (id,name,platform,version,created_at,updated_at) values ('mac','Mac','macos',1,$1,$1)", [at]);
  await f.db.query("insert into clients (id,device_id,kind,app_version,last_seen_at,created_at,updated_at) values ('app','mac','desktop','1.0.0',$1,$1,$1)", [at]);
  const push = new PushCoordinator({ ...f, domain: "hub", box: testSecretBox, wake: () => undefined, presence: new Presence() });
  await push.pluginApproval("decision", undefined, at, false);
  const alerts = await desktopSnapshot(f.db, "hub", "app");
  expect(alerts).toHaveLength(1);
  expect(alerts[0]).toMatchObject({ kind: "pending", interaction_kind: "plugin", request: "decision", title: "Cove" });
  expect(alerts[0]?.preview).toBeUndefined();
  await push.pluginApproval("decision", undefined, at, true);
  expect(await desktopSnapshot(f.db, "hub", "app")).toHaveLength(0);
});

test("a pending request survives a restart but removal prevents its execution", async () => {
  const { gate, result, id, calls, service, row, db } = await confirmation();
  gate.stop();
  await result;
  await forgetInbox(db);
  await gate.start();
  expect((await gate.get(id)).ok).toBe(true);
  expect((await listEntries(db, undefined, 10))[0]?.id).toBe(id);
  await service.remove(await row(), false);
  await gate.answer({ approval: id, allow: true });
  expect(calls()).toHaveLength(0);
  expect((await listEntries(db, undefined, 10))[0]).toMatchObject({ kind: "error", preview: "Chat · Send · The plugin was removed." });
  gate.stop();
});

test("a failed or blank asynchronous preview never offers a decision", async () => {
  const f = await gateFixture();
  const plugin = await f.row();
  for (const value of [{ error: "Original message missing" }, answered({ title: "Move", verb: "Move", blocks: [{ kind: "text", text: "  \n  " }] })]) {
    f.fake.behaviour = obliging(async () => value);
    const answer = await Promise.race([f.gate.ask(plugin, f.tool, { id: "1" }, {}), f.announced.promise]);
    expect(answer).toMatchObject({ isError: true });
    expect(await listEntries(f.db, undefined, 5)).toHaveLength(0);
  }
  expect(f.fake.last.methods()).not.toContain("tools/call");
});

test("a slow preview and the quick answer window together fit inside one tool timeout", async () => {
  expect(PLUGIN_PREVIEW_TIMEOUT_MS).toBe(15_000);
  expect(PLUGIN_APPROVAL_WAIT_MS).toBe(40_000);
  expect(PLUGIN_PREVIEW_TIMEOUT_MS + PLUGIN_APPROVAL_WAIT_MS).toBeLessThan(PLUGIN_TOOL_TIMEOUT_MS);
  const f = await gateFixture();
  const lookup = Promise.withResolvers<void>();
  const card = { title: "Move message", verb: "Move", blocks: [{ kind: "source", label: "Message", text: "Original subject and sender" }] };
  f.fake.behaviour = obliging(async () => {
    await lookup.promise;
    return answered(card);
  });
  const result = f.gate.ask(await f.row(), f.tool, {}, {});
  f.advance(14_999);
  expect(await listEntries(f.db, undefined, 10)).toHaveLength(0);
  lookup.resolve();
  const id = await f.announced.promise;
  expect(await f.gate.get(id)).toMatchObject({ ok: true, value: { result: card } });
  f.advance(39_999);
  await f.gate.answer({ approval: id, allow: false });
  expect(JSON.stringify(await result)).toContain("Declined");
});

test("execution keeps its full minute even after the caller stops waiting", async () => {
  const f = await confirmation();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  f.fake.behaviour = obliging(async () => {
    started.resolve();
    await finish.promise;
    return answered({ content: [{ type: "text", text: "finished" }] });
  });
  const answer = f.gate.answer({ approval: f.id, allow: true });
  await started.promise;
  f.advance(40_000);
  expect(JSON.stringify(await f.result)).toContain("Do not retry");
  f.advance(19_999);
  finish.resolve();
  await answer;
  expect((await listEntries(f.db, undefined, 10))[0]).toMatchObject({ kind: "done", preview: "Chat · Send · finished" });
  expect(f.calls()).toHaveLength(1);
});

test("one corrupt snapshot and one failed receipt do not stop startup recovery", async () => {
  const { gate, db, id, result, clock, errors, calls } = await confirmation();
  gate.stop();
  await result;
  await pendingApproval(db, id, clock.now(), true);
  await db.query(
    `insert into plugin_approvals (id,snapshot,state,expires_at,created_at,updated_at)
    select 'broken', '{"private":"private payload"}'::jsonb,state,expires_at,created_at,updated_at from plugin_approvals where id=$1
    union all select 'missing',snapshot || '{"caller":{"session":"missing-session"}}'::jsonb,state,expires_at,created_at,updated_at from plugin_approvals where id=$1`,
    [id],
  );
  await gate.start();
  gate.stop();
  expect((await listEntries(db, undefined, 10))[0]).toMatchObject({ id, kind: "error" });
  expect(errors).toHaveLength(2);
  expect(JSON.stringify(errors)).toContain("broken");
  expect(JSON.stringify(errors)).toContain("missing");
  expect(JSON.stringify(errors)).not.toContain("private payload");
  expect(calls()).toHaveLength(0);
});

test("an expiry scan failure is logged without rejecting hub startup", async () => {
  const f = await gateFixture();
  await f.db.query("alter table plugin_approvals rename to unavailable_approvals");
  await f.gate.start();
  f.gate.stop();
  expect(f.errors).toHaveLength(2);
});

test("card choices are validated before claim and applied exactly once", async () => {
  const f = await gateFixture();
  const tool = {
    ...f.tool,
    choices: ["slot", "tags"],
    input_schema: { type: "object", properties: { slot: { type: "string", enum: ["a", "b"] }, tags: { type: "array", minItems: 1, items: { type: "string" } }, fixed: { type: "string" } } },
  };
  const options = [
    { id: "a", label: "A", recommended: true },
    { id: "b", label: "B" },
    { id: "c", label: "C" },
  ];
  const blocks = [
    { kind: "choice", id: "slot", label: "Time", options },
    { kind: "choice", id: "tags", multi: true, label: "Tags", options },
  ];
  f.fake.behaviour = obliging((method) => answered(method === "tools/preview" ? { title: "Review", verb: "Book", blocks } : { content: [{ type: "text", text: "Booked" }] }));
  const result = f.gate.ask(await f.row(), tool, { slot: "b", fixed: "keep" }, {});
  const approval = await f.announced.promise;
  expect(await f.gate.get(approval)).toMatchObject({ ok: true, value: { result: { blocks: [{ selected: ["b"] }, { selected: ["a"] }] } } });
  const answer = { approval, allow: true };
  for (const choices of [{ slot: "a", fixed: "replace" }, { slot: "other" }, { slot: ["a"] }, { slot: "c" }, { tags: "b" }, { tags: [] }, { tags: ["b", "b"] }]) {
    expect(await f.gate.answer({ ...answer, choices })).toMatchObject({ ok: false, error: "invalid_arguments" });
    expect((await f.gate.get(approval)).ok).toBe(true);
  }
  const done = await Promise.all([1, 2].map(() => f.gate.answer({ ...answer, choices: { slot: "a", tags: ["b"] } })));
  expect(done.filter((r) => r.ok)).toHaveLength(1);
  expect(f.fake.last.paramsOf("tools/call")).toMatchObject({ arguments: { slot: "a", tags: ["b"], fixed: "keep" } });
  expect(JSON.stringify(await result)).toContain("Selected");
});

test("startup rebuilds icons from installed originals and tolerates damaged files", async () => {
  const { service, root, db, row } = await fixture();
  expect((await service.install(await unpacked({ icon: "icon.png" }, { "icon.png": png() }), "chat", null)).ok).toBe(true);
  const saved = await row();
  await db.query("update plugins set icon=null,enabled=false");
  await service.start();
  expect((await row()).icon).toBe(saved.icon);
  expect((await readFile(join(root, "icons", saved.icon + ".png"))).readUInt32BE(16)).toBe(100);
  await writeFile(join(root, "installed", saved.folder, "icon.png"), "bad");
  await service.start();
  expect((await row()).icon).toBeNull();
});

test("a library refresh rebuilds artwork from its cached commit and installs can restore it independently", async () => {
  const { db, root, files, clock, newId } = await fixture();
  let downloads = 0;
  const libraries = new Libraries({
    db,
    files,
    clock,
    newId,
    hubVersion: "0.2.0",
    http: async (url) => {
      if (url.includes("/info/refs")) return new Response("0032" + "a".repeat(40) + " HEAD");
      downloads++;
      return new Response(packed({ "cove-plugin.json": { ...manifest, icon: "icon.png" }, "icon.png": png() }));
    },
  });
  const first = await libraries.add("https://example.org/our/plugins");
  if (!first.ok) throw new Error(first.error);
  const { id, offers } = first.value;
  const icon = offers[0]?.icon;
  if (!icon) throw new Error("missing icon");
  const path = join(root, "icons", icon + ".png");
  await rm(path);
  await db.query("update plugin_libraries set offers='[]'");
  expect(await libraries.refresh(id)).toMatchObject({ ok: true, value: { offers: [{ icon }] } });
  expect((await readFile(path)).readUInt32BE(16)).toBe(100);
  await rm(path);
  expect((await libraries.unpack(id, "")).ok).toBe(true);
  expect((await readFile(path)).readUInt32BE(16)).toBe(100);
  expect(downloads).toBe(1);
});

const bob = { id: "u2", name: "Bob" };
async function pair() {
  const f = await fixture();
  const id = await f.installed();
  await f.signIn(id);
  const root = await f.row();
  const first = f.fake.last;
  const slot = await f.service.begin(root);
  if (!slot) throw Error("no second slot");
  await f.signIn(slot, bob);
  return { ...f, id, rootRow: await f.row(), slot, first, second: f.fake.last };
}
test("account runtimes have independent data, cursors, state and one schema; stale calls never guess", async () => {
  const f = await pair();
  const { first, second, db, id, service, slot, view } = f;
  f.fake.behaviour = obliging(() => answered({ content: [] }));
  expect(first.paramsOf("initialize")?.data_dir).not.toBe(second.paramsOf("initialize")?.data_dir);
  expect((await view(id)).accounts?.map((a) => a.id)).toEqual(["u1", "u2"]);
  const tools = (await service.tools()).tools;
  expect(tools).toHaveLength(1);
  expect(tools[0]?.input_schema.required).toContain("account");
  expect(tools[0]?.description).toContain("Bob (u2)");
  const reserved = { type: "string" };
  const both = { account: reserved, ["_account"]: reserved };
  const tool = { ...f.rootRow.manifest.tools[0]!, input_schema: { type: "object", properties: both } };
  const colliding = { ...f.rootRow, manifest: { ...f.rootRow.manifest, tools: [tool] } };
  const entries = toolEntries(colliding, [colliding, ...(await accountRows(db, [id]))]);
  expect(entries[0]?.input_schema.properties).toMatchObject({ ...both, ["__account"]: { type: "string" } });
  expect(entries[0]?.input_schema.required).toContain("__account");
  const deps = { db, module: { plugins: service, inputs: new ToolUploads(f.root, { ...f, log: noopLogger }, false), approvals: undefined } };
  const call = (args: Record<string, string>) => pluginCallTool(deps, { plugin: id, request_id: "r", tool: "send", arguments: args }, { kind: "device", device: "dev" });
  for (const args of [{}, { account: "wrong" }]) {
    const result = await call(args);
    expect(result).toMatchObject({ ok: false, error: "invalid_arguments" });
    expect(JSON.stringify(result)).toContain("Ada (u1), Bob (u2)");
  }
  expect(first.methods()).not.toContain("tools/call");
  expect(second.methods()).not.toContain("tools/call");
  await call({ account: "Bob", message: "yes" });
  expect(first.methods()).not.toContain("tools/call");
  expect(second.paramsOf("tools/call")).toMatchObject({ arguments: { message: "yes" } });
  expect(JSON.stringify(second.paramsOf("tools/call"))).not.toContain("account");
  await second.request("event", { ...event, cursor: "bob" });
  expect((await accountRows(db, [id]))[0]?.cursor).toBe("bob");
  expect((await f.row()).cursor).toBeNull();
  second.notify("login/expired", {});
  await settled();
  expect((await view(id)).accounts?.map((a) => a.state)).toEqual(["running", "login_expired"]);
  expect(service.live(slot)).toBeDefined();
  await call({ account: "u1" });
  expect(first.methods()).toContain("tools/call");
});
test("a duplicate is refused both at sign-in and on restart after a rollback", async () => {
  const { service, signIn, id, rootRow, view, slot, db } = await pair();
  const pending = await service.begin(rootRow);
  if (!pending) throw Error();
  await signIn(pending, bob, true);
  expect((await view(id)).adding?.failure).toBe("other_account");
  expect((await view(id)).accounts).toHaveLength(2);
  await db.query("update plugins set account=$2::text::jsonb where id=$1", [id, JSON.stringify(bob)]);
  await service.restart(slot);
  expect((await view(id)).accounts?.[1]?.problem).toBe("duplicate_account");
  expect(service.live(slot)?.phase).not.toBe("ready");
});
test("identical ids, folders and threads never mix; account filtering precedes count and cursor", async () => {
  const { first, second, service, db, id, rootRow, signIn, fake, view } = await pair();
  const source = { id: "INBOX", name: "Inbox" };
  await service.events.configure(id, { type: "message", enabled: true }, rootRow.version);
  for (const child of [first, second]) {
    for (const n of [1, 2, 3]) await child.request("event", { ...event, id: "same-" + n, key: "thread", source });
  }
  const all = await eventPage(db, id, { limit: 10, with_sources: true });
  expect(all.total).toBe(6);
  expect(all.sources?.map((s) => s.account)).toEqual(["u1", "u2"]);
  expect(new Set(all.items.map((e) => e.entry)).size).toBe(2);
  const page = await eventPage(db, id, { limit: 1, account: "u2" });
  expect(page.total).toBe(3);
  expect(page.items[0]?.account).toEqual(bob);
  expect(page.items[0]?.event_id).toBe("same-3");
  expect((await eventPage(db, id, { account: "u2", limit: 10, after: page.items[0]?.id })).items).toHaveLength(2);
  expect((await deliveryEvents(db, [page.items[0]!.id]))[0]?.external).toBe("same-3");
  await service.events.configure(id, { type: "message", enabled: true, sources: [{ ...source, account: "u1" }] }, (await findPlugin(db, id))!.version);
  const current = await eventPage(db, id, { limit: 10 });
  expect(current.items.filter((e) => e.entry).map((e) => e.account?.id)).toEqual(["u1", "u1", "u1"]);
  await service.removeAccount(rootRow, rootRow, true);
  expect(await inboxRules(db, id)).toEqual([]);
  expect((await eventPage(db, id, { limit: 10 })).total).toBe(3);
  expect((await view(id)).accounts?.map((s) => s.id)).toEqual(["u2"]);
  expect((await listEntries(db, undefined, 100)).filter((e) => e.plugin === id)).toHaveLength(0);
  await signIn(id, { id: "u3", name: "Carla" });
  await fake.last.request("event", { ...event, id: "same-1", key: "thread", source });
  expect(await service.dispatch(rootRow, "tools/call", {}, 1000)).toMatchObject({ ok: false, reason: "refused" });
  expect(fake.last.methods()).not.toContain("tools/call");
  const fresh = await eventPage(db, id, { limit: 10, account: "u3" });
  expect(fresh.total).toBe(1);
  expect(fresh.items[0]?.entry).toBeUndefined();
});
test("a stored account-only route has a rollback-safe source restriction", async () => {
  const route = storeRoute<import("../../../src/hub/db/repos/plugin-accounts.js").Route>({ account: "u2" });
  expect(route.sources?.[0]?.id).not.toEqual("INBOX");
  expect(readRoute(route)).toEqual({ account: "u2" });
  const base = await pair();
  const rows = [base.rootRow, ...(await accountRows(base.db, [base.id]))];
  expect(identify(rows, "Bob")?.id).toBe(base.slot);
  expect(
    identify(
      rows.map((r) => ({ ...r, account: { id: r.id, name: "same" } })),
      "same",
    ),
  ).toBeUndefined();
});

test("account removal fails the waiting request without sending through its replacement", async () => {
  const f = await confirmation();
  const root = await f.row();
  await f.service.removeAccount(root, root, false);
  await f.gate.removed(root.id, ada.id);
  expect((await f.result).isError).toBeTrue();
  expect((await f.gate.answer({ approval: f.id, allow: true })).ok).toBeFalse();
  expect(f.calls()).toHaveLength(0);
});

test("legacy credentials, saved routes, inbox and a pending approval survive the first account binding", async () => {
  const f = await confirmation();
  const row = await f.row();
  const source = { id: "INBOX", name: "Inbox" };
  await f.service.events.configure(row.id, { type: "message", enabled: true }, row.version);
  await f.fake.last.request("event", { ...event, source });
  await f.db.query("update plugin_events set account_id=null,account_name=null");
  await f.db.query("update inbox_entries set plugin_account=null");
  await f.db.query("update plugin_inbox_types set sources=$1::text::jsonb", [JSON.stringify([source])]);
  for (let i = 0; i < 2; i++) await f.db.transaction((tx) => bindLegacy(tx, row));
  expect((await f.row()).account).toEqual(ada);
  expect((await f.row()).settings).toEqual(row.settings);
  expect((await eventPage(f.db, row.id, { account: ada.id, limit: 10 })).total).toBe(1);
  expect((await inboxRules(f.db, row.id))[0]?.sources).toEqual([{ ...source, account: ada.id }]);
  expect((await listEntries(f.db, undefined, 100)).filter((e) => e.plugin_account === ada.name)).toHaveLength(2);
  await f.gate.answer({ approval: f.id, allow: true });
  expect(f.calls()).toHaveLength(1);
});

test("legacy folders stay literal for the original account, even in a mixed rule and after another restart", async () => {
  const { db, id, service, rootRow } = await pair();
  const folder = { id: "INBOX", name: "Inbox" };
  const sources = ["u1", "u2"].map((account) => ({ ...folder, account }));
  await service.events.configure(id, { type: "message", enabled: true, sources }, rootRow.version);
  for (let iteration = 0; iteration < 2; iteration++) {
    const raw = await db.query("select sources from plugin_inbox_types where plugin_id=$1", [id]);
    expect(raw.rows[0]?.sources).toEqual([sources[0], { id: 'cove:account:[null,"u2","INBOX",false]', name: "Inbox" }]);
    expect(await inboxRules(db, id)).toEqual([{ type: "message", sources }]);
    await db.transaction((tx) => bindLegacy(tx, rootRow));
  }
  const current = (await findPlugin(db, id))!;
  await service.events.configure(id, { type: "message", enabled: true, account: "u1" }, current.version);
  expect((await db.query("select sources from plugin_inbox_types where plugin_id=$1", [id])).rows[0]?.sources).toBeNull();
  expect(await inboxRules(db, id)).toEqual([{ type: "message", account: "u1" }]);
  await db.query(`update plugin_inbox_types set sources='[{"id":"Work","name":"Invoices"}]'::jsonb where plugin_id=$1`, [id]);
  await db.transaction((tx) => bindLegacy(tx, current));
  expect((await inboxRules(db, id))[0]?.sources).toEqual([{ id: "Work", name: "Invoices", account: "u1" }]);
});

test("the first account and its selected folders both survive a restart", async () => {
  const { db, id, service, rootRow } = await pair();
  const rule = { type: "message", account: "u1", sources: [{ id: "INBOX", name: "Inbox", account: "u1" }] };
  expect(await service.events.configure(id, { ...rule, enabled: true }, rootRow.version)).toBe("ok");
  expect(await inboxRules(db, id)).toEqual([rule]);
  await db.transaction((tx) => bindLegacy(tx, rootRow));
  expect(await inboxRules(db, id)).toEqual([rule]);
});

test("a CLI test event never uses an empty slot and an older app keeps the original account", async () => {
  const f = await pair();
  const send = (client?: string) => pluginSendTest({ db: f.db, newId: f.newId, clock: f.clock, module: { plugins: f.service }, client }, { plugin: f.id, type: "message", request_id: f.newId() });
  expect(await send()).toMatchObject({ ok: false, error: "invalid_arguments" });
  expect(JSON.stringify(await send())).toContain("Bob (u2)");
  expect(await send("old")).toMatchObject({ ok: true, value: { result: { event: { account: ada } } } });
  await f.service.removeAccount(f.rootRow, f.rootRow, true);
  expect(await send()).toMatchObject({ ok: true, value: { result: { event: { account: bob } } } });
});
test("the installation state follows the remaining account after the first one is removed", async () => {
  const f = await pair();
  await f.service.removeAccount(f.rootRow, f.rootRow, true);
  expect((await f.view(f.id)).state).toBe("running");
  await f.service.apply(f.slot, { enabled: false });
  expect((await f.view(f.id)).state).toBe("disabled");
});
test("an upgrade that breaks only the second account restores both original runtimes", async () => {
  const f = await pair();
  const good = f.fake.behaviour;
  let broken = true;
  f.fake.behaviour = (method, params) => {
    if (broken && method === "initialize" && JSON.stringify(params.account).includes("u2")) {
      broken = false;
      return { error: "second failed" };
    }
    return good(method, params);
  };
  const before = await f.row();
  expect(await f.service.upgrade(before, await unpacked({ version: "1.2.0" }), null)).toMatchObject({ ok: false, error: "plugin_failed" });
  expect(await f.folders()).toEqual([before.folder]);
  expect((await f.view(f.id)).accounts?.map((a) => a.state)).toEqual(["running", "running"]);
});
