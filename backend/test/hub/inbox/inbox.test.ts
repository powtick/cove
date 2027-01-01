// The inbox on a running hub (docs/architecture/inbox.md): what comes in from a session's events, what the person does
// with it, and what survives a restart.
import { expect, test } from "bun:test";
import type { Event, EventEnvelope, Ext, Interaction, Item, JsonValue, Turn } from "@agent-bridge/protocol";

import type { HubApp } from "../../../src/hub/app.js";
import { PostgresAbpStore } from "../../../src/hub/db/abp-store/store.js";
import { concernsInbox } from "../../../src/hub/modules/inbox/fold.js";
import { relevant } from "../../../src/hub/notices/notice.js";
import { DEFAULT_MODULES, type HubModule, type InboxEntry, InboxEntrySchema, type OpName } from "../../../src/ops/index.js";
import { ids, now } from "../../contract/fixtures.js";
import { hubDatabaseTemplate } from "../../contract/hub-database.js";
import { useDatabaseTemplate } from "../../db/database.js";
import { runTestApp } from "../support/app.js";
import { FakeScheduler } from "../support/fakes.js";

const openDatabase = useDatabaseTemplate(hubDatabaseTemplate);
const session = ids.session;
const source = { decoder: "fixture", decoder_version: "1", channel: "transcript" };
const COVE = "_cove";
const by = (kind: string): Ext => ({ [COVE]: { from: { kind } } });

async function start(cleanup: AsyncDisposableStack) {
  const { db } = cleanup.use(await openDatabase());
  // The seed's own entry is about another session.
  await db.query("delete from inbox_entries");
  let time = Date.parse(now);
  let next = 0;
  let modules: readonly HubModule[] = DEFAULT_MODULES;
  const clock = { now: () => new Date(time) };
  const options = () => ({ clock, scheduler: new FakeScheduler(() => time), newId: () => `entry-${String(++next).padStart(4, "0")}`, modules });
  let app: HubApp = await runTestApp(db, options());
  cleanup.defer(() => app.close());
  const store = new PostgresAbpStore(db);
  let epoch = 1;
  let seq = 0;
  const at = () => clock.now().toISOString();

  /** The bridge's write: the event, and what the store makes of it. */
  async function append(event: Event, read = true) {
    if ("turn" in event && typeof event.turn === "object") await store.putTurn(session, epoch, event.turn as Turn);
    if ("item" in event) await store.putItem(session, epoch, event.item as Item);
    if ("interaction" in event) await store.putInteraction(session, epoch, event.interaction as Interaction);
    const env: EventEnvelope = { session, seq: ++seq, epoch, event };
    await store.appendEvent(session, env);
    time += 1000;
    if (!read) return;
    if (relevant(env)) app.pushTimeline.written(session);
    if (concernsInbox(env)) app.inboxTimeline?.written(session);
    await app.pushTimeline.idle();
    await app.inboxTimeline?.idle();
  }
  const card = (id: string, rev = 1, state = "pending", occurrence = "one") =>
    append({
      type: rev === 1 ? "interaction_opened" : "interaction_updated",
      interaction: {
        ...{ id, rev, state, occurrence, kind: "question", turn: "turn", title: "A question", prompt: "Which one?", options: [], questions: [], answerable: ["client"] },
        created_at: at(),
        source: { ...source, channel: "hook" },
      },
    });
  const turn = (id: string, status: string, ext: Ext | undefined, over: object = {}) =>
    append({
      type: status === "running" ? "turn_started" : "turn_updated",
      turn: { id, pos: seq + 1, initiator: { kind: "user" }, status, started_at: at(), ...(status !== "running" && { ended_at: at() }), ...(ext && { ext }), ...over },
    });
  const says = (id: string, body: Item["body"], ext?: Ext, read = true) =>
    append(
      {
        type: "item_added",
        item: { id, turn: id, pos: seq + 1, rev: 1, created_at: at(), final: true, fallback: "", source, body, actor: { kind: body.type === "user_message" ? "user" : "agent" }, ...(ext && { ext }) },
      },
      read,
    );
  const call = async (op: OpName, params: JsonValue = {}) => {
    const { outcome, effects } = await app.gateway.calls.call({ kind: "client", client: ids.ownerClient, device: ids.personalDevice }, op, params, {
      connection: { id: "window", isOpen: () => true },
    });
    await app.gateway.applyEffects(effects);
    return outcome;
  };
  async function list(): Promise<InboxEntry[]> {
    const outcome = await call("inbox/list");
    if (!outcome.ok) throw new Error(outcome.error);
    return InboxEntrySchema.array().parse((outcome.value as { items: unknown }).items);
  }
  const shown = async () => (await list()).map((entry) => `${entry.kind}:${entry.request}:${entry.state}`);
  const restart = async (on: readonly HubModule[] = modules) => {
    modules = on;
    await app.close();
    app = await runTestApp(db, options());
  };
  return {
    db,
    append,
    card,
    turn,
    says,
    call,
    list,
    shown,
    restart,
    at,
    newEpoch: async () => {
      await store.beginEpoch(session, ++epoch, "fixture");
      seq = 0;
    },
    get app() {
      return app;
    },
  };
}

