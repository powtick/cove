import { afterEach, expect, test } from "bun:test";
import { FirstInputSchema } from "@agent-bridge/protocol";
import { insertDevice } from "../../../src/hub/db/repos/devices.js";
import { listEntries, markEntry } from "../../../src/hub/db/repos/inbox.js";
import { insertNode } from "../../../src/hub/db/repos/nodes.js";
import { desktopSnapshot } from "../../../src/hub/db/repos/notifications.js";
import { eventPage, listPluginEvents } from "../../../src/hub/db/repos/plugin-events.js";
import { recoverPluginNotices } from "../../../src/hub/db/repos/plugin-notices.js";
import { eventSourceId, inboxChange, resolveForward, triggerRefs } from "../../../src/hub/gateway/cli-events.js";
import { decideOp } from "../../../src/hub/gateway/policy/index.js";
import { Inbox } from "../../../src/hub/modules/inbox/service.js";
import { Deliveries } from "../../../src/hub/modules/plugins/deliver.js";
import { PushCoordinator } from "../../../src/hub/modules/push/coordinator.js";
import { ok, refuse } from "../../../src/hub/outcome.js";
import { Presence } from "../../../src/hub/presence.js";
import { authoredInput } from "../../../src/hub/sessions/letter.js";
import { requestScopeOf } from "../../../src/hub/stamp.js";
import { OPS, TERMINAL_AGENT } from "../../../src/ops/index.js";
import { testSecretBox } from "../support/fakes.js";
import { closeFixture, event, fixture } from "./service-fixture.js";

afterEach(closeFixture);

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
  expect(b).toEqual(refuse("conflict", { session: "created", input_id: a.ok ? a.value.input_id : "" }));
  expect(sent).toBe(1);
  expect(decideOp({ op: "plugin/deliver", stage: "ready", principal: { kind: "person", device: "d" } })).toMatchObject({ kind: "refuse" });
});

async function routing() {
  const f = await fixture();
  const plugin = await f.installed();
  const set = async (enabled: boolean, ids?: string[]) => {
    const rule = { type: event.type, enabled, ...(ids && { sources: ids.map((id) => ({ id, name: id })) }) };
    expect(await f.service.events.configure(plugin, rule, (await f.row()).version)).toBe("ok");
  };
  const list = () => listEntries(f.db, undefined, 1100);
  let serial = 0;
  const emit = (room: string, key?: string, extra: Partial<typeof event> & { actor?: { id: string; name: string; me: boolean } } = {}, sample = false) =>
    f.service.keep(plugin, { ...event, id: "m-" + ++serial, source: { id: room, name: room }, key, ...extra }, sample);
  return { ...f, plugin, set, emit, list };
}

test("event inbox opt-in is prospective, scoped, respects actor.me and skips only events taken by runs", async () => {
  const f = await routing();
  await f.emit("A", "old");
  await f.set(true, ["A"]);
  await f.emit("B", "untouched");
  await f.emit("A", "mine", { actor: { id: "me", name: "Me", me: true } });
  f.taken.add("queued");
  await f.emit("A", "queued", { title: "queued" });
  expect(await f.list()).toEqual([]);
  await f.emit("A", "skipped", { title: "skipped" });
  await f.emit("A", "paused", { title: "paused" }, true);
  expect(await f.list()).toMatchObject([{ kind: "pending", state: "open", interaction_kind: "plugin_event", waits: false, event: { test: true, count: 1, source: "A" } }, { title: "skipped" }]);
  expect(await listPluginEvents(f.db, f.plugin, { limit: 10 })).toHaveLength(6);
  await f.set(false);
  expect(await f.list()).toEqual([]);
  await f.set(true);
  expect(await f.list()).toEqual([]);
});

test("one pending thread per source, newest title, later wakes, done starts a fresh group and keyless events stay separate", async () => {
  const f = await routing();
  await f.set(true);
  await f.emit("A", "thread");
  const [one] = await f.list();
  if (!one) throw new Error("missing row");
  expect(await markEntry(f.db, one, "later", f.clock.now())).toBe(true);
  await f.emit("A", "thread", { title: "New" });
  const [two] = await f.list();
  expect(two).toMatchObject({ id: one.id, state: "open", title: "New", event: { count: 2 } });
  if (!two) throw new Error("missing group");
  expect(await markEntry(f.db, two, "done", f.clock.now())).toBe(true);
  await f.emit("A", "thread");
  await f.emit("B", "thread");
  await f.emit("A");
  await f.emit("A");
  const entries = await f.list();
  expect(entries).toHaveLength(4);
  expect(await markEntry(f.db, { id: two.id, version: two.version + 1 }, "open", f.clock.now())).toBe(false);
  expect(entries.every((item) => item.id !== one.id && item.event?.count === 1)).toBe(true);
  await f.set(true, ["B"]);
  expect(await f.list()).toMatchObject([{ event: { source: "B" } }]);
  await f.service.remove(await f.row(), true);
  expect(await f.list()).toEqual([]);
});

