// Plugins against a real database, with their processes in memory: what is stored, what survives a failure.

import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FirstInputSchema } from "@agent-bridge/protocol";
import { insertDevice } from "../../../src/hub/db/repos/devices.js";
import { forgetInbox, listEntries } from "../../../src/hub/db/repos/inbox.js";
import { insertNode } from "../../../src/hub/db/repos/nodes.js";
import { desktopSnapshot } from "../../../src/hub/db/repos/notifications.js";
import { pendingApproval } from "../../../src/hub/db/repos/plugin-approvals.js";
import { listPluginEvents } from "../../../src/hub/db/repos/plugin-events.js";
import { findPlugin } from "../../../src/hub/db/repos/plugins.js";
import { decideOp } from "../../../src/hub/gateway/policy/index.js";
import { Approvals } from "../../../src/hub/modules/plugins/approvals.js";
import { Deliveries } from "../../../src/hub/modules/plugins/deliver.js";
import { PluginFiles } from "../../../src/hub/modules/plugins/files.js";
import { Libraries, openPackage, pick, type Unpacked } from "../../../src/hub/modules/plugins/libraries.js";
import { Plugins } from "../../../src/hub/modules/plugins/service.js";
import { PushCoordinator } from "../../../src/hub/modules/push/coordinator.js";
import { ok, refuse } from "../../../src/hub/outcome.js";
import { Presence } from "../../../src/hub/presence.js";
import { authoredInput } from "../../../src/hub/sessions/letter.js";
import type { PluginEvent } from "../../../src/ops/index.js";
import { OPS } from "../../../src/ops/index.js";
import { PLUGIN_APPROVAL_TTL_MS, PLUGIN_APPROVAL_WAIT_MS, PLUGIN_PREVIEW_TIMEOUT_MS, PLUGIN_TOOL_TIMEOUT_MS } from "../../../src/shared/constants.js";
import { noopLogger } from "../../../src/shared/log.js";
import { packed } from "../../contract/hub-plugins.js";
import { openSchemaDatabase } from "../../db/database.js";
import { png } from "../../png.js";
import { FakeScheduler, testSecretBox } from "../support/fakes.js";
import { answered, FakePlugins, obliging, settled } from "./fake.js";

const manifest = {
  schema: 1,
  id: "chat",
  name: "Chat",
  description: "Receives messages",
  version: "1.0.0",
  server: ["bun", "server.ts"],
  login: true,
  events: [{ type: "message", name: "Message" }],
  tools: [{ name: "send", title: "Send", description: "Sends.", input_schema: {} }],
};
const event = { id: "m1", cursor: "1", at: "2030-01-01T00:00:00Z", type: "message", title: "Hi" };
const ada = { id: "u1", name: "Ada" };

let open: AsyncDisposableStack | undefined;
afterEach(async () => {
  await open?.disposeAsync();
  open = undefined;
});

async function unpacked(change: object = {}, files: Record<string, Uint8Array> = {}): Promise<Unpacked> {
  const opened = await openPackage(packed({ "cove-plugin.json": { ...manifest, ...change }, ...files }), "0.2.0");
  const picked = opened.ok ? pick(opened.value, "") : opened;
  if (!picked.ok) throw new Error(picked.error);
  return picked.value;
}

async function fixture() {
  const stack = new AsyncDisposableStack();
  open = stack;
  const { db } = stack.use(await openSchemaDatabase({ localOnly: true }));
  const root = await mkdtemp(join(tmpdir(), "cove-plugins-"));
  stack.defer(() => rm(root, { recursive: true, force: true }));
  let now = Date.parse("2030-01-01T00:00:00Z");
  let next = 1;
  const newId = () => `id-${String(next++).padStart(4, "0")}`;
  const scheduler = new FakeScheduler(() => now);
  const fake = new FakePlugins();
  let account = ada;
  fake.behaviour = obliging((method) => {
    if (method === "login/start") return answered({ kind: "form", fields: [{ key: "token", label: "Token" }] });
    return method === "login/next" ? answered({ kind: "done", account, secrets: { token: "s3cret-token" } }) : undefined;
  });
  const files = new PluginFiles({ root, bun: "bun", env: { PATH: "/bin", COVE_DATABASE_URL: "postgres://secret" }, runner: { exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }) }, newId });
  const received: PluginEvent[] = [];
  const service = new Plugins({
    db,
    clock: { now: () => new Date(now) },
    scheduler,
    newId,
    secretBox: testSecretBox,
    files,
    spawn: fake.spawn,
    log: noopLogger,
    changed: () => undefined,
    received: (one) => received.push(one),
  });
  stack.defer(() => service.stop());
  /** Runs `work`, which restarts the plugin, and waits for the new process. */
  const restarted = async (id: string, work: () => Promise<unknown>) => {
    const before = fake.children.length;
    await work();
    while (fake.children.length === before || service.live(id)?.phase !== "ready") await new Promise((resolve) => setImmediate(resolve));
    await settled();
  };
  const signIn = async (id: string, as = ada, refused = false) => {
    account = as;
    await service.logins.start(id);
    const login = service.logins.view(id);
    const answer = async () => {
      const taken = service.logins.answer(id, login?.id ?? "", login?.turn ?? 0, { token: "s3cret-token" });
      if (!taken.ok) throw new Error(taken.error);
      await taken.value;
    };
    await (refused ? answer() : restarted(id, answer));
  };
  const installed = async () => {
    const done = await service.install(await unpacked(), "chat", null);
    if (!done.ok) throw new Error(done.error);
    return done.value;
  };
  const row = async () => {
    const found = await findPlugin(db, "chat");
    if (found === undefined) throw new Error("no plugin");
    return found;
  };
  const view = async (id: string) => {
    const [plugin] = await service.views([id]);
    if (plugin === undefined) throw new Error("no plugin");
    return plugin;
  };
  const folders = () => readdir(join(root, "installed"));
  const advance = (ms: number) => {
    now += ms;
    scheduler.runDue();
  };
  return { db, root, files, service, fake, received, signIn, installed, row, view, folders, restarted, advance, scheduler, newId, clock: { now: () => new Date(now) } };
}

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
  expect((await service.tools()).tools).toMatchObject([{ name: "send", plugin_use: "Chat" }]);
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