test("requests, errors and ends come in, and go as they are dealt with", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  await hub.card("card");
  const [entry] = await hub.list();
  expect(entry).toMatchObject({ kind: "pending", state: "open", version: 1, session, request: "card", interaction_kind: "question", waits: true, preview: "Which one?", seen: false });
  expect(entry?.title).not.toBe("");
  expect(entry?.device).not.toBeUndefined();
  await hub.card("card", 2, "resolved");
  expect(await hub.shown()).toEqual([]);

  await hub.turn("mine", "completed", by("device"));
  await hub.says("mine", { type: "agent_message", text: "All green. More below." });
  expect(await hub.list()).toMatchObject([{ kind: "done", request: "mine", preview: "All green.", waits: false }]);
  // The next message to that session is the person's answer to it.
  await hub.says("next", { type: "user_message", text: "Now merge it", origin: "client" }, by("device"));
  expect(await hub.shown()).toEqual([]);

  await hub.turn("failing", "failed", by("agent"), { error: { name: "api", message: "Rate limited" } });
  expect(await hub.list()).toMatchObject([{ kind: "error", request: "failing", preview: "Rate limited" }]);
  await hub.turn("again", "running", by("agent"));
  expect(await hub.shown()).toEqual([]);
  // What another session asked for is that session's to read.
  await hub.turn("again", "completed", by("agent"));
  expect(await hub.shown()).toEqual([]);
});

test("a topic's main session is in it once it has something to say, woken by a background task too", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  await hub.db.query("insert into session_topics (id, name, main_session, created_at, updated_at) values ('topic', 'Payments', $1, $2, $2)", [session, now]);
  await hub.db.query("update sessions set topic_id = 'topic' where id = $1", [session]);
  const wake = { initiator: { kind: "system" }, wake: { kind: "shell", task: "build" } };
  await hub.turn("silent", "completed", undefined, wake);
  expect(await hub.shown()).toEqual([]);
  await hub.says("silent", { type: "agent_message", text: "The build is done." });
  expect(await hub.list()).toMatchObject([{ kind: "done", request: "silent", topic: "topic", preview: "The build is done." }]);
});

test("a question the agent did not stop for can be ticked off, one it waits for cannot", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  await hub.says("ask", { type: "agent_message", text: "By the way", delivery: "async", questions: [{ title: "Keep the old name?" }] });
  await hub.card("card");
  const [card, asked] = await hub.list();
  expect([card?.waits, asked?.waits, asked?.preview]).toEqual([true, false, "Keep the old name?"]);
  expect(await hub.call("inbox/done", { entry: card!.id, version: card!.version })).toMatchObject({ ok: false, error: "forbidden" });
  expect(await hub.call("inbox/done", { entry: asked!.id, version: asked!.version })).toMatchObject({ ok: true, value: { entry: { state: "done" } } });
  expect(await hub.shown()).toEqual(["pending:card:open"]);
  // An answer sent from anywhere takes it away as well.
  await hub.says("second", { type: "agent_message", text: "One more", delivery: "async", questions: [{ title: "And the logo?" }] });
  await hub.says("answer", { type: "user_message", text: "Yes", origin: "client" }, { ...by("device"), ["_cove_async"]: { reply_to: "second" } });
  expect(await hub.shown()).toEqual(["pending:card:open"]);
});