test("expiry refreshes a partial group before the last member disappears", async () => {
  const f = await routing();
  await f.set(true);
  await f.emit("A", "thread");
  f.advance(9000);
  await f.emit("A", "thread");
  expect(await f.service.events.expire(new Date(f.clock.now().getTime() - 1), 100)).toBe(1);
  expect(await f.list()).toMatchObject([{ event: { count: 1 } }]);
  expect(await f.service.events.expire(new Date(f.clock.now().getTime() + 1), 100)).toBe(1);
  expect(await f.list()).toEqual([]);
});

test("one batch for 1000 stored events with a single cursor and one inbox publication", async () => {
  const f = await routing();
  await f.set(true);
  await Promise.all(Array.from({ length: 1000 }, (_, i) => f.emit("A", String(i % 500), { cursor: String(i) })));
  expect(f.batches).toEqual([1000]);
  expect(f.changes.map((ids) => ids.length)).toEqual([500]);
  const list = await f.list();
  expect(list).toHaveLength(500);
  expect(list.every((e) => e.event?.count === 2)).toBe(true);
  expect((await f.row()).cursor).toBe("999");
});

test("successful app delivery removes only the submitted events, failure and stale versions leave the row", async () => {
  const f = await routing();
  await f.set(true);
  const e = await f.emit("A", "thread");
  const [row] = await f.list();
  if (!row || !e) throw new Error("missing group");
  const delivery = new Deliveries(f);
  const target = { kind: "new_session" as const, device: "d", agent: "codex", place: { workspace: "here" } };
  const p = { events: [e.id], entry: row.id, version: row.version, request_id: "go", target };
  expect(await delivery.deliver("c:a", { ...p, version: row.version + 1 }, async () => ok("should-not-open"))).toEqual(refuse("conflict"));
  expect(await delivery.deliver("c:a", p, async () => refuse("launch_failed"))).toEqual(refuse("launch_failed"));
  expect(await f.list()).toHaveLength(1);
  await delivery.deliver("c:a", { ...p, request_id: "retry" }, async () => {
    await f.emit("A", "thread", { title: "Next" });
    return ok("s");
  });
  const [next] = await f.list();
  expect(next).toMatchObject({ title: "Next", event: { count: 1 } });
  if (!next) throw new Error("lost a new member");
  expect(await delivery.deliver("c:b", { ...p, events: [next.request], entry: next.id, version: next.version }, async () => ok("s2"))).toMatchObject({ ok: true });
  expect(await f.list()).toHaveLength(0);
});

test("plugin event notices coalesce, replace silently and withdraw without leaking titles, actors or content", async () => {
  const f = await routing();
  const at = f.clock.now().toISOString();
  await f.db.query("insert into devices (id,name,platform,version,created_at,updated_at) values ('mac','Mac','macos',1,$1,$1)", [at]);
  await f.db.query("insert into clients (id,device_id,kind,app_version,last_seen_at,created_at,updated_at) values ('app','mac','desktop','1.0.0',$1,$1,$1)", [at]);
  const push = new PushCoordinator({ ...f, domain: "hub", box: testSecretBox, wake: () => undefined, presence: new Presence() });
  const alerts = () => desktopSnapshot(f.db, "hub", "app");
  f.eventInbox.changed = async (ids, arrivals?: boolean) => {
    if (arrivals) push.queuePluginEvents(ids);
    else await push.pluginEvents(ids);
  };
  await f.set(true);
  const first = await f.emit("Secret room", "x", { title: "Secret title", actor: { name: "Secret name", id: "p", me: false } });
  expect(await alerts()).toHaveLength(0);
  await push.flushPluginEvents();
  const [one] = await alerts();
  if (!one) throw new Error("Missing pending event notice");
  expect(one).toMatchObject({ kind: "pending", interaction_kind: "plugin_event", title: "Chat", event: { plugin: "Chat", type: "Message", count: 1, entry: first?.entry } });
  expect(JSON.stringify(one)).not.toContain("Secret");
  await push.pluginEvents(await recoverPluginNotices(f.db));
  expect(await alerts()).toEqual([one]);
  await f.emit("Secret room", "x", { title: "Secret second" });
  await push.flushPluginEvents();
  expect(await alerts()).toMatchObject([{ id: one.id, sound: false, previous_id: one.id, event: { count: 2 } }]);
  await f.set(false);
  expect(await alerts()).toHaveLength(0);
  await f.set(true);
  await Promise.all(Array.from({ length: 1000 }, (_, i) => f.emit("A", "item" + i)));
  await push.flushPluginEvents();
  const batch = await alerts();
  expect(batch).toHaveLength(1);
  expect(batch[0]?.event).toEqual({ plugin: "Chat", count: 1000 });
  const [item] = await f.list();
  if (!item) throw new Error("missing entry");
  await markEntry(f.db, item, "later", f.clock.now());
  await push.pluginEvents([item.id]);
  expect((await alerts())[0]?.event).toEqual({ plugin: "Chat", count: 999 });
  await f.service.remove(await f.row(), true);
  expect(await alerts()).toHaveLength(0);
});

