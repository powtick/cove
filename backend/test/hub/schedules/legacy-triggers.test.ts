import { expect, test } from "bun:test";
import { bindRoutes } from "../../../src/hub/db/repos/plugin-accounts.js";
import { insertPlugin } from "../../../src/hub/db/repos/plugins.js";
import { PluginEvents } from "../../../src/hub/modules/plugins/events.js";
import { taskUpdate } from "../../../src/hub/schedules/ops.js";
import type { EventTrigger } from "../../../src/ops/index.js";
import type { SqlRunner } from "../../../src/platform/db.js";
import { ids } from "../../contract/fixtures.js";
import { pluginEvent, pluginManifest } from "../../contract/plugin-fixture.js";
import { every, inWorkspace, useTaskHubs } from "./task-hub.js";

const start = useTaskHubs();
const plugin = ids.plugin;
const event: EventTrigger = { kind: "event", plugin, types: ["message"] };
const inbox = { id: "INBOX", name: "Inbox" };
const work = { id: "Work", name: "Work" };
const a = { ...inbox, account: "A" };
const b = { ...work, account: "B" };

async function fixture(original: Partial<EventTrigger>, multiple = true) {
  const hub = await start();
  const now = hub.clock.now();
  const install = (id: string) => insertPlugin(hub.db, { id, folder: id, key: id, manifest: pluginManifest, library: null, icon: null }, now);
  await install(plugin);
  await hub.db.query(`update plugins set account='{"id":"A","name":"Alice"}'::jsonb where id=$1`, [plugin]);
  if (multiple)
    await hub.db.query(
      `insert into plugin_accounts(id,plugin_id,account,created_at,updated_at)
    values('account:second',$1,'{"id":"B","name":"Bob"}'::jsonb,$2,$2)`,
      [plugin, now.toISOString()],
    );
  const task = (await hub.create(every(10), inWorkspace)).id;
  const view = async () => (await hub.view(task)).task;
  const save = async (edit: Partial<EventTrigger>, aware = false) =>
    taskUpdate(hub.deps, hub.by, {
      task,
      version: (await view()).version,
      explicit_change: true,
      ...(aware && { account_selection: true }),
      changes: { name: "Renamed", triggers: [{ ...event, ...edit }] },
    });
  if (multiple) {
    expect(
      await taskUpdate(hub.deps, hub.by, {
        task,
        version: (await view()).version,
        account_selection: true,
        changes: { triggers: [{ ...event, ...original }] },
      }),
    ).toMatchObject({ ok: true });
  } else {
    // A pre-upgrade single mailbox. Startup binds its old folder filter.
    await hub.db.query("update tasks set triggers=$2::text::jsonb where id=$1", [task, JSON.stringify([{ ...event, ...original }])]);
    await hub.db.transaction((tx) => bindRoutes(tx, plugin, "A"));
  }
  const edit = async (changes: Partial<EventTrigger>, aware = false) => {
    expect(await save(changes, aware)).toMatchObject({ ok: true });
    return (await view()).triggers[0];
  };
  return { hub, task, view, save, edit, install };
}

