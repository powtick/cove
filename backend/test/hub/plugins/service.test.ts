// Plugins against a real database, with their processes in memory: what is stored, what survives a failure.
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listPluginEvents } from "../../../src/hub/db/repos/plugin-events.js";
import { findPlugin } from "../../../src/hub/db/repos/plugins.js";
import { PluginFiles } from "../../../src/hub/modules/plugins/files.js";
import { openPackage, pick, type Unpacked } from "../../../src/hub/modules/plugins/libraries.js";
import { Plugins } from "../../../src/hub/modules/plugins/service.js";
import type { PluginEvent } from "../../../src/ops/index.js";
import { noopLogger } from "../../../src/shared/log.js";
import { packed } from "../../contract/hub-plugins.js";
import { openSchemaDatabase } from "../../db/database.js";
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
  return { db, root, service, fake, received, signIn, installed, row, view, folders, restarted, advance };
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