test("catch-up RPC stores 1000 events atomically and rejects unknown types without advancing", async () => {
  const f = await routing();
  await f.signIn(f.plugin);
  await f.set(true);
  const events = Array.from({ length: 1000 }, (_, i) => ({ ...event, id: "item-" + i, key: "thread", cursor: "cursor-" + i }));
  expect(await f.fake.last.request("events/batch", { events: [...events, { ...event, type: "bogus" }] })).toMatchObject({ error: { code: -32602 } });
  expect((await f.row()).cursor).toBeNull();
  expect(await f.list()).toEqual([]);
  expect(await f.fake.last.request("events/batch", { events })).toMatchObject({ result: {} });
  expect(await f.fake.last.request("events/batch", { events })).toMatchObject({ result: {} });
  expect((await f.row()).cursor).toBe("cursor-999");
  expect(f.batches).toEqual([1000]);
  expect(f.changes.map((ids) => ids.length)).toEqual([1]);
  const [entry] = await f.list();
  expect(entry?.event?.count).toBe(1000);
  const members = await listPluginEvents(f.db, f.plugin, { entry: entry?.id, limit: 1000 });
  expect(members).toHaveLength(1000);
  expect(members.every((m) => m.entry === entry?.id && m.version === entry?.version)).toBe(true);
});

test("event totals ignore the page cursor but respect source, type, id and thread", async () => {
  const f = await routing();
  await Promise.all(Array.from({ length: 24 }, (_, i) => f.emit(i < 22 ? "A" : "B", i % 2 ? "one" : "two")));
  const opts = { type: event.type, source: "A", key: "one", limit: 10 };
  const page = await eventPage(f.db, f.plugin, { ...opts, with_sources: true });
  expect(page.total).toBe(11);
  expect(page.sources).toEqual([
    { id: "A", name: "A" },
    { id: "B", name: "B" },
  ]);
  expect(page.items).toHaveLength(10);
  const after = page.items.at(-1)?.id;
  const last = await eventPage(f.db, f.plugin, { ...opts, after });
  expect(last.items).toHaveLength(1);
  await f.emit("A", "one");
  const refreshed = await eventPage(f.db, f.plugin, { ...opts, after });
  expect(refreshed.total).toBe(12);
  expect(refreshed.items).toEqual(last.items);
  expect((await eventPage(f.db, f.plugin, { ...opts, event: after })).total).toBe(1);
  expect((await eventPage(f.db, f.plugin, { ...opts, event: after, source: "B" })).total).toBe(0);
});

test("a CLI hand-off uses the same stamped card, leaves Inbox pending and permits manual delivery", async () => {
  const f = await routing();
  await f.set(true);
  const item = await f.emit("A", "ticket");
  if (!item) throw Error("Missing event");
  const actor = { kind: "agent" as const, session: "peer" };
  expect(decideOp({ op: "plugin/forward", stage: "ready", principal: { ...actor, device: "d" } })).toMatchObject({ kind: "hub" });
  const target = { kind: "new_session" as const, device: "d", agent: "codex", place: { workspace: "here" } };
  const params = { request_id: "send", events: [{ plugin: f.plugin, id: item.id }], text: "Review", target };
  const resolved = await resolveForward(f.db, params);
  if (!resolved.ok) throw Error(resolved.error);
  expect((await resolveForward(f.db, { ...params, events: [{ plugin: "other", id: item.id }] })).ok).toBe(false);
  const service = new Deliveries(f);
  const sent = await service.deliver(
    requestScopeOf(actor),
    resolved.value,
    async (_, p) => {
      const input = FirstInputSchema.parse(p.first_input);
      expect((await authoredInput(f.db, actor, input)).ext?._cove).toMatchObject({ delivery: { text: "Review", cards: [{ id: item.id }] } });
      return ok("first");
    },
    true,
  );
  expect(sent.ok).toBe(true);
  expect(await f.list()).toHaveLength(1);
  const info = await eventPage(f.db, f.plugin, { limit: 2 });
  expect(info.items[0]).toMatchObject({ session: "first", entry: expect.any(String) });
  expect((await service.deliver("c:app", { ...resolved.value, request_id: "hand" }, async () => ok("second"))).ok).toBe(true);
  expect(await f.list()).toHaveLength(0);
});