test("legacy phone renames a pre-upgrade single-mailbox automation", async () => {
  const f = await fixture({ sources: [inbox] }, false);
  expect(await f.edit({ sources: [inbox] })).toEqual({ ...event, sources: [a] });
  expect((await f.view()).name).toBe("Renamed");
});
test("legacy phone chooses a new folder in the only mailbox", async () => {
  const f = await fixture({ sources: [inbox] }, false);
  expect(await f.edit({ sources: [work] })).toEqual({ ...event, sources: [{ ...work, account: "A" }] });
});
test("legacy phone clears a folder filter in the only mailbox", async () => {
  const f = await fixture({ sources: [inbox] }, false);
  expect(await f.edit({})).toEqual(event);
});
test("after a legacy rename, a matching folder on the other account still cannot start the automation", async () => {
  const f = await fixture({ sources: [a] });
  expect((await f.view()).name).toBe("Fixture");
  expect(await f.edit({ sources: [inbox] })).toEqual({ ...event, sources: [a] });
  expect((await f.view()).name).toBe("Renamed");
  const { hub, task } = f;
  const events = new PluginEvents({ db: hub.db, newId: hub.newId, clock: hub.clock, schedules: hub.schedules, received: () => undefined });
  expect(await events.keep("account:second", { ...pluginEvent, id: "other", source: inbox }, false)).toMatchObject({ account: { id: "B" } });
  await hub.schedules.idle();
  expect(await hub.runs(task)).toHaveLength(0);
  await events.keep(plugin, { ...pluginEvent, id: "mine", source: inbox }, false);
  await hub.schedules.idle();
  expect(await hub.runs(task)).toHaveLength(1);
});
test("legacy folder changes stay on B, including clearing the last folder with multiple accounts", async () => {
  const f = await fixture({ sources: [b] });
  expect(await f.edit({ sources: [inbox] })).toEqual({ ...event, sources: [{ ...inbox, account: "B" }] });
  expect(await f.edit({})).toEqual({ ...event, account: "B" });
});
test("the explicit account survives legacy changes and an aware client can clear it", async () => {
  const f = await fixture({ account: "B" });
  expect(await f.edit({})).toEqual({ ...event, account: "B" });
  expect(await f.edit({ sources: [work] })).toEqual({ ...event, account: "B", sources: [b] });
  expect(await f.edit({})).toEqual({ ...event, account: "B" });
  expect(await f.edit({}, true)).toEqual(event);
});
test("a removed account stays unavailable on a legacy edit until an aware client replaces it", async () => {
  const f = await fixture({ account: "B" });
  await f.hub.db.transaction((tx) => bindRoutes(tx, plugin, "A", "B"));
  expect(await f.edit({})).toEqual({ ...event, unavailable: true });
  expect(await f.edit({ sources: [inbox] })).toEqual({ ...event, unavailable: true });
  expect(await f.edit({}, true)).toEqual(event);
});
test("legacy edits preserve a mixed selection and can keep one unambiguous folder", async () => {
  const f = await fixture({ sources: [a, b] });
  expect(await f.edit({ sources: [inbox, work] })).toEqual({ ...event, sources: [a, b] });
  expect(await f.edit({ sources: [work] })).toEqual({ ...event, sources: [b] });
});
test("a legacy round trip preserves repeated ids, but rejects ambiguous or unknown folder edits", async () => {
  const sources = [a, { ...inbox, account: "B" }, b];
  const f = await fixture({ sources });
  expect(await f.edit({ sources: [inbox, inbox, work] })).toEqual({ ...event, sources });
  for (const change of [{ sources: [inbox] }, { sources: [{ id: "unknown", name: "New" }] }]) {
    expect(await f.save(change)).toMatchObject({ ok: false, error: "invalid_params" });
    expect((await f.view()).triggers).toEqual([{ ...event, sources }]);
  }
});
test("legacy edits switching plugins or moving to a schedule do not inherit an account", async () => {
  const f = await fixture({ account: "B" });
  const other = f.hub.newId();
  await f.install(other);
  expect(await f.edit({ plugin: other })).toEqual({ ...event, plugin: other });
  expect(await f.edit({ account: "B" }, true)).toEqual({ ...event, account: "B" });
  const schedule = { kind: "schedule", rule: every(15), timezone: "UTC" } as const;
  expect(await taskUpdate(f.hub.deps, f.hub.by, { task: f.task, version: (await f.view()).version, explicit_change: true, changes: { triggers: [schedule] } })).toMatchObject({ ok: true });
  expect((await f.view()).triggers).toEqual([schedule]);
});

test("an old edit repairs the selection on the row locked in the write transaction", async () => {
  const f = await fixture({ sources: [a] });
  const { hub, task } = f;
  const deps = {
    ...hub.deps,
    commit: <T>(work: (tx: SqlRunner) => Promise<T>) =>
      hub.db.transaction(async (tx) => {
        // Simulate another binding between the initial task read and the write.
        const changed = { ...event, sources: [{ ...inbox, account: "B" }] };
        await tx.query("update tasks set triggers=$2::text::jsonb where id=$1", [task, JSON.stringify([changed])]);
        return work(tx);
      }),
  };
  expect(await taskUpdate(deps, hub.by, { task, version: (await f.view()).version, changes: { triggers: [{ ...event, sources: [work] }] } })).toMatchObject({ ok: true });
  expect((await f.view()).triggers).toEqual([{ ...event, sources: [b] }]);
});