test("an answer retires only its own async question, also after restart or initial inbox fill", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  const question: Item["body"] = { type: "agent_message", text: "", delivery: "async", questions: [{ title: "Which colour?" }] };
  const answer: Item["body"] = { type: "user_message", text: "Blue", origin: "client" };
  await hub.says("one", question);
  await hub.says("two", question);
  await hub.says("reply", answer, { ...by("device"), ["_cove_async"]: { reply_to: "two" } });
  expect(await hub.shown()).toEqual(["pending:one:open"]);
  await hub.restart();
  expect(await hub.shown()).toEqual(["pending:one:open"]);
  await hub.says("ordinary", answer, by("device"));
  expect(await hub.shown()).toEqual([]);
  await hub.restart(DEFAULT_MODULES.filter((module) => module !== "inbox"));
  await hub.says("three", question);
  await hub.says("four", question);
  await hub.says("later-reply", answer, { ...by("device"), ["_cove_async"]: { reply_to: "four" } });
  await hub.restart(DEFAULT_MODULES);
  expect(await hub.shown()).toEqual(["pending:three:open"]);
});

test("an input queued between two questions settles only the earlier one, including on restart", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  const question: Item["body"] = { type: "agent_message", text: "", delivery: "async", questions: [{ title: "Which colour?" }] };
  await hub.says("earlier", question);
  const input = { id: "queued", kind: "prompt", state: "queued", rev: 1, parts: [{ type: "text", text: "Blue" }], created_at: hub.at(), updated_at: hub.at() };
  await hub.append({ type: "input_updated", input });
  await hub.says("later", question);
  await hub.append({ type: "input_updated", input: { ...input, rev: 2, updated_at: hub.at(), state: "sending" } });
  await hub.says("delivered", { type: "user_message", text: "Blue", origin: "client", delivery: "queued", input_id: input.id }, by("device"));
  expect(await hub.shown()).toEqual(["pending:later:open"]);
  await hub.append({ type: "input_updated", input: { ...input, rev: 3, updated_at: hub.at(), state: "delivered", item: "delivered" } });
  await hub.restart();
  expect(await hub.shown()).toEqual(["pending:later:open"]);
  // Reconstruct both from the same history on first enable.
  await hub.restart(DEFAULT_MODULES.filter((module) => module !== "inbox"));
  await hub.restart(DEFAULT_MODULES);
  expect(await hub.shown()).toEqual(["pending:later:open"]);
  await hub.says("ordinary", { type: "user_message", text: "Yes", origin: "client", input_id: "unmatched" }, by("device"));
  expect(await hub.shown()).toEqual([]);
});

test("a person's message clears the async question across pages and on upgrade, never the waiting card", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  const question: Item["body"] = { type: "agent_message", text: "", delivery: "async", questions: [{ title: "Which colour?" }] };
  await hub.says("ask", question);
  await hub.card("blocking");
  await hub.turn("next", "running", by("agent"));
  await hub.says("letter", { type: "user_message", text: "Checking", origin: "client" }, by("agent"));
  await hub.says("more", { type: "agent_message", text: "Continuing" });
  expect(await hub.shown()).toEqual(["pending:blocking:open", "pending:ask:open"]);
  await hub.says("typed", { type: "user_message", text: "Blue", origin: "client" }, by("device"));
  expect(await hub.shown()).toEqual(["pending:blocking:open"]);
  // A previous hub has already read the message without clearing this entry.
  await hub.db.query("update inbox_entries set state = 'later' where request_id = 'ask'");
  await hub.restart();
  expect(await hub.shown()).toEqual(["pending:blocking:open"]);
  await hub.restart(DEFAULT_MODULES.filter((module) => module !== "inbox"));
  await hub.says("terminal-ask", question);
  await hub.says("terminal-reply", { type: "user_message", text: "Red", origin: "terminal" });
  await hub.says("new", question);
  await hub.restart(DEFAULT_MODULES);
  expect(await hub.shown()).toEqual(["pending:new:open", "pending:blocking:open"]);
});