test("source labels resolve to stable IDs for task and Inbox rules", async () => {
  const f = await routing();
  await f.service.keep(f.plugin, { ...event, id: "s", source: { id: "id1", name: "Projects" } }, false);
  const rule = await inboxChange(f.db, { plugin: f.plugin, type: event.type, request_id: "inbox", enabled: true, sources: ["Projects", "id1"] });
  expect(rule).toMatchObject({ ok: true, value: { inbox: { sources: [{ id: "id1", name: "Projects" }] } } });
  const trigger = await triggerRefs(f.db, { kind: "event", plugin: f.plugin, types: [event.type], sources: [{ id: "Projects", name: "Projects" }] });
  expect(trigger).toMatchObject({ ok: true, value: { sources: [{ id: "id1", name: "Projects" }] } });
});

for (const action of ["done", "later"] as const) {
  test(`card ${action} handles the frozen prefix while row actions still check versions`, async () => {
    const f = await routing();
    const inbox = new Inbox({ ...f, domain: "hub", presence: new Presence(), changed: async () => undefined });
    await f.set(true);
    await f.emit("A", "thread");
    const current = await f.emit("A", "thread");
    const [entry] = await f.list();
    if (!entry || !current) throw new Error("Missing snapshot");
    const next = await f.emit("A", "thread", { at: "2029-12-31T23:00:00Z", title: "Late arrival" });
    if (!next) throw new Error("Missing tail");
    const page = await eventPage(f.db, f.plugin, { entry: entry.id, through: current.id, limit: 10 });
    expect(page.total).toBe(2);
    expect(page.items.map((e) => e.id)).not.toContain(next.id);
    const op = `inbox/${action}` as const;
    expect(await inbox.mark(op, { entry: entry.id, version: entry.version })).toMatchObject({ ok: false, error: "conflict" });
    expect(await inbox.mark(op, { entry: entry.id, through: "other" })).toMatchObject({ ok: false, error: "conflict" });
    const result = await inbox.mark(op, { entry: entry.id, through: current.id });
    expect(result).toMatchObject({
      ok: true,
      value: {
        result: {
          entry: { request: current.id, state: action, event: { count: 2 } },
          remaining: { id: entry.id, request: next.id, state: "open", title: "Late arrival", event: { count: 1 } },
        },
      },
    });
    if (!result.ok) throw new Error("mark failed");
    const handled = result.value.result.entry;
    expect(handled.id).not.toBe(entry.id);
    expect(result.value.effects?.inbox).toContain(entry.id);
    expect(result.value.effects?.inbox).toContain(handled.id);
    expect(await inbox.mark(op, { entry: entry.id, through: current.id })).toMatchObject({ ok: false, error: "conflict" });
    expect(await f.list()).toHaveLength(action === "later" ? 2 : 1);
    await f.emit("A", "thread");
    expect(await f.list()).toMatchObject([{ id: entry.id, state: "open", event: { count: action === "later" ? 4 : 2 } }]);
    const last = await f.list();
    expect(await inbox.mark(op, { entry: entry.id, through: last[0]?.request })).toMatchObject({ ok: true, value: { result: { entry: { id: entry.id, state: action } } } });
  });
}

test("delivery allows new arrivals before submit but never skips a member of the frozen card", async () => {
  const f = await routing();
  await f.set(true);
  const first = await f.emit("A", "thread");
  const second = await f.emit("A", "thread");
  const [entry] = await f.list();
  const newest = await f.emit("A", "thread");
  if (!entry || !first || !second || !newest) throw new Error("Missing thread");
  const service = new Deliveries(f);
  const req = {
    entry: entry.id,
    version: entry.version,
    request_id: "deliver",
    events: [second.id, first.id],
    target: { kind: "new_session" as const, device: "d", agent: "codex", place: { workspace: "here" } },
  };
  expect(await service.deliver("c:a", { ...req, events: [second.id] }, async () => ok("wrong"))).toEqual(refuse("conflict"));
  expect(await service.deliver("c:a", req, async () => ok("one"))).toMatchObject({ ok: true, value: { session: "one" } });
  expect(await f.list()).toMatchObject([{ id: entry.id, request: newest.id, event: { count: 1 } }]);
});

