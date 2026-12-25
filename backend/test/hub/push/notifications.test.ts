import { expect, test } from "bun:test";
import type { Event, EventEnvelope, Interaction, JsonValue, KnownEvent, SessionState } from "@agent-bridge/protocol";
import type { HubApp } from "../../../src/hub/app.js";
import { PostgresAbpStore } from "../../../src/hub/db/abp-store/store.js";
import { JobRunner } from "../../../src/hub/jobs/runner.js";
import { inputRequest, notificationIdentity } from "../../../src/hub/modules/push/identity.js";
import { pushJobHandlers } from "../../../src/hub/modules/push/jobs.js";
import { noticeOf, relevant } from "../../../src/hub/modules/push/policy.js";
import { replyTurn } from "../../../src/hub/sessions/reply.js";
import { COVE_EXT } from "../../../src/hub/stamp.js";
import * as ops from "../../../src/ops/index.js";
import { type OpName, PostedSchema, PushBodySchema } from "../../../src/ops/index.js";
import { type ApnsDelivery, type ApnsRegistration, ApnsRejected, type ApnsResult } from "../../../src/platform/apns.js";
import { JOB_RETRY_FIRST_MS, PUSH_ESCALATE_MS } from "../../../src/shared/constants.js";
import { agent, defaults, ids, now } from "../../contract/fixtures.js";
import { hubDatabaseTemplate } from "../../contract/hub-database.js";
import { clientSecret } from "../../contract/hub-fixture.js";
import { useDatabaseTemplate } from "../../db/database.js";
import { runTestApp } from "../support/app.js";
import { FakeScheduler } from "../support/fakes.js";

const openDatabase = useDatabaseTemplate(hubDatabaseTemplate);
const session = ids.session;
const registration = { token: "deadbeef", environment: "sandbox", public_key: "NYBy1jZYgNGu6jKa35EhODhR7SGijjt16WXQ0s0WYlQ=", key_id: "test" };
function card(id: string, rev = 1, state = "pending", occurrence = "one"): KnownEvent {
  const interaction: Interaction = {
    id,
    rev,
    state,
    occurrence,
    kind: "question",
    turn: "turn",
    title: "A question",
    prompt: "Choose one",
    options: [],
    questions: [{ id: "q", mode: "single", text: "Choose one", options: [{ id: "y", label: "Yes" }] }],
    answerable: ["client"],
    created_at: now,
    source: { decoder: "fixture", decoder_version: "1", channel: "hook" },
  };
  return rev === 1 ? { type: "interaction_opened", interaction } : { type: "interaction_updated", interaction };
}
function turn(id: string, status: string): Event {
  return {
    type: "turn_updated",
    turn: { id, pos: 1, initiator: { kind: "user" }, status, started_at: now, ended_at: now, ...(status === "failed" && { error: { name: "failed", message: "Task failed" } }) },
  };
}

