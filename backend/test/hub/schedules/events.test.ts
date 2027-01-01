import { expect, test } from "bun:test";
import { listEntries } from "../../../src/hub/db/repos/inbox.js";
import { bindRoutes, removeHistory } from "../../../src/hub/db/repos/plugin-accounts.js";
import { deletePlugin, findPlugin, insertPlugin } from "../../../src/hub/db/repos/plugins.js";
import { deleteTopic, insertTopic, setMainSession } from "../../../src/hub/db/repos/topics.js";
import { PluginEvents } from "../../../src/hub/modules/plugins/events.js";
import { taskCreate, taskUpdate } from "../../../src/hub/schedules/ops.js";
import type { EventTrigger, PluginEventInput, TaskAction } from "../../../src/ops/index.js";
import { TASK_EVENT_LIMIT } from "../../../src/shared/constants.js";
import { ids } from "../../contract/fixtures.js";
import { pluginEvent, pluginManifest } from "../../contract/plugin-fixture.js";
import { command, every, inWorkspace, type TaskHub, toSession, useTaskHubs } from "./task-hub.js";

const start = useTaskHubs();
const plugin = ids.plugin;
const trigger: EventTrigger = { kind: "event", plugin, types: ["message"] };
const schedule = { kind: "schedule", rule: every(10), timezone: "UTC" } as const;
const topic = ids.topic;
const send: TaskAction = { ...toSession, kind: "send", session: ids.secondSession, topic };
async function installed() {
  const hub = await start();
  await hub.db.query("delete from inbox_entries");
  await insertPlugin(hub.db, { id: plugin, folder: "fixture", key: "fixture", manifest: pluginManifest, library: null, icon: null }, hub.clock.now());
  return hub;
}
async function setup(action: TaskAction = inWorkspace, skip = false, filter: EventTrigger = trigger) {
  const hub = await installed();
  if (action.kind === "send" && action.topic) await insertTopic(hub.db, { id: topic, name: "Billing", main_session: ids.secondSession }, hub.clock.now());
  const task = await hub.create(every(10), action, { when_full: skip ? "skip" : "queue" });
  if (filter.account) await hub.db.query(`update plugins set account='{"id":"u1","name":"Alice"}'::jsonb`);
  const update = await hub.update(task.id, { triggers: [filter] });
  expect(update).toMatchObject({ ok: true });
  const receive = (h: TaskHub) => new PluginEvents({ db: h.db, newId: h.newId, clock: h.clock, schedules: h.schedules, received: () => undefined, eventInbox: { changed: async () => undefined } });
  const service = receive(hub);
  expect(await service.configure(plugin, { type: "message", enabled: true }, 1)).toBe("ok");
  const emit = async (id: string, more: Partial<PluginEventInput> = {}) => {
    const e = await service.keep(plugin, { ...pluginEvent, id, title: id, key: "shared", ...more }, false);
    await hub.schedules.idle();
    return e;
  };
  return { hub, emit, service, receive, task: task.id, list: () => listEntries(hub.db, undefined, 100), runs: () => hub.runs(task.id) };
}

test("replay after the transaction before dispatch launches once, including offline catch-up", async () => {
  const { hub, receive, service, task, list, runs } = await setup();
  hub.schedules.close();
  await service.batch(plugin, [pluginEvent, pluginEvent]);
  expect(hub.launched).toHaveLength(0);
  expect(await runs()).toMatchObject([{ state: "running", trigger: "event" }]);
  const again = await hub.restart(60);
  await again.schedules.idle();
  await receive(again).batch(plugin, [pluginEvent]);
  await again.minute();
  expect(again.launched).toHaveLength(1);
  const [run] = await runs();
  expect(again.launched[0]).toMatchObject({ params: { request_id: run!.id, first_input: { input_id: run!.id } } });
  expect(JSON.stringify(again.launched)).toContain(pluginEvent.title);
  expect(await list()).toEqual([]);
  expect((await again.view(task)).task.next_at).toBeUndefined();
  expect((await hub.db.query("select session_id from plugin_event_messages")).rows).toEqual([{ session_id: run!.session_id }]);
});