test("a single card read includes availability and the current destination for this installation, source and thread", async () => {
  const f = await routing();
  await f.set(true);
  const { db, clock, plugin } = f;
  const first = await f.emit("A", "same");
  if (!first) throw new Error("Missing event");
  const read = async (id = first.id, topics = true) => {
    const page = await eventPage(db, plugin, { event: id, limit: 1 }, topics);
    return OPS["plugin/events"].result.parse({ ...page, cursor: { epoch: 1, seq: 0 } }).destinations;
  };
  const none = { has_sessions: false, has_topics: false, previous: null };
  expect(await read()).toEqual(none);
  const now = clock.now();
  await insertDevice(db, { id: "d", hardware_id: "hw", name: "Desk", platform: "macos" }, now);
  await insertNode(db, { device_id: "d", host_id: "host", version: "0.1.0", protocol: 1, install: "direct" }, now);
  const seed = async (id: string, agent: string) => {
    await db.query(
      `insert into sessions(id,node_device_id,created_by,opened_at,created_at,updated_at,archived_at)
      values($1,'d','{"kind":"device","device":"d"}',$2,$2,$2,$2)`,
      [id, now.toISOString()],
    );
    const summary = { id, title: "Title " + id, agent: { id: agent }, workspace: { repo: { name: "Repo " + id } } };
    await db.query("insert into abp_summaries(session,archived,last_activity_at,summary) values ($1,true,$2,$3)", [id, now.toISOString(), JSON.stringify(summary)]);
  };
  await seed("term", TERMINAL_AGENT);
  expect(await read()).toEqual(none);
  await seed("s1", "codex");
  expect(await read()).toEqual({ ...none, has_sessions: true });
  await db.query("insert into session_topics(id,name,main_session,created_at,updated_at) values ('t','Topic','s1',$1,$1)", [now.toISOString()]);
  const service = new Deliveries(f);
  expect((await service.deliver("c:a", { request_id: "direct", events: [first.id], target: { kind: "session", session: "s1" } }, async () => ok("s1"))).ok).toBe(true);
  const second = await f.emit("A", "same");
  const other = await f.emit("B", "same");
  if (!second?.entry || !other) throw new Error("No entries");
  const direct = { has_topics: true, has_sessions: true, previous: { kind: "session" as const, id: "s1", title: "Title s1", agent: "codex", device: "Desk" } };
  expect(await read(second.id)).toEqual(direct);
  expect((await eventPage(db, plugin, { entry: second.entry, limit: 1 })).destinations).toBeUndefined();
  expect((await read(other.id))?.previous).toBeNull();
  expect((await eventPage(db, plugin, { limit: 10 })).destinations).toBeUndefined();
  expect((await service.deliver("c:a", { request_id: "topic", events: [second.id], target: { kind: "topic", topic: "t" } }, async () => ok("s1"))).ok).toBe(true);
  await seed("s2", "codex");
  await db.query("update session_topics set main_session='s2',name='Renamed' where id='t'");
  expect((await read())?.previous).toEqual({ kind: "topic", id: "t", title: "Renamed", lead: "s2", repo: "Repo s2" });
  expect(await read(first.id, false)).toEqual({ ...none, has_sessions: true });
  await db.query("delete from session_topics");
  expect(await read()).toEqual({ ...none, has_sessions: true });
  await db.query("update nodes set removed_at=$1", [now.toISOString()]);
  expect(await read()).toEqual(none);
});

test("CLI account validation precedes source resolution even for two identical inboxes", async () => {
  const f = await fixture();
  const plugin = await f.installed();
  await f.signIn(plugin);
  const other = (await f.service.begin(await f.row()))!;
  await f.signIn(other, { id: "team", name: "Work" });
  const source = { id: "INBOX", name: "Inbox" };
  for (const slot of [plugin, other]) await f.service.keep(slot, { ...event, id: "same", source }, false);
  expect(await eventSourceId(f.db, plugin, event.type, source.id)).toMatchObject({ ok: false, error: "conflict" });
  expect(await eventSourceId(f.db, plugin, event.type, source.name, "Work")).toEqual(ok("INBOX"));
  const bad = await eventSourceId(f.db, plugin, event.type, source.id, "missing");
  expect(bad).toMatchObject({ ok: false, error: "invalid_arguments" });
  expect(JSON.stringify(bad)).toContain("Work (team)");
  const rule = await inboxChange(f.db, { plugin, type: event.type, enabled: true, account: "Work", request_id: "route" });
  expect(rule).toMatchObject({ ok: true, value: { inbox: { account: "team", enabled: true } } });
});