test("put off, ticked off and taken back; what changed meanwhile is never ticked off unseen", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  await hub.turn("first", "completed", by("device"));
  const [entry] = await hub.list();
  const { id, version } = entry!;
  expect(await hub.call("inbox/later", { entry: id, version })).toMatchObject({ ok: true, value: { entry: { state: "later", version: version + 1 } } });
  expect(await hub.shown()).toEqual(["done:first:later"]);
  // The same press from another device, on what it saw before.
  expect(await hub.call("inbox/done", { entry: id, version })).toMatchObject({ ok: false, error: "conflict", data: { current: { id, state: "later", version: version + 1 } } });
  await hub.turn("second", "completed", by("device"));
  expect(await hub.shown()).toEqual(["done:second:open"]);
  const [newer] = await hub.list();
  expect(newer?.id).toBe(id);
  expect(await hub.call("inbox/done", { entry: id, version: version + 1 })).toMatchObject({ ok: false, error: "conflict" });
  expect(await hub.call("inbox/done", { entry: id, version: newer!.version })).toMatchObject({ ok: true });
  expect(await hub.shown()).toEqual([]);
  expect(await hub.call("inbox/restore", { entry: id, version: newer!.version + 1 })).toMatchObject({ ok: true, value: { entry: { state: "open" } } });
  expect(await hub.shown()).toEqual(["done:second:open"]);

  // Dealt with, it is over: nothing brings it back.
  await hub.card("card");
  const card = (await hub.list()).find((e) => e.kind === "pending")!;
  await hub.card("card", 2, "resolved");
  expect(await hub.call("inbox/later", { entry: card.id, version: card.version + 1 })).toMatchObject({ ok: false, error: "conflict" });
  expect(await hub.call("inbox/done", { entry: "nobody", version: 1 })).toMatchObject({ ok: false, error: "not_found" });
});

test("what the person has in front of them is nothing new to them; what ended goes once they have seen it", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  await hub.call("presence/report", { active: true, foreground_sessions: [ids.secondSession, session] });
  await hub.turn("watched", "completed", by("device"));
  await hub.card("card");
  expect(await hub.shown()).toEqual(["pending:card:open"]);
  await hub.card("card", 2, "resolved");
  await hub.call("presence/report", { active: false });
  await hub.turn("away", "completed", by("device"));
  expect(await hub.list()).toMatchObject([{ request: "away", seen: false }]);
  await hub.call("session/mark_seen", { session, seen_at: hub.at() });
  expect(await hub.shown()).toEqual([]);
});

test("looking at a session takes only its end out of Unread: what waits, failed or was put off stays", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  const look = (...sessions: string[]) => hub.call("presence/report", { active: true, foreground_sessions: sessions });
  const mark = () => hub.call("session/mark_seen", { session, seen_at: new Date(Date.parse(hub.at()) - 1).toISOString() });
  await hub.turn("first", "completed", by("device"));
  const [end] = await hub.list();
  await hub.call("inbox/later", { entry: end!.id, version: end!.version });
  await hub.turn("broken", "failed", by("agent"), { error: { name: "api", message: "Rate limited" } });
  await hub.card("card");
  await look(session);
  await mark();
  expect(await hub.shown()).toEqual(["pending:card:open", "error:broken:open", "done:first:later"]);
  expect((await hub.list()).map((entry) => entry.seen)).toEqual([true, true, true]);

  // A newer end wakes it. Away, or with another session in front, it waits; a mark from before it does not reach it.
  await look(ids.secondSession);
  const ended = hub.at();
  await hub.turn("second", "completed", by("device"));
  await hub.call("session/mark_seen", { session, seen_at: new Date(Date.parse(ended) - 1).toISOString() });
  await hub.call("presence/report", { active: false, foreground_sessions: [session] });
  expect(await hub.shown()).toContain("done:second:open");
  await look(session);
  expect(await hub.shown()).toEqual(["pending:card:open", "error:broken:open"]);
  // Read, it is over: a second reading of the session does not bring it back, the next end does.
  await hub.call("presence/report", { active: false });
  await hub.newEpoch();
  await hub.turn("second", "completed", by("device"), { ended_at: ended });
  expect(await hub.shown()).not.toContain("done:second:open");
  await hub.turn("third", "completed", by("device"));
  expect(await hub.shown()).toContain("done:third:open");
});

test("a hub that starts clears ends that were seen before they left for it, closed sessions' too", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  await hub.turn("old", "completed", by("device"));
  await hub.db.query("update sessions set seen_at = $2, archived_at = $2 where id = $1", [session, hub.at()]);
  expect(await hub.shown()).toEqual(["done:old:open"]);
  await hub.restart();
  expect(await hub.shown()).toEqual([]);
});