test("only the waiting group coalesces, never across sources, and its receipt keeps both titles", async () => {
  const { hub, emit, runs, list } = await setup();
  await emit("one");
  await emit("two");
  await emit("three");
  await emit("four", { source: { id: "else", name: "Else" } });
  const rows = await runs();
  expect(rows.map((r) => r.event?.ids.length)).toEqual([1, 2, 1]);
  expect(await list()).toEqual([]);
  await hub.turn(rows[0]!.session_id!, rows[0]!.id);
  expect(hub.launched).toHaveLength(2);
  expect(JSON.stringify(hub.launched[1])).toContain("two");
  expect(JSON.stringify(hub.launched[1])).toContain("three");
  expect((await hub.db.query("select input_id from plugin_event_links")).rows).toHaveLength(3);
  await hub.db.query("delete from plugin_events");
  expect((await runs())[1]?.event?.title).toEqual("three");
});

test("skip, source filtering and pausing leave events for Inbox, resuming does not replay", async () => {
  const { hub, emit, task, list, runs } = await setup(inWorkspace, true, { ...trigger, sources: [pluginEvent.source!] });
  await emit("own", { actor: { id: "me", name: "Me", me: true } });
  await emit("first");
  await emit("skip");
  await emit("else", { source: { id: "else", name: "Else" } });
  await hub.pause(task);
  await emit("paused");
  await hub.resume(task);
  await hub.pauseAll(true);
  await emit("held");
  await hub.pauseAll(false);
  expect((await runs()).map((r) => r.state)).toEqual(["running", "skipped"]);
  expect((await list()).map((e) => e.title).sort()).toEqual(["else", "held"]);
  expect(hub.launched).toHaveLength(1);
});
test("manual run requires a match and accepts an explicit older event", async () => {
  const { hub, emit, task } = await setup();
  expect(await hub.schedules.runNow(task)).toEqual({ ok: false, error: "no_matching_event" });
  await hub.pause(task);
  const first = await emit("earlier");
  await emit("latest");
  const picked = await hub.schedules.runNow(task, first!.id);
  expect(picked).toMatchObject({ ok: true, value: { event: { title: "earlier" } } });
  await hub.schedules.idle();
  expect(await hub.schedules.runNow(task)).toMatchObject({ ok: true, value: { event: { title: "latest" } } });
  await deletePlugin(hub.db, plugin);
  expect((await hub.view(task)).task.triggers).toEqual([trigger]);
});
test("a topic follows the current lead and fails when dissolved, with no fallback", async () => {
  const { hub, task, emit, runs } = await setup(send);
  await setMainSession(hub.db, topic, ids.session, hub.clock.now());
  expect((await hub.view(task)).task.action).toMatchObject({ topic, session: ids.session });
  await emit("transfer");
  expect(hub.launched[0]?.params).toMatchObject({ session: ids.session });
  await hub.turn(ids.session, (await runs())[0]!.id);
  await deleteTopic(hub.db, topic);
  await emit("gone");
  expect((await runs()).at(-1)).toMatchObject({ state: "failed", reason: "topic_gone" });
  expect(hub.launched).toHaveLength(1);
});
test("an archived send target resumes with the run input and never silently creates a session", async () => {
  const { hub, emit, runs } = await setup(toSession);
  await hub.archive(ids.secondSession);
  await emit("resume");
  const [run] = await runs();
  expect(hub.launched[0]).toMatchObject({ params: { session: ids.secondSession, request_id: run!.id, first_input: { input_id: run!.id } } });
});
test("old edits cannot erase either event or topic and an explicit change can drop both", async () => {
  const { hub, task } = await setup(send);
  const before = await hub.view(task);
  for (const changes of [{ triggers: [schedule] }, { action: toSession }]) {
    expect(await hub.update(task, changes)).toMatchObject({ ok: false, error: "invalid_params" });
    expect(await hub.view(task)).toEqual(before);
  }
  expect(await taskUpdate(hub.deps, hub.by, { task, version: before.task.version, explicit_change: true, changes: { triggers: [schedule], action: toSession } })).toMatchObject({ ok: true });
  expect((await hub.view(task)).task.next_at).toBeDefined();
});
test("the event limit pauses one task and tells why", async () => {
  const { task, emit, hub, list } = await setup();
  hub.answer(async () => ({ ok: false, error: "launch_failed" }));
  for (let n = 0; n <= TASK_EVENT_LIMIT; n++) await emit("alert-" + n);
  expect((await hub.view(task)).task.paused_reason).toBe("event_limit");
  expect(hub.told.at(-1)?.run.reason).toBe("event_limit");
  expect(hub.launched).toHaveLength(TASK_EVENT_LIMIT);
  expect(await list()).toEqual([]);
  await emit("while paused");
  expect(await list()).toMatchObject([{ title: "while paused", event: { count: 1 } }]);
});
test("even with a valid installation, events cannot start commands", async () => {
  const hub = await installed();
  const task = await hub.create(every(10), command);
  const before = await hub.view(task.id);
  expect(await hub.update(task.id, { triggers: [trigger], action: inWorkspace })).toMatchObject({ ok: false, error: "invalid_params" });
  expect(await hub.update(task.id, { triggers: [trigger] })).toMatchObject({ ok: false, error: "invalid_params" });
  expect(await hub.view(task.id)).toEqual(before);
  expect(await taskCreate(hub.deps, hub.by, { name: "Forbidden", request_id: hub.newId(), action: command, triggers: [trigger] })).toMatchObject({ ok: false, error: "invalid_params" });
});