async function fixture(cleanup: AsyncDisposableStack) {
  const { db } = cleanup.use(await openDatabase());
  let time = Date.parse(now);
  let next = 0;
  const clock = { now: () => new Date(time) };
  const scheduler = new FakeScheduler(() => time);
  const sent: ApnsDelivery[] = [];
  let answer: (r: ApnsRegistration, d: ApnsDelivery) => Promise<ApnsResult> = async () => ({ invalid: false });
  const errors: string[] = [];
  let worker: JobRunner | undefined;
  const options = {
    clock,
    scheduler,
    newId: () => `push-id-${++next}`,
    wakeJobs: () => worker?.wake(),
    mobilePush: {
      send: (r: ApnsRegistration, d: ApnsDelivery) => {
        sent.push(d);
        return answer(r, d);
      },
    },
  };
  let app = await runTestApp(db, options);
  const makeRunner = (a: HubApp) =>
    new JobRunner({
      db,
      clock,
      scheduler,
      handlers: a.push ? pushJobHandlers(a.push) : {},
      onError: (task) => {
        errors.push(task);
      },
    });
  worker = makeRunner(app);
  const stop = async () => {
    await worker?.stop();
    await app.close();
  };
  cleanup.defer(stop);
  const store = new PostgresAbpStore(db);
  let seq = 0;
  let epoch = 1;
  async function append(event: Event, wake = true) {
    const env: EventEnvelope = { session, seq: ++seq, epoch, event };
    await store.appendEvent(session, env);
    if (wake && relevant(env)) {
      app.pushTimeline.written(session);
      await app.pushTimeline.idle();
      await idle();
    }
  }
  async function idle() {
    await worker?.idle();
  }
  const call = (client: string, op: OpName, params: JsonValue = {}) =>
    app.gateway.calls.call({ kind: "client", client, device: ids.personalDevice }, op, params, { connection: { id: client, isOpen: () => true } });
  async function http(path: string, actor: "owner" | "phone" | "owner_second" = "owner", body?: object) {
    const r = await app.http.handle(
      new Request("https://hub.test" + path, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${clientSecret(actor)}` }, ...(body && { body: JSON.stringify(body) }) }),
      "local",
    );
    if (r.kind !== "response") throw new Error("expected response");
    return r.response;
  }
  async function stream(actor: "owner" | "owner_second" = "owner") {
    const r = await http("/notify", actor);
    expect(r.status).toBe(200);
    const reader = r.body!.getReader();
    cleanup.defer(() => reader.cancel());
    return async () => {
      const { value } = await reader.read();
      const data = new TextDecoder().decode(value);
      const lines = data.split("\n");
      return { event: lines[0]?.slice(7), data: JSON.parse(lines[1]!.slice(6)) };
    };
  }
  return {
    db,
    errors,
    sent,
    call,
    http,
    stream,
    append,
    register: async () => expect((await call(ids.phoneClient, "push/register", registration)).outcome).toMatchObject({ ok: true }),
    advance: async (ms: number) => {
      time += ms;
      scheduler.runDue();
      await idle();
    },
    setAnswer: (fn: typeof answer) => {
      answer = fn;
    },
    newEpoch: async () => {
      await store.beginEpoch(session, ++epoch, "fixture");
      seq = 0;
    },
    restart: async (enabled = true) => {
      await stop();
      app = await runTestApp(db, enabled ? options : { ...options, modules: [] });
      worker = makeRunner(app);
      worker.wake();
      await idle();
    },
    get app() {
      return app;
    },
  };
}

test("notification answers have no HTTP route", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  const response = await f.http("/actions/respond", "phone", {});
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ error: { name: "not_found" } });
  expect(ops.CLIENT_ROUTES).not.toHaveProperty("POST /actions/respond");
});

test("desktop live, reconnect and iOS carry the card kind and session agent without answer options", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  const desktop = await f.stream();
  await desktop();
  await f.append(card("metadata"));
  const expected = { agent, interaction_kind: "question", preview: "Choose one" };
  expect(PostedSchema.parse((await desktop()).data)).toMatchObject(expected);
  expect(PushBodySchema.parse(f.sent[0]?.body)).toMatchObject(expected);
  expect(f.sent[0]?.body).not.toHaveProperty("question");
  await f.restart();
  expect((await (await f.stream())()).data.items).toMatchObject([expected]);
});

function confirmation(kind: "dialog" | "form", title: string, prompt: string): Interaction {
  return {
    id: "trust",
    occurrence: "one",
    rev: 1,
    kind,
    state: "pending",
    turn: "start",
    title,
    prompt,
    options: kind === "dialog" ? [{ id: "yes", kind: "allow_session", label: "Yes" }] : [],
    answerable: ["client"],
    created_at: now,
    source: { decoder: "fixture", decoder_version: "1", channel: "screen" },
  };
}

test("form and dialog notifications prefer the title, then the prompt, and omit an empty preview", () => {
  for (const kind of ["form", "dialog"] as const) {
    const summary = (title: string, prompt: string) => {
      const event = { type: "interaction_opened" as const, interaction: confirmation(kind, title, prompt) };
      return noticeOf("domain", { session, seq: 1, epoch: 1, event }, notificationIdentity, inputRequest);
    };
    expect(summary("form asks for input", "Please enter your details")).toMatchObject({ interaction_kind: kind, preview: "form asks for input" });
    expect(summary("  ", "Please enter your details")).toMatchObject({ interaction_kind: kind, preview: "Please enter your details" });
    expect(summary("", "  ")).toMatchObject({ interaction_kind: kind, preview: undefined });
  }
});

test("dialog alerts show the prompt until the title arrives, update silently and withdraw on both clients", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  const desktop = await f.stream();
  await desktop();
  const dialog = confirmation("dialog", "", "Review the directory before proceeding.");
  await f.append({ type: "interaction_opened", interaction: dialog });
  const target = { kind: "pending", request: dialog.id, occurrence: dialog.occurrence };
  const details = { agent, interaction_kind: "dialog" };
  expect(f.sent[0]?.message).toMatchObject({ ...target, action: "posted" });
  const body = PushBodySchema.parse(f.sent[0]?.body);
  expect(body).toMatchObject({ ...details, preview: dialog.prompt });
  const first = PostedSchema.parse((await desktop()).data);
  expect(first).toMatchObject({ ...target, ...details, interaction: dialog.id, sound: true, preview: dialog.prompt });

  const titled = { ...dialog, rev: 2, title: "Trust this directory?" };
  await f.append({ type: "interaction_updated", interaction: titled });
  const update = { ...details, preview: titled.title };
  expect(f.sent[1]).toMatchObject({ message: { id: first.id, action: "updated" }, body: update });
  expect(await desktop()).toMatchObject({ event: "posted", data: { ...update, id: first.id, sound: false } });
  await f.restart();
  const reconnected = await f.stream();
  expect((await reconnected()).data.items).toMatchObject([{ ...update, id: first.id }]);
  await f.append({ type: "interaction_updated", interaction: { ...titled, rev: 3, state: "resolved" } });
  expect(f.sent[2]?.message).toMatchObject({ action: "withdrawn", id: first.id });
  expect(await reconnected()).toEqual({ event: "withdrawn", data: { ids: [first.id] } });
  expect(f.errors).toEqual([]);
});

test("completed notices use the first sentence of that turn's final reply across recovery", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  const store = new PostgresAbpStore(f.db);
  const item = {
    id: "reply",
    turn: "finished",
    pos: 1,
    rev: 1,
    actor: { kind: "agent" },
    created_at: now,
    final: true,
    fallback: "",
    source: { decoder: "fixture", decoder_version: "1", channel: "transcript" },
  };
  await store.putItem(session, 1, { ...item, body: { type: "agent_message", text: "Done. Another sentence." } });
  await store.putItem(session, 1, { ...item, id: "hidden", pos: 2, hidden: true, body: { type: "agent_message", text: "hidden" } });
  await store.putItem(session, 1, { ...item, id: "progress", pos: 3, body: { type: "agent_message", phase: "commentary", text: "Working" } });
  await store.putItem(session, 1, { ...item, id: "child", pos: 4, parent: "tool", actor: { kind: "subagent", id: "child" }, body: { type: "agent_message", text: "Private child reply" } });
  const asyncMessage = { ...item, id: "async", pos: 5, body: { type: "agent_message" as const, delivery: "async", text: "Pending question" } };
  await store.putItem(session, 1, asyncMessage);
  expect(replyTurn({ session, epoch: 1, seq: 1, event: { type: "item_added", item: asyncMessage } })).toBeUndefined();
  await f.append(turn("finished", "completed"), false);
  await f.append(turn("no-reply", "completed"), false);
  await f.restart();
  const snapshot = (await (await f.stream())()).data.items;
  expect(snapshot).toContainEqual(expect.objectContaining({ request: "finished", agent, preview: "Done." }));
  expect(f.sent.find((d) => d.message.request === "finished")?.body).toMatchObject({ preview: "Done.", agent });
  expect(f.sent.find((d) => d.message.request === "no-reply")?.body.preview).toBeUndefined();
  const late = { ...item, id: "late", turn: "no-reply", body: { type: "agent_message", text: "\u540e\u6765\u5230\u4e86\u3002\u4e0b\u4e00\u53e5\u3002" } };
  await store.putItem(session, 1, late);
  await f.append({ type: "item_added", item: late });
  expect((await (await f.stream())()).data.items).toContainEqual(expect.objectContaining({ request: "no-reply", preview: "\u540e\u6765\u5230\u4e86\u3002" }));
  const updates = f.sent.filter((delivery) => delivery.message.request === "no-reply");
  expect(updates.map((delivery) => delivery.message.action)).toEqual(["posted", "updated"]);
  expect(updates.at(-1)?.body.preview).toBe("\u540e\u6765\u5230\u4e86\u3002");
});

test("desktop presence needs its own live stream and combines with window presence", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  const report = (active: boolean, actor: "owner" | "phone" | "owner_second" = "owner") => f.http("/presence", actor, { active });
  await f.register();
  expect((await report(true)).status).toBe(403);
  const first = await f.http("/notify");
  expect((await report(true, "phone")).status).toBe(403);
  expect((await report(true, "owner_second")).status).toBe(403);
  expect((await f.http("/presence", "owner", { active: "yes" })).status).toBe(400);
  expect((await report(true)).status).toBe(204);
  await f.call(ids.ownerClient, "presence/report", { active: false });
  await f.append(card("main-only"));
  expect(f.sent).toHaveLength(0);
  const next = await f.http("/notify");
  expect((await report(true)).status).toBe(204);
  await first.body!.cancel();
  await f.append(card("reconnected"));
  expect(f.sent).toHaveLength(0);
  await f.call(ids.ownerClient, "presence/report", { active: true });
  expect((await report(false)).status).toBe(204);
  await f.append(card("window-only"));
  expect(f.sent).toHaveLength(0);
  expect((await report(true)).status).toBe(204);
  await next.body!.cancel();
  await f.call(ids.ownerClient, "presence/report", { active: false });
  expect((await report(true)).status).toBe(403);
  await f.append(card("nobody"));
  expect(f.sent.map((d) => d.message.request)).toEqual(["nobody"]);
  await f.restart(false);
  expect(await (await report(true)).json()).toMatchObject({ error: { name: "module_disabled", module: "push" } });
});

test("heartbeat comments keep an idle notify reader alive at the advertised interval", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  expect(ops.NOTIFY_HEARTBEAT_MS).toBeGreaterThan(0);
  const stream = (await f.http("/notify")).body!.getReader();
  expect(new TextDecoder().decode((await stream.read()).value)).toStartWith("event: sync");
  for (let i = 0; i < 2; i++) {
    await f.advance(ops.NOTIFY_HEARTBEAT_MS);
    expect(new TextDecoder().decode((await stream.read()).value)).toMatch(/^:.*\n\n$/);
  }
  await stream.cancel();
});

test("the ops defaults publish the hub presence and stream intervals", () => {
  expect(ops.PUSH_ESCALATE_MS).toBe(PUSH_ESCALATE_MS);
  expect(ops.PRESENCE_REPORT_INTERVAL_MS).toBeGreaterThan(0);
  expect(ops.SHARED_CONSTANTS).toMatchObject({ push_escalate_ms: PUSH_ESCALATE_MS, presence_report_interval_ms: ops.PRESENCE_REPORT_INTERVAL_MS, notify_heartbeat_ms: ops.NOTIFY_HEARTBEAT_MS });
});

test("desktop first, deadline survives restart, later activity delays escalation, answering cancels it", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  const desktop = await f.stream();
  expect(await desktop()).toEqual({ event: "sync", data: { items: [] } });
  await f.call(ids.ownerClient, "presence/report", { active: true });
  await f.append(card("first"));
  expect((await desktop()).data).toMatchObject({ kind: "pending", interaction: "first", sound: true });
  expect(f.sent).toHaveLength(0);
  const elsewhere = await f.stream("owner_second");
  expect((await elsewhere()).data.items).toEqual([]);
  await f.advance(PUSH_ESCALATE_MS - 1);
  await f.call(ids.ownerClient, "presence/report", { active: true });
  await f.restart();
  await f.advance(1);
  expect(f.sent).toHaveLength(0);
  await f.advance(PUSH_ESCALATE_MS - 2);
  expect(f.sent).toHaveLength(0);
  await f.advance(1);
  expect(f.sent.map((d) => d.message)).toMatchObject([{ action: "posted", request: "first" }]);
  await f.call(ids.ownerClient, "presence/report", { active: true });
  await f.append(card("next"));
  await f.append(card("next", 2, "resolved"));
  await f.restart();
  await f.advance(PUSH_ESCALATE_MS);
  expect(f.sent).toHaveLength(1);
  expect((await f.db.query("select id from jobs where kind='push_escalate'")).count).toBe(0);
});

test("new occurrences silently replace a card; replay, withdrawal and reconnect survive hub restarts", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  const desktop = await f.stream();
  await desktop();
  await f.append(card("card"));
  const initial = (await desktop()).data;
  expect(f.sent[0]?.message.id).toBe(initial.id);
  await f.append(card("card", 2, "pending", "two"), false);
  await f.restart(); // ABP committed the new occurrence just before the crash.
  const replace = f.sent[1];
  expect(replace?.message).toMatchObject({ action: "updated", previous_id: initial.id, occurrence: "two" });
  const reconnected = await f.stream();
  const snapshot = (await reconnected()).data.items;
  expect(snapshot).toMatchObject([{ id: replace!.message.id, previous_id: initial.id, sound: false }]);
  await f.newEpoch();
  await f.append(card("card"));
  await f.append(card("card", 2, "pending", "two"));
  await f.append(card("card", 4, "pending", "one"));
  expect(f.sent).toHaveLength(2);
  await f.append(card("card", 3, "resolved", "two"));
  expect(await reconnected()).toEqual({ event: "withdrawn", data: { ids: [replace!.message.id] } });
  expect(f.sent[2]?.message).toMatchObject({ action: "withdrawn", id: replace!.message.id, previous_id: initial.id });
  await f.restart();
  await f.newEpoch();
  await f.append(card("card"));
  expect(f.sent).toHaveLength(3);
  expect((await (await f.stream())()).data.items).toEqual([]);
});

test("per-client category and sound preferences, global foreground suppression and phone presence", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  expect((await f.call(ids.phoneClient, "client/notify_prefs")).outcome).toMatchObject({ value: { prefs: defaults } });
  const prefs = { ...defaults, pending: false, sound: false };
  expect((await f.call(ids.phoneClient, "client/set_notify_prefs", { prefs })).outcome).toMatchObject({ value: { prefs } });
  expect((await f.call(ids.phoneClient, "client/notify_prefs")).outcome).toMatchObject({ value: { prefs } });
  expect((await f.call(ids.ownerClient, "client/notify_prefs")).outcome).toMatchObject({ value: { prefs: defaults } });
  await f.call(ids.ownerClient, "client/set_notify_prefs", { prefs: { ...defaults, done: false, error: false } });
  const desktop = await f.stream();
  await desktop();
  await f.append(turn("completed", "completed"));
  await f.append(turn("failed", "failed"));
  await f.append(turn("working", "running"));
  await f.append(card("question"));
  expect((await desktop()).data).toMatchObject({ kind: "pending", sound: true });
  expect(f.sent.map((d) => [d.message.kind, d.sound])).toEqual([
    ["done", false],
    ["error", false],
  ]);
  await f.call(ids.ownerClient, "presence/report", { active: true, foreground_session: session });
  await f.advance(0);
  expect(f.sent.slice(2).map((d) => d.message.action)).toEqual(["withdrawn", "withdrawn"]);
  const count = f.sent.length;
  await f.append(turn("hidden", "completed"));
  expect(f.sent).toHaveLength(count);
  await f.call(ids.ownerClient, "presence/report", { active: false });
  await f.call(ids.phoneClient, "presence/report", { active: true });
  await f.append(turn("phone", "failed"));
  expect(f.sent.at(-1)?.message.request).toBe("phone");
  expect((await (await f.stream("owner_second"))()).data.items).toEqual([]);
});

test("turning off pending alerts withdraws an existing desktop notification and clears it from the next sync", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  const desktop = await f.stream();
  expect(await desktop()).toEqual({ event: "sync", data: { items: [] } });
  await f.append(card("question"));
  const posted = await desktop();
  expect(posted).toMatchObject({ event: "posted", data: { kind: "pending", id: expect.any(String) } });

  const prefs = { ...defaults, pending: false };
  expect((await f.call(ids.ownerClient, "client/set_notify_prefs", { prefs })).outcome).toEqual({ ok: true, value: { prefs } });
  expect(await desktop()).toEqual({ event: "withdrawn", data: { ids: [posted.data.id] } });
  expect(await (await f.stream())()).toEqual({ event: "sync", data: { items: [] } });
  expect((await (await f.stream("owner_second"))()).data.items).toMatchObject([{ id: posted.data.id }]);
});

test("registration belongs to the iOS caller; an invalidation races a rotation and logout removes the registration", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  expect((await f.call(ids.ownerClient, "push/register", registration)).outcome).toMatchObject({ error: "forbidden" });
  expect((await f.call(ids.phoneClient, "push/register", { ...registration, public_key: Buffer.alloc(32).toString("base64") })).outcome).toMatchObject({ error: "invalid_params" });
  await f.register();
  expect((await f.call(ids.ownerClient, "push/unregister")).outcome).toEqual({ ok: false, error: "forbidden" });
  f.setAnswer(async () => {
    await f.call(ids.phoneClient, "push/register", { ...registration, token: "1234" });
    return { invalid: true };
  });
  await f.append(card("old"));
  expect((await f.db.query("select client_id from push_registrations")).count).toBe(1);
  f.setAnswer(async () => ({ invalid: true }));
  await f.append(card("new"));
  expect((await f.db.query("select client_id from push_registrations")).count).toBe(0);
  await f.register();
  expect((await f.call(ids.phoneClient, "push/unregister")).outcome.ok).toBe(true);
  await f.register();
  expect((await f.http("/auth/logout", "phone", {})).status).toBe(204);
  expect((await f.db.query("select client_id from push_registrations")).count).toBe(0);
  expect((await f.http("/notify", "phone")).status).toBe(401);
});

test("disabled push gates both HTTP routes, cancels delayed sends and consumes events without replaying them on re-enable", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  expect((await f.http("/notify", "phone")).status).toBe(403);
  await f.call(ids.ownerClient, "presence/report", { active: true });
  await f.append(card("before"));
  await f.restart(false);
  for (const response of [await f.http("/notify"), await f.http("/presence", "owner", { active: true })]) {
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { name: "module_disabled", module: "push" } });
  }
  for (const [op, params] of [
    ["client/notify_prefs", {}],
    ["client/set_notify_prefs", { prefs: defaults }],
  ] as const) {
    expect((await f.call(ids.ownerClient, op, params)).outcome).toMatchObject({ error: "module_disabled", data: { module: "push" } });
  }
  await f.append(card("off"));
  await f.restart();
  await f.advance(PUSH_ESCALATE_MS);
  await f.newEpoch();
  await f.append(card("before"));
  await f.append(card("off"));
  expect((await (await f.stream())()).data.items).toEqual([]);
  expect(f.sent).toHaveLength(0);
  await f.append(card("after"));
  expect(f.sent.map((d) => d.message.request)).toEqual(["after"]);
});

test("withdrawn content expires; replay still suppresses it and a different genuinely old request can be delivered", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  await f.append(card("retired"));
  await f.append(card("retired", 2, "resolved"));
  await f.advance(8 * 24 * 60 * 60 * 1000);
  await f.app.push?.cleanup();
  expect((await f.db.query("select key from notifications")).count).toBe(0);
  await f.restart();
  await f.newEpoch();
  await f.append(card("retired"));
  await f.append(card("previously-unseen"));
  expect(f.sent.map((d) => [d.message.request, d.message.action])).toEqual([
    ["retired", "posted"],
    ["retired", "withdrawn"],
    ["previously-unseen", "posted"],
  ]);
});

test("ambiguous APNs retries reconcile silently; a definite rejection permits another alert", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  f.setAnswer(async () => {
    throw new Error("transport_closed");
  });
  await f.append(card("uncertain"));
  f.setAnswer(async () => ({ invalid: false }));
  await f.restart();
  await f.advance(JOB_RETRY_FIRST_MS);
  expect(f.sent.map((d) => d.message.action)).toEqual(["posted", "updated"]);
  expect(f.sent[1]?.message.previous_id).toBe(f.sent[0]?.message.id);
  f.setAnswer(async () => {
    throw new ApnsRejected();
  });
  await f.append(card("rejected"));
  f.setAnswer(async () => ({ invalid: false }));
  await f.advance(JOB_RETRY_FIRST_MS);
  expect(f.sent.slice(2).map((d) => d.message.action)).toEqual(["posted", "posted"]);
  expect(f.errors).toEqual(["job push_send", "job push_send"]);
});

test("routing uses the supplied request and occurrence identities", () => {
  const env = { session, seq: 1, epoch: 1, event: card("approval") };
  expect(
    noticeOf(
      "domain",
      env,
      (location, kind) => {
        expect(location).toEqual({ domain: "domain", session, request: "approval", occurrence: "one" });
        expect(kind).toBe("pending");
        return { key: "request-key", id: "occurrence-id" };
      },
      inputRequest,
    ),
  ).toMatchObject({ key: "request-key", id: "occurrence-id" });
});

test("push routing reads only the payloads handled by each event path", () => {
  const envelope = { session, seq: 1, epoch: 1 };
  const item = {
    type: "item_added" as const,
    get item(): never {
      throw new Error("noticeOf read an item");
    },
  };
  const turn = {
    type: "turn_updated" as const,
    get turn(): never {
      throw new Error("replyTurn read a turn");
    },
  };
  expect(noticeOf("domain", { ...envelope, event: item }, notificationIdentity, inputRequest)).toBeUndefined();
  expect(replyTurn({ ...envelope, event: turn })).toBeUndefined();
});

const running: SessionState = {
  presence: "live",
  activity: "idle",
  since: now,
  fresh: true,
  subagents: [
    { id: "outer", depth: 1, status: "running" },
    { id: "middle", parent: "outer", depth: 2, status: "running" },
    { id: "inner", parent: "middle", depth: 3, status: "running", name: "Inspector" },
  ],
};

function background(state: SessionState): Event {
  return { type: "session_updated", patch: { state } };
}

function childCard(kind: string, child = true): Event {
  const base = card("card-" + kind);
  if (base.type !== "interaction_opened") throw new Error("missing test card");
  return { type: "interaction_opened", interaction: { ...base.interaction, kind, ...(child && { subagent: { id: "inner" } }) } };
}

test("failed tools and background tasks never post an error, including on replay or a background wake", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  const desktop = await f.stream();
  await desktop();
  const failed = background({
    ...running,
    subagents: running.subagents!.map((a) => (a.id === "inner" ? { ...a, status: "failed", ended_at: now } : a)),
    background: {
      incomplete: true,
      ended: [
        { id: "inner", kind: "subagent", parent: "middle", status: "failed", ended_at: now },
        { id: "shell", kind: "shell", parent: "inner", status: "completed", exit_code: 1, command: "bun test" },
        { id: "schedule", kind: "schedule", status: "failed", prompt: "daily\nmore" },
        { id: "monitor", kind: "monitor", status: "failed", label: "service\0" },
        { id: "stopped", kind: "shell", status: "cancelled", exit_code: 143 },
        { id: "success", kind: "shell", status: "completed", exit_code: 0 },
        { id: "delivered", kind: "schedule", status: "completed" },
      ],
    },
  });
  await f.append(failed);
  expect(f.errors).toEqual([]);
  await f.append(failed);
  for (const status of ["completed", "failed"]) {
    await f.append({ type: "turn_updated", turn: { id: `wake-${status}`, pos: 3, initiator: { kind: "system" }, wake: { kind: "monitor", task: "monitor" }, status, started_at: now } });
  }
  await f.newEpoch();
  await f.append(failed, false);
  await f.restart();
  expect(f.sent).toEqual([]);
  expect((await (await f.stream())()).data.items).toEqual([]);
  await f.append(turn("primary", "failed"));
  await f.append(turn("primary", "failed"));
  await f.append(failed);
  expect(f.sent).toHaveLength(1);
  expect(f.sent[0]?.message).toMatchObject({ kind: "error", request: "primary" });
  expect((await (await f.stream())()).data.items).toMatchObject([{ kind: "error", request: "primary" }]);
  expect(f.errors).toEqual([]);
});

test("incomplete ancestry omits the root agent for pending cards", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  const desktop = await f.stream();
  await desktop();
  await f.append(background({ ...running, subagents: [{ id: "inner", depth: 2, parent: "missing", status: "running" }] }));
  await f.append(childCard("question"));
  const expected = [{ task: "inner", kind: "subagent" }];
  expect(f.sent.map((delivery) => delivery.body.background)).toStrictEqual(expected);
  for (const target of expected) expect((await desktop()).data.background).toStrictEqual(target);
  expect(f.errors).toEqual([]);
});

test("nested card targets survive a page boundary and restart; uncertain permissions stay in the conversation", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  await f.append({ type: "session_updated", patch: { state: running, capabilities: { "interaction.permission@1": { subagent_source: "screen_only" } } } });
  await f.restart();
  await f.append(childCard("permission", false));
  expect(f.sent).toEqual([]);
  for (const kind of ["permission", "question", "form", "plan_approval", "dialog"]) {
    await f.append(childCard(kind));
    expect(f.sent.at(-1)).toMatchObject({
      message: { kind: "pending", request: `card-${kind}`, occurrence: "one" },
      body: { interaction_kind: kind, background: { task: "inner", kind: "subagent", root_agent: "outer" } },
    });
  }
  expect(f.sent).toHaveLength(5);
  expect(f.errors).toEqual([]);
});

function delivery(id: string, state: string, rev = 1, author = "device"): KnownEvent {
  return {
    type: "input_updated",
    input: {
      id,
      state,
      kind: "prompt",
      rev,
      parts: [{ type: "text", text: "private prompt" }],
      created_at: now,
      updated_at: now,
      ext: { [COVE_EXT]: { from: { kind: author } } },
      ...(state === "failed" && { retryable: true, error: { name: "unavailable", message: "No available route" } }),
    },
  };
}

test("only confirmed, undelivered user inputs generate an error once and a retry withdraws it", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  const desktop = await f.stream();
  await desktop();
  for (const state of ["queued", "sending", "unknown", "cancelled", "delivered"]) await f.append(delivery(state, state));
  await f.append(delivery("peer", "failed", 1, "agent"));
  await f.append(delivery("job", "failed", 1, "task"));
  await f.append(delivery("recovered", "failed", 2), false);
  await f.append(delivery("recovered", "delivered", 3));
  await f.append(delivery("first", "sending"));
  expect(f.sent).toEqual([]);
  await f.append(delivery("first", "failed", 2));
  await f.append(delivery("first", "failed", 2));
  expect(f.sent).toHaveLength(1);
  expect(f.sent[0]?.message.kind).toBe("error");
  expect(f.sent[0]?.body.preview).toBe("No available route");
  const posted = PostedSchema.parse((await desktop()).data);
  expect(posted).toMatchObject({ kind: "error", preview: "No available route" });
  expect(f.sent[0]?.message.id).toBe(posted.id);
  await f.append(delivery("first", "sending", 3));
  expect((await desktop()).data.ids).toEqual([posted.id]);
  await f.append(delivery("first", "delivered", 4));
  await f.newEpoch();
  await f.append(delivery("first", "failed", 2), false);
  await f.restart();
  expect(f.sent.filter((s) => s.message.action === "posted")).toHaveLength(1);
  expect((await (await f.stream())()).data.items).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("only terminal turn errors qualify, independent of message wording", () => {
  const notice = (patch: object) =>
    noticeOf(
      "domain",
      { session, seq: 1, epoch: 1, event: { type: "turn_updated", turn: { id: "a", pos: 1, initiator: { kind: "user" }, started_at: now, status: "running", ...patch } } },
      notificationIdentity,
      inputRequest,
    );
  const error = { name: "provider", message: "Provider rejected the request" };
  expect(notice({ status: "failed", error })).toMatchObject({ kind: "error", preview: error.message });
  expect(notice({ status: "failed" })?.kind).toBe("error");
  expect(notice({ status: "interrupted", stop_reason: "error", error })?.kind).toBe("error");
  expect(notice({ status: "interrupted", stop_reason: "cancelled" })).toBeUndefined();
  expect(notice({ status: "interrupted" })).toBeUndefined();
  expect(notice({ status: "running", error })).toBeUndefined();
  expect(notice({ status: "unknown", error })).toBeUndefined();
  expect(notice({ status: "failed", initiator: { kind: "subagent" } })).toBeUndefined();
  expect(notice({ status: "completed" })?.kind).toBe("done");
});

test("presence and disabled push suppress undelivered input notifications through recovery", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  await f.call(ids.ownerClient, "presence/report", { active: true, foreground_session: session });
  await f.append(delivery("present", "failed"));
  await f.restart(false);
  await f.append(delivery("disabled", "failed"));
  await f.restart();
  await f.append(delivery("present", "failed"));
  await f.append(delivery("disabled", "failed"));
  expect(f.sent).toEqual([]);
  expect((await (await f.stream())()).data.items).toEqual([]);
  await f.append(delivery("new", "failed"));
  expect(f.sent).toHaveLength(1);
  expect(f.errors).toEqual([]);
});