test("a restart loses nothing and repeats nothing, a second reading of the session neither", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  await hub.card("card");
  await hub.turn("done", "completed", by("device"));
  const [end] = await hub.list();
  await hub.call("inbox/done", { entry: end!.id, version: end!.version });
  // Written while nobody read.
  await hub.append(
    { type: "turn_updated", turn: { id: "late", pos: 90, initiator: { kind: "user" }, status: "failed", started_at: hub.at(), ended_at: hub.at(), error: { name: "x", message: "Broken" } } },
    false,
  );
  await hub.restart();
  expect(await hub.shown()).toEqual(["error:late:open", "pending:card:open"]);
  await hub.newEpoch();
  await hub.append({ type: "turn_updated", turn: { id: "done", pos: 1, initiator: { kind: "user" }, status: "completed", started_at: now, ended_at: now, ext: by("device") } });
  expect(await hub.shown()).toEqual(["error:late:open", "pending:card:open"]);
});

test("it begins with what waits now, and history stays out", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  const others = DEFAULT_MODULES.filter((module) => module !== "inbox");
  await hub.restart(others);
  expect(await hub.call("inbox/list")).toMatchObject({ ok: false, error: "module_disabled" });
  await hub.turn("old", "completed", by("device"));
  await hub.card("answered");
  await hub.card("answered", 2, "resolved");
  await hub.card("waiting");
  await hub.says("asked", { type: "agent_message", text: "", delivery: "async", questions: [{ title: "Which colour?" }] });
  await hub.says("settled", { type: "agent_message", text: "", delivery: "async", questions: [{ title: "Which font?" }] });
  await hub.says("reply", { type: "user_message", text: "Any", origin: "client" }, { ["_cove_async"]: { reply_to: "settled" } });

  await hub.restart([...others, "inbox"]);
  expect((await hub.list()).map((entry) => entry.request).sort()).toEqual(["asked", "waiting"]);
  // The bridge reads the whole session again: its past is no news.
  await hub.newEpoch();
  await hub.append({ type: "turn_updated", turn: { id: "old", pos: 1, initiator: { kind: "user" }, status: "completed", started_at: now, ended_at: now, ext: by("device") } });
  expect((await hub.list()).map((entry) => entry.kind)).toEqual(["pending", "pending"]);
  await hub.turn("new", "completed", by("device"));
  expect((await hub.list())[0]).toMatchObject({ kind: "done", request: "new" });
});

test("notifications off or the inbox off: the other goes on", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  await hub.restart(DEFAULT_MODULES.filter((module) => module !== "push"));
  await hub.card("quiet");
  expect(await hub.shown()).toEqual(["pending:quiet:open"]);
  await hub.restart(DEFAULT_MODULES.filter((module) => module !== "inbox"));
  await hub.card("loud");
  expect((await hub.db.query("select request_id from notifications where session_id = $1", [session])).rows).toEqual([{ request_id: "loud" }]);
});

test("a run tells its end once; a late answer fills it in without bringing it back", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  const run = { task: ids.task, run: "run", ok: true, at: now };
  await hub.app.inbox?.taskRun(run);
  await hub.app.inbox?.taskRun({ ...run, preview: "42 passed" });
  const [entry] = await hub.list();
  expect(entry).toMatchObject({ kind: "done", task: ids.task, request: "run", preview: "42 passed", title: "Existing fixture task" });
  await hub.call("inbox/done", { entry: entry!.id, version: entry!.version });
  await hub.app.inbox?.taskRun({ ...run, preview: "43 passed" });
  expect(await hub.shown()).toEqual([]);
  await hub.app.inbox?.taskRun({ ...run, run: "broken", ok: false, reason: "command_failed", preview: "2 failed" });
  expect(await hub.list()).toMatchObject([{ kind: "error", reason: "command_failed", waits: false }]);
});

test("the list is paged, newest first", async () => {
  await using cleanup = new AsyncDisposableStack();
  const hub = await start(cleanup);
  for (const id of ["a", "b", "c"]) await hub.card(id);
  const first = await hub.call("inbox/list", { limit: 2 });
  if (!first.ok) throw new Error(first.error);
  const page = first.value as { items: InboxEntry[]; next: string };
  expect(page.items.map((entry) => entry.request)).toEqual(["c", "b"]);
  expect(await hub.call("inbox/list", { limit: 2, after: page.next })).toMatchObject({ ok: true, value: { items: [{ request: "a" }] } });
  expect(await hub.call("inbox/list", { after: "nonsense" })).toMatchObject({ ok: false, error: "invalid_params" });
});