test("account-only triggers fail closed after the first slot is reused", async () => {
  const { hub, emit, task, runs } = await setup(inWorkspace, false, { ...trigger, account: "u1" });
  await hub.db.query(`update plugins set account='{"id":"u2","name":"Bob"}'::jsonb`);
  await emit("other");
  expect(await runs()).toHaveLength(0);
  await hub.db.transaction((tx) => bindRoutes(tx, plugin, "u1", "u1"));
  const stored = await hub.db.query("select triggers from tasks where id=$1", [task]);
  expect(JSON.stringify(stored.rows)).toContain("unavailable");
  await hub.db.query(`update plugins set account='{"id":"u3","name":"Carla"}'::jsonb`);
  await emit("new");
  expect(await runs()).toHaveLength(0);
});

test("removing an account skips its queued group even when a new account takes its slot", async () => {
  const { hub, emit, runs } = await setup(inWorkspace, false, { ...trigger, account: "u1" });
  const root = (await findPlugin(hub.db, plugin))!;
  await emit("one");
  await emit("two");
  await emit("three");
  const [running, waiting] = await runs();
  expect(waiting?.event?.ids).toHaveLength(2);
  await hub.db.transaction((tx) => removeHistory(tx, root, root, hub.clock.now()));
  await hub.db.query(`update plugins set account='{"id":"u3","name":"Carla"}'::jsonb`);
  await hub.turn(running!.session_id!, running!.id);
  expect((await runs())[1]).toMatchObject({ state: "skipped", reason: "account_removed" });
  expect(hub.launched).toHaveLength(1);
});

test("old app edits cannot widen account-only or unavailable triggers even with explicit_change", async () => {
  const { hub, task } = await setup(inWorkspace, false, { ...trigger, account: "u1" });
  await hub.db.query(
    `insert into plugin_accounts(id,plugin_id,account,created_at,updated_at)
    values('second',$1,'{"id":"u2","name":"Bob"}'::jsonb,$2,$2)`,
    [plugin, hub.clock.now().toISOString()],
  );
  expect(await hub.update(task, { triggers: [{ ...trigger, account: "u2" }] })).toMatchObject({ ok: true });
  const edit = async () => taskUpdate(hub.deps, hub.by, { task, version: (await hub.view(task)).task.version, explicit_change: true, changes: { name: "Changed", triggers: [trigger] } });
  expect(await edit()).toMatchObject({ ok: false, error: "invalid_params" });
  await hub.db.transaction((tx) => bindRoutes(tx, plugin, "u1", "u2"));
  expect(await edit()).toMatchObject({ ok: false, error: "invalid_params" });
  expect(await taskUpdate(hub.deps, hub.by, { task, version: (await hub.view(task)).task.version, account_selection: true, changes: { triggers: [trigger] } })).toMatchObject({ ok: true });
});
test("original automation sources survive storage and rebinding to a legacy edit", async () => {
  const sources = [{ id: "INBOX", name: "Inbox", account: "u1" }];
  const { hub, task } = await setup(inWorkspace, false, { ...trigger, account: "u1", sources });
  const raw = async () => (await hub.db.query("select triggers->0->'sources' as s from tasks where id=$1", [task])).rows[0]?.s;
  expect(await raw()).toEqual(sources);
  await hub.db.query(`update tasks set triggers=jsonb_set(triggers,'{0,sources}','[{"id":"changed","name":"Work"}]'::jsonb) where id=$1`, [task]);
  await hub.db.transaction((tx) => bindRoutes(tx, plugin, "u1"));
  expect(await raw()).toEqual([{ id: "changed", name: "Work", account: "u1" }]);
});
