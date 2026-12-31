import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

export const manifest = {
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
export const event = { id: "m1", cursor: "1", at: "2030-01-01T00:00:00Z", type: "message", title: "Hi" };
export const ada = { id: "u1", name: "Ada" };

let open: AsyncDisposableStack | undefined;
export async function closeFixture() {
  await open?.disposeAsync();
  open = undefined;
}

export async function unpacked(change: object = {}, files: Record<string, Uint8Array> = {}): Promise<Unpacked> {
  const opened = await openPackage(packed({ "cove-plugin.json": { ...manifest, ...change }, ...files }), "0.2.0");
  const picked = opened.ok ? pick(opened.value, "") : opened;
  if (!picked.ok) throw new Error(picked.error);
  return picked.value;
}

export async function fixture() {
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
  const batches: number[] = [];
  const changes: string[][] = [];
  const taken = new Set<string>();
  const eventInbox = {
    changed: async (ids: readonly string[]) => {
      changes.push([...ids]);
    },
  };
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
    eventInbox,
    schedules: {
      admit: async (_tx, events) => ({
        accepted: new Set(events.filter((e) => taken.has(e.title)).map((e) => e.id)),
        tasks: [],
        changed: [],
        start: [],
        warn: [],
      }),
      admitted: () => undefined,
    },
    received: (items) => {
      batches.push(items.length);
      received.push(...items);
    },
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
  return {
    db,
    root,
    files,
    service,
    fake,
    received,
    batches,
    changes,
    taken,
    eventInbox,
    signIn,
    installed,
    row,
    view,
    folders,
    restarted,
    advance,
    scheduler,
    newId,
    clock: { now: () => new Date(now) },
  };
}