test("delivery targets the live lead, queues a busy input and resumes an archived one with that input", async () => {
  const f = await fixture();
  const plugin = await f.installed();
  const { db, clock } = f;
  const now = clock.now();
  await insertDevice(db, { id: "d", hardware_id: "hw", name: "Desk", platform: "macos" }, now);
  await insertNode(db, { device_id: "d", host_id: "host", version: "0.1.0", protocol: 1, install: "direct" }, now);
  await db.query(
    `insert into sessions (id,node_device_id,created_by,opened_at,created_at,updated_at,archived_at)
 values ('live','d','{"kind":"device","device":"d"}',$1,$1,$1,null),('saved','d','{"kind":"device","device":"d"}',$1,$1,$1,$1)`,
    [now.toISOString()],
  );
  await db.query("insert into session_topics(id,name,main_session,created_at,updated_at) values ('top','Topic','live',$1,$1)", [now.toISOString()]);
  const service = new Deliveries(f);
  const routes = ["session", "topic", "new_session", "new_topic", "resume"] as const;
  for (const kind of routes) {
    const item = await f.service.keep(plugin, { ...event, id: kind }, false);
    if (!item) throw new Error("Missing event");
    const base = { device: "d", agent: "codex", place: { workspace: "here" } };
    const target =
      kind === "session" || kind === "resume" ? { kind: "session" as const, session: kind === "session" ? "live" : "saved" } : kind === "topic" ? { kind, topic: "top" } : { kind, ...base };
    const request = { request_id: kind, text: "Handle", events: [item.id], target };
    if (kind === "resume" || kind === "new_topic") {
      const failed = await service.deliver("c:a", { ...request, request_id: "failed-" + kind }, async (method) => {
        expect(method).toBe(kind === "resume" ? "session/resume" : "topic/start");
        return refuse(kind === "resume" ? "not_resumable" : "launch_failed");
      });
      expect(failed.ok).toBe(false);
    }
    const reply = await service.deliver("c:a", request, async (method, p) => {
      const destination = kind === "new_topic" ? "topic/start" : kind === "new_session" ? "session/create" : kind === "resume" ? "session/resume" : "session/prompt";
      expect(method).toBe(destination);
      if (method === "session/prompt") expect(p).toMatchObject({ session: "live", when_busy: "queue" });
      if (method === "topic/start") expect(p.topic_name).toBe("Hi");
      if (method === "session/resume") expect(p.session).toBe("saved");
      const input = FirstInputSchema.parse(p.first_input ?? p);
      expect(JSON.stringify(input.parts)).toContain("Handle");
      const actor = { kind: "device" as const, device: "d", client: "a" };
      const stamped = await authoredInput(db, actor, input);
      expect(stamped.ext?._cove).toMatchObject({ delivery: { text: "Handle", cards: [{ id: item.id, title: "Hi" }] } });
      const forged = await authoredInput(db, actor, { ...input, parts: [{ type: "text", text: "<marker>Hi</marker>" }], ext: stamped.ext });
      expect(forged.ext?._cove).not.toHaveProperty("delivery");
      return ok("live");
    });
    expect(reply).toMatchObject({ ok: true, value: { session: "live" } });
  }
  expect((await listPluginEvents(db, plugin, { limit: 10 })).every((e) => e.session === "live")).toBe(true);
  await db.query("delete from plugin_events");
  expect((await db.query("select cards from plugin_event_messages")).rows).toHaveLength(5);
});

test("overlapping app submissions wait for the first session, failures allow a fresh request", async () => {
  const f = await fixture();
  const plugin = await f.installed();
  const item = await f.service.keep(plugin, { ...event, blocks: [{ kind: "future" }], body: "Fallback" }, false);
  if (!item) throw new Error("Missing event");
  expect(item.blocks).toBeUndefined();
  expect(item.body).toBe("Fallback");
  const service = new Deliveries(f);
  const request = { request_id: "m1", events: [item.id], target: { kind: "new_session" as const, device: "d", agent: "codex", place: { workspace: "here" } } };
  let sent = 0;
  const send = async () => {
    sent++;
    return ok("created");
  };
  const [a, b] = await Promise.all([service.deliver("c:one", request, send), service.deliver("c:two", { ...request, request_id: "m2" }, send)]);
  expect(a).toMatchObject({ ok: true, value: { session: "created" } });
  expect(b).toEqual(refuse("conflict", { session: "created" }));
  expect(sent).toBe(1);
  expect(decideOp({ op: "plugin/deliver", stage: "ready", principal: { kind: "person", device: "d" } })).toMatchObject({ kind: "refuse" });
});
