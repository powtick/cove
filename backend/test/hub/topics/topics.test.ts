// Topics on a running hub with a real bridge behind it (docs/architecture/topics.md): what joins one, another main
// session, and what is told and closed because of it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { World } from "@agent-bridge/conformance";
import { isJsonObject, type JsonObject } from "@agent-bridge/protocol";
import type * as z from "zod";
import type { HubApp } from "../../../src/hub/app.js";
import { getRequest } from "../../../src/hub/db/repos/requests.js";
import { insertSession } from "../../../src/hub/db/repos/session-writes.js";
import { replaceWorkspaces } from "../../../src/hub/db/repos/workspaces.js";
import { jsonObject } from "../../../src/hub/handlers/context.js";
import { JobRunner } from "../../../src/hub/jobs/runner.js";
import { topicJobHandlers } from "../../../src/hub/topics/closing.js";
import { backfillHomes } from "../../../src/hub/topics/home.js";
import { beginMove } from "../../../src/hub/topics/moving.js";
import { type CoveActor, OPS, type OpName, type OpResult, opMethod } from "../../../src/ops/index.js";
import { TOPIC_CLOSE_RETRY_MS } from "../../../src/shared/constants.js";
import { runDetached } from "../../../src/shared/detached.js";
import { type ContractPeer, expectError, readResult, rpc } from "../../contract/case.js";
import { agent, ids, now, version } from "../../contract/fixtures.js";
import { hello, initialize as initializeParams } from "../../contract/gateway.js";
import { hubDatabaseTemplate } from "../../contract/hub-database.js";
import { clientPeer, FakeNode } from "../../contract/hub-peers.js";
import { type TestDatabase, useDatabaseTemplate } from "../../db/database.js";
import { runTestApp } from "../support/app.js";
import { FakeScheduler } from "../support/fakes.js";
import { serveLinks } from "../support/world-node.js";

const openSeeded = useDatabaseTemplate(hubDatabaseTemplate);

let harness: TestDatabase;
let app: HubApp;
let node: FakeNode;
let world: World;
let jobs: JobRunner;
let newJobs: () => JobRunner;
let owner: ContractPeer;
let phone: ContractPeer;
let at: number;
let made: number;
/** Whether programs fail to start. */
let failing: boolean;

/** Lets the hub, its aggregator, its jobs and the bridge catch up until `done` holds. */
async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  for (let round = 0; round < 80; round++) {
    if (await done()) return;
    await app.idle();
    await jobs.idle();
    await world.settle();
    await stopAsked();
  }
  throw new Error("the hub did not get there");
}

/** The programs the bridge was asked to end do end; one that takes no notice of its exit command is stopped after a while. */
async function stopAsked(): Promise<void> {
  await world.advance(1_000);
  for (const session of world.stops.splice(0)) await world.bridge.closeSession(session, "exited");
}

const connected = () => app.aggregator.engine.hosts().some((h) => h.host.id === ids.personalHost && h.status === "connected");

async function open(client: string, kind: "desktop" | "ios"): Promise<ContractPeer> {
  const peer = await clientPeer(app, { kind: "client", client, device: ids.personalDevice }, kind);
  await rpc(peer)("initialize", initializeParams);
  await rpc(peer)("_cove/hello", hello);
  return peer;
}

beforeEach(async () => {
  at = Date.parse(now);
  made = 0;
  failing = false;
  harness = await openSeeded();
  const clock = { now: () => new Date(at) };
  const scheduler = new FakeScheduler(() => at);
  app = await runTestApp(harness.db, { clock, scheduler, wakeJobs: () => jobs.wake() });
  newJobs = () =>
    new JobRunner({
      db: harness.db,
      clock,
      scheduler,
      handlers: topicJobHandlers({ sessions: app.sessions, clock, applyEffects: (effects) => app.gateway.applyEffects(effects) }),
      onError: (_task, error) => {
        throw error;
      },
    });
  jobs = newJobs();
  node = new FakeNode(() => app, ids.personalDevice, ids.personalHost);
  world = serveLinks(() => app, node, ids.personalHost, { now: () => at, launch: () => (failing ? { ok: false, reason: "no_such_program" } : undefined) });
  await node.setConnected(true);
  await until(connected);
  owner = await open(ids.ownerClient, "desktop");
  phone = await open(ids.phoneClient, "ios");
});

afterEach(async () => {
  await owner.close();
  await phone.close();
  await app.close();
  await jobs.stop();
  await harness.close();
});

async function call<Op extends OpName>(op: Op, params: JsonObject, peer = owner): Promise<OpResult<Op>> {
  const schema: z.ZodType = OPS[op].result;
  return readResult(await rpc(peer)(opMethod(op), params), schema) as OpResult<Op>;
}

/** Each launch a second after the one before, as sessions are listed by when they were opened. */
function launch(more: JsonObject = {}): JsonObject {
  at += 1_000;
  return { request_id: `topic-request-${++made}`, device: ids.personalDevice, agent, place: { workspace: ids.workspace }, ...more };
}
const start = (name = "Payments") => call("topic/start", launch({ topic_name: name }));

/** `cove …` typed by the agent in `session`. */
async function asAgent(session: string, method: string, params: JsonObject) {
  const answer = await node.cli({ kind: "session", session }, method, params);
  if (answer.type !== "cli_call_result") throw new Error(`answered with ${answer.type}`);
  return answer;
}

/** A session `parent`'s agent sends out. */
async function sendOut(parent: string): Promise<string> {
  const answer = await asAgent(parent, "session/create", launch());
  const result = answer.ok && isJsonObject(answer.result) ? answer.result.session : undefined;
  if (!isJsonObject(result)) throw new Error(`not sent out: ${JSON.stringify(answer)}`);
  return String(result.id);
}

/** One topic once all its sessions are listed: like the session list it has one as soon as its first summary is there, a moment after the launch answered. */
async function whole(topic: string): Promise<OpResult<"topic/get">> {
  let seen = await call("topic/get", { topic });
  await until(async () => {
    seen = await call("topic/get", { topic });
    return seen.sessions.length === seen.topic.open + seen.topic.closed;
  });
  return seen;
}
const members = async (topic: string) => (await whole(topic)).sessions.map(({ id, parent }) => (parent === undefined ? [id] : [id, parent]));
const listed = async (session: string) => (await call("session/list", { session, include_archived: true })).items[0];
const closed = async (session: string) => (await listed(session))?.archived_at !== undefined;
const topicsSeen = (peer: ContractPeer) => peer.drain().flatMap((frame) => (isJsonObject(frame) && isJsonObject(frame.params) && frame.params.topic === "session_topics" ? [frame.params] : []));

/** A session row as an earlier launch left it, without anything running. */
async function rowOf(id: string, by: CoveActor): Promise<void> {
  await insertSession(harness.db, { id, device: ids.personalDevice, created_by: by }, new Date(at));
}
const topicOf = async (session: string) => (await harness.db.query("select topic_id from sessions where id = $1", [session])).rows[0]?.topic_id ?? null;

describe("what is in a topic", () => {
  test("a new one starts with its main session; what it sends out joins, and what that sends out", async () => {
    const { topic, session } = await start();
    expect(topic).toMatchObject({ name: "Payments", main_session: session.id, open: 1, closed: 0, version: 1 });
    const first = await sendOut(session.id);
    const under = await sendOut(first);
    const second = await sendOut(session.id);
    expect(await members(topic.id)).toEqual([[session.id], [first, session.id], [under, first], [second, session.id]]);
    expect((await listed(under))?.topic).toBe(topic.id);
    expect((await call("session/list", { topic: topic.id })).items.map((item) => item.summary.id).sort()).toEqual([session.id, first, under, second].sort());
    // The user's own sessions, also beside it, are in none.
    const { session: own } = await call("session/create", launch());
    expect((await listed(own.id))?.topic).toBeUndefined();
  });

  test("a session made a topic brings everything it sent out before, but nothing out of another topic", async () => {
    const by = (session: string): CoveActor => ({ kind: "agent", session });
    await rowOf("child", by(ids.session));
    await rowOf("grandchild", by("child"));
    await rowOf("elsewhere", by("child"));
    await rowOf("below-elsewhere", by("elsewhere"));
    await rowOf("scheduled", { kind: "task", task: "t", run: "r" });
    const other = await call("topic/create", { session: "elsewhere", name: "Other" });
    const { topic } = await call("topic/create", { session: ids.session, name: "Whole" });
    expect(await Promise.all([ids.session, "child", "grandchild"].map(topicOf))).toEqual([topic.id, topic.id, topic.id]);
    expect(await Promise.all(["elsewhere", "below-elsewhere", "scheduled"].map(topicOf))).toEqual([other.topic.id, other.topic.id, null]);
    // One that is in a topic, or is not there, makes none.
    for (const session of [ids.session, "child"]) expectError(await rpc(owner)(opMethod("topic/create"), { session, name: "Again" }), "conflict", { current: { id: topic.id } });
    expectError(await rpc(owner)(opMethod("topic/create"), { session: "nowhere", name: "Again" }), "not_found");
    expect((await call("topic/list", {})).items).toHaveLength(3);
  });

  test("dissolved and made again it has the same sessions", async () => {
    const { topic, session } = await start();
    const first = await sendOut(session.id);
    const under = await sendOut(first);
    await call("topic/dissolve", { topic: topic.id, close_sessions: false });
    expect(await Promise.all([session.id, first, under].map(topicOf))).toEqual([null, null, null]);
    expect(await closed(session.id)).toBe(false);
    const again = await call("topic/create", { session: session.id, name: "Payments" });
    expect(await members(again.topic.id)).toEqual([[session.id], [first, session.id], [under, first]]);
  });

  test("the launch fails: there is no topic", async () => {
    failing = true;
    expectError(await rpc(owner)(opMethod("topic/start"), launch({ topic_name: "Never" })), "launch_failed");
    expect((await call("topic/list", {})).items.map((topic) => topic.name)).not.toContain("Never");
  });

  test("a launch whose reply is lost still makes its topic, and the same request answers with it", async () => {
    const params = launch({ topic_name: "Lost" });
    const abp = app.self.call.bind(app.self);
    let dropped = false;
    app.self.call = async (...args: Parameters<typeof abp>) => {
      const answer = await abp(...args);
      if (args[0] !== "session/create" || dropped) return answer;
      dropped = true;
      return { kind: "lost" };
    };
    expectError(await rpc(owner)(opMethod("topic/start"), params), "result_unknown");
    await until(async () => (await getRequest(harness.db, `c:${ids.ownerClient}`, String(params.request_id)))?.state === "done");
    const again = await call("topic/start", params);
    expect(again.topic).toMatchObject({ name: "Lost", main_session: again.session.id });
  });

  test("the numbers a client sees move with its sessions", async () => {
    const { topic, session } = await start();
    const { cursor } = await call("topic/list", {});
    await rpc(owner)("_cove/watch", { subscriptions: [{ topic: "session_topics", after: jsonObject(cursor) }] });
    topicsSeen(owner);
    const first = await sendOut(session.id);
    const seen: JsonObject[] = [];
    const counts = () => {
      seen.push(...topicsSeen(owner));
      const last = seen.at(-1)?.upserts;
      const one = Array.isArray(last) ? last[0] : undefined;
      return isJsonObject(one) ? `${one.open}/${one.closed}` : "";
    };
    await until(() => counts() === "2/0");
    await rpc(owner)("session/close", { session: first, mode: "terminate" });
    await until(() => counts() === "1/1");
    await call("topic/dissolve", { topic: topic.id, close_sessions: false });
    await until(() => counts() === "" && seen.at(-1)?.removes !== undefined);
    expect(seen.at(-1)?.removes).toEqual([topic.id]);
  });
});

describe("another main session", () => {
  test("takes the old one's place, which is closed and stays; agents that still write to it are told where to", async () => {
    const { topic, session: old } = await start();
    const child = await sendOut(old.id);
    const replaced = await call("topic/replace", launch({ topic: topic.id, replaces: old.id }));
    const main = replaced.session.id;
    expect(replaced.topic).toMatchObject({ id: topic.id, main_session: main, version: 2 });
    await until(() => closed(old.id));
    expect(await members(topic.id)).toEqual([[main], [old.id], [child, old.id]]);
    expect((await listed(old.id))?.replaced_by).toBe(main);
    const text = (input: string): JsonObject => ({ input_id: input, parts: [{ type: "text", text: "Done" }] });
    expect(await asAgent(child, "session/prompt", { session: old.id, ...text("letter-1") })).toMatchObject({ ok: false, error: { name: "session_replaced", session: main } });
    expect(await asAgent(child, "session/prompt", { session: main, ...text("letter-2") })).toMatchObject({ ok: true });
    // Replaced once more, both former ones name the last.
    const last = await call("topic/replace", launch({ topic: topic.id, replaces: main }));
    await until(() => closed(main));
    for (const former of [old.id, main])
      expect(await asAgent(child, "session/prompt", { session: former, ...text(`letter-${former}`) })).toMatchObject({ error: { name: "session_replaced", session: last.session.id } });
    // What the new one sends out joins too.
    expect(await topicOf(await sendOut(last.session.id))).toBe(topic.id);
  });

  test("of two devices the one that knew an old main session opens nothing", async () => {
    const { topic, session } = await start();
    const { session: next } = await call("topic/replace", launch({ topic: topic.id, replaces: session.id }));
    await whole(topic.id);
    const before = (await call("session/list", {})).items.length;
    expectError(await rpc(phone)(opMethod("topic/replace"), launch({ topic: topic.id, replaces: session.id })), "conflict", { current: { id: topic.id, main_session: next.id } });
    expect((await call("session/list", {})).items.length).toBeLessThanOrEqual(before);
  });

  test("two that open at the same moment: the first recorded wins, the other is told and stays in the topic", async () => {
    const { topic, session } = await start();
    const replies = await Promise.all([owner, phone].map((peer) => rpc(peer)(opMethod("topic/replace"), launch({ topic: topic.id, replaces: session.id }))));
    const won = replies.filter((reply) => "result" in reply);
    const lost = replies.filter((reply) => "error" in reply);
    expect([won.length, lost.length]).toEqual([1, 1]);
    const { main_session: main } = (await call("topic/get", { topic: topic.id })).topic;
    expect(readResult(won[0]!, OPS["topic/replace"].result).session.id).toBe(main);
    expectError(lost[0]!, "conflict", { current: { main_session: main } });
    const all = await members(topic.id);
    expect(all).toHaveLength(3);
    expect(all[0]).toEqual([main]);
  });

  test("the launch fails: the topic is as it was", async () => {
    const { topic, session } = await start();
    failing = true;
    expectError(await rpc(owner)(opMethod("topic/replace"), launch({ topic: topic.id, replaces: session.id })), "launch_failed");
    expect((await call("topic/get", { topic: topic.id })).topic).toMatchObject({ main_session: session.id, version: 1 });
    expect(await closed(session.id)).toBe(false);
  });
});

describe("taking a topic away", () => {
  test("with its sessions: the hub closes them all, the main one first; one out of reach once it is back", async () => {
    const { topic, session } = await start();
    const child = await sendOut(session.id);
    await node.setConnected(false);
    await until(() => !connected());
    await call("topic/dissolve", { topic: topic.id, close_sessions: true });
    await jobs.idle();
    expect(await closed(session.id)).toBe(false);
    expect((await harness.db.query("select dedupe_key from jobs where kind = 'topic_close' order by id")).rows.map((row) => row.dedupe_key)).toEqual([session.id, child]);
    await node.setConnected(true);
    await until(connected);
    at += TOPIC_CLOSE_RETRY_MS;
    jobs.wake();
    await until(async () => (await closed(session.id)) && (await closed(child)));
    expect((await harness.db.query("select id from jobs where kind = 'topic_close'")).rows).toEqual([]);
  });

  test("a rename from an old copy is refused with the topic as it is", async () => {
    const { topic } = await start();
    expect((await call("topic/rename", { topic: topic.id, name: "Billing", version: topic.version })).topic).toMatchObject({ name: "Billing", version: 2 });
    expectError(await rpc(phone)(opMethod("topic/rename"), { topic: topic.id, name: "Late", version: topic.version }), "conflict", { current: { name: "Billing", version: 2 } });
  });
});

describe("what agents can do with topics", () => {
  test("look up topics and edit projects while the App controls the main session", async () => {
    const { topic, session } = await start("Inbox redesign");
    const child = await sendOut(session.id);
    await whole(topic.id);
    // One outside the topic can look too.
    for (const ref of ["Inbox redesign", topic.id])
      expect(await asAgent(ids.session, "topic/get", { topic: ref })).toMatchObject({
        ok: true,
        result: {
          topic: { id: topic.id },
          sessions: [
            { id: session.id, main: true },
            { id: child, parent: session.id },
          ],
        },
      });
    expect(await asAgent(child, "topic/repos", { topic: topic.id, version: topic.version, repos: [{ device: ids.personalDevice, workspace: ids.workspace }] })).toMatchObject({
      ok: true,
      result: { topic: { version: topic.version + 1 } },
    });
    await start("Inbox redesign");
    expect(await asAgent(ids.session, "topic/get", { topic: "Inbox redesign" })).toMatchObject({ ok: false, error: { name: "conflict" } });
    for (const [op, params] of [
      ["topic/create", { session: ids.session, name: "Mine" }],
      ["topic/rename", { topic: topic.id, name: "Mine", version: 1 }],
      ["topic/dissolve", { topic: topic.id, close_sessions: true }],
      ["topic/start", launch({ topic_name: "Mine" })],
      ["topic/replace", launch({ topic: topic.id, replaces: session.id })],
    ] as const)
      expect(await asAgent(child, op, params)).toMatchObject({ ok: false, error: { name: "forbidden" } });
  });
});

test("the user writes to a former main session as to any other: while it runs, not once it is closed", async () => {
  const { topic, session: old } = await start();
  const input = (id: string): JsonObject => ({ session: old.id, input_id: id, parts: [{ type: "text", text: "Hi" }] });
  // Its closing waits for the jobs, which start later here.
  await jobs.stop();
  const { session: main } = await call("topic/replace", launch({ topic: topic.id, replaces: old.id }));
  expect(await asAgent(main.id, "session/prompt", input("an-agent"))).toMatchObject({ error: { name: "session_replaced", session: main.id } });
  expect(await rpc(owner)("session/prompt", input("the-user"))).toHaveProperty("result");
  jobs = newJobs();
  jobs.wake();
  await until(() => closed(old.id));
  expectError(await rpc(owner)("session/prompt", input("too-late")), "archived");
});

test("the destination picker pages and searches hundreds of topics and sessions by recent activity", async () => {
  const db = harness.db;
  await db.query(
    `insert into sessions(id,node_device_id,created_by,opened_at,created_at,updated_at)
   select 'picker-'||n,node_device_id,created_by,opened_at,created_at,updated_at from sessions,generate_series(1,320) n where id=$1`,
    [ids.session],
  );
  await db.query(`insert into session_topics(id,name,main_session,created_at,updated_at)
   select id,'Search '||id,id,opened_at,opened_at from sessions where id like 'picker-%'`);
  await db.query("update sessions set topic_id=id where id like 'picker-%'");
  await db.query(
    `insert into abp_summaries(session,host,workspace,archived,last_activity_at,summary)
   select 'picker-'||n,host,workspace,false,last_activity_at,(summary::jsonb||jsonb_build_object('id','picker-'||n,'title','Search picker-'||n))::text
   from abp_summaries,generate_series(1,320) n where session=$1`,
    [ids.session],
  );
  const params = { query: "SEARCH picker-", recent: true, agents_only: true, limit: 20 };
  const topics = await call("topic/list", params);
  const sessions = await call("session/list", params);
  expect(topics.items).toHaveLength(20);
  expect(sessions.items.map((s) => s.summary.id)).toEqual(topics.items.map((t) => t.main_session));
  if (!topics.next || !sessions.next) throw new Error("missing page");
  const next = await call("topic/list", { ...params, after: topics.next });
  const more = await call("session/list", { ...params, after: sessions.next });
  expect(more.items.map((s) => s.summary.id)).toEqual(next.items.map((t) => t.main_session));
  expect(new Set([...topics.items, ...next.items].map((t) => t.id)).size).toBe(40);
  expect((await call("topic/list", { ...params, query: "picker-320" })).items.map((t) => t.id)).toEqual(["picker-320"]);
  expect((await call("session/list", { ...params, query: "picker-320" })).items.map((s) => s.summary.id)).toEqual(["picker-320"]);
});

test("project snapshots, optimistic list saves, authenticated defaults and removed projects", async () => {
  const project = { device: ids.personalDevice, workspace: ids.workspace, note: "Backend" };
  const { topic, session } = await call("topic/start", launch({ topic_name: "Many", repos: [project] }));
  expect(topic.repos).toMatchObject([{ ...project, removed: false }]);
  expect(topic.home).toMatchObject({ device: ids.personalDevice, ready: false });
  expect(await asAgent(session.id, "topic/get", {})).toMatchObject({ ok: true, result: { topic: { id: topic.id } } });
  const save = { topic: topic.id, version: 1, repos: [{ ...project, note: "Docs" }] };
  expect((await call("topic/repos", save)).topic).toMatchObject({ version: 2, repos: [{ note: "Docs" }] });
  expectError(await rpc(phone)(opMethod("topic/repos"), save), "conflict", { current: { version: 2 } });
  await harness.db.query("delete from device_workspaces where id=$1", [ids.workspace]);
  expect((await whole(topic.id)).topic.repos).toMatchObject([{ removed: true, note: "Docs", path: topic.repos?.[0]?.path }]);
  expect((await call("topic/repos", { ...save, version: 2, repos: [] })).topic.repos).toEqual([]);
  expectError(await rpc(phone)(opMethod("topic/repos"), { ...save, version: 3 }), "not_found");
});

function supportHomes() {
  const online = app.registry.get(ids.personalDevice);
  if (!online) throw new Error("fixture offline");
  online.topicHomes = true;
  const steps: string[] = [];
  node.onFrame((frame) => {
    if (frame.type !== "op_call" || frame.op !== "topic/home" || !isJsonObject(frame.params) || !isJsonObject(frame.params.step)) return;
    const { topic, step } = frame.params;
    steps.push(String(step.action));
    const result = step.action === "discard" ? { discarded: true } : { path: `/topics/${topic}`, workspace: `ws-${topic}`, fingerprint: "original" };
    runDetached("reply", node.send({ type: "op_call_result", id: frame.id, ok: true, result }));
  });
  return steps;
}

test("home-aware nodes open at the home and reclaim a failed launch", async () => {
  const steps = supportHomes();
  const { place: _, ...request } = launch({ topic_name: "Home" });
  const { topic, session } = await call("topic/start", request);
  expect(topic.home).toMatchObject({ ready: true, device: ids.personalDevice, path: `/topics/${topic.id}`, files: `topic-home:${topic.id}:${ids.personalDevice}` });
  await whole(topic.id);
  expect((await listed(session.id))?.home_topic).toBe(topic.id);
  failing = true;
  expectError(await rpc(owner)(opMethod("topic/start"), { ...request, request_id: "failed" }), "launch_failed");
  expect(steps).toEqual(["ensure", "ensure", "discard"]);
});
test("a node without homes still accepts explicit locations, then backfills on upgrade", async () => {
  const { topic } = await start();
  expect(topic.home?.ready).toBe(false);
  supportHomes();
  expect(await backfillHomes(app.sessions, ids.personalDevice, topic.id)).toEqual([topic.id]);
  expect(await backfillHomes(app.sessions, ids.personalDevice, topic.id)).toEqual([]);
  expect((await whole(topic.id)).topic.home?.ready).toBe(true);
  const existing = await call("topic/create", { session: ids.session, name: "Existing" });
  expect(existing.topic.home?.ready).toBe(true);
});
test("only one concurrent replacement may install a home", async () => {
  supportHomes();
  const { topic } = await start();
  const request = () => {
    const { place: _, ...p } = launch({ topic: topic.id, replaces: topic.main_session });
    return p;
  };
  const replies = await Promise.all([owner, phone].map((peer) => rpc(peer)(opMethod("topic/replace"), request())));
  expect(replies.filter((r) => "result" in r)).toHaveLength(1);
  expect(replies.filter((r) => "error" in r)).toHaveLength(1);
});

test("only the main receives the current facts and a main working elsewhere gets a reading instruction", async () => {
  supportHomes();
  const { session } = await start();
  const child = await sendOut(session.id);
  const hints = await asAgent(session.id, "topic/hint", {});
  expect(JSON.stringify(hints)).toContain("Payments");
  expect(JSON.stringify(hints)).toContain("Read AGENTS.md");
  expect(await asAgent(child, "topic/hint", {})).toMatchObject({ result: {} });
});

test("creating without a first input stores the default but promises no report", async () => {
  const { session } = await start();
  const created = await asAgent(session.id, "session/create", launch({}));
  expect(created).toMatchObject({ ok: true, result: { report: false } });
  if (!created.ok || !isJsonObject(created.result) || !isJsonObject(created.result.session)) throw new Error("missing child");
  const child = String(created.result.session.id);
  expect(await asAgent(session.id, "session/prompt", { session: child, input_id: "first", parts: [{ type: "text", text: "task" }] })).toMatchObject({ ok: true, result: { report: true } });
});

test("create and send expose actual defaults through the authenticated CLI", async () => {
  const { session } = await start();
  for (const report of [true, false]) {
    const firstInput = { input_id: "first-" + report, parts: [{ type: "text", text: "test" }] };
    const created = await asAgent(session.id, "session/create", launch({ first_input: firstInput, ...(!report && { report }) }));
    expect(created).toMatchObject({ ok: true, result: { report } });
    if (!created.ok || !isJsonObject(created.result) || !isJsonObject(created.result.session)) throw new Error("missing child");
    const child = String(created.result.session.id);
    expect((await harness.db.query("select report_default from sessions where id=$1", [child])).rows[0]?.report_default).toBe(report);
    const input = { session: child, input_id: "next-" + report, parts: firstInput.parts };
    expect(await asAgent(session.id, "session/prompt", input)).toMatchObject({ ok: true, result: { report } });
    expect(await asAgent(session.id, "session/report_wait", { session: child })).toMatchObject({ ok: true });
    const direct = await node.cli({ kind: "device" }, "session/prompt", { ...input, input_id: "direct-" + report, report: true });
    expect(direct).toMatchObject({ ok: true, result: { report: false } });
  }
});

test("the panel can reach an active home by its own handle and loses access on dissolution", async () => {
  supportHomes();
  const { topic } = await start("Files");
  const home = topic.home;
  if (!home?.files || !home.path) throw new Error("missing file target");
  const params = { session: home.files, path: home.path };
  node.onFrame((frame) => {
    if (frame.type !== "op_call" || frame.op !== "fs/list") return;
    expect(frame.params).toEqual(params);
    runDetached("reply", node.send({ type: "op_call_result", id: frame.id, ok: true, result: { items: [] } }));
  });
  expect(await call("fs/list", params)).toEqual({ items: [] });
  await call("topic/dissolve", { topic: topic.id, close_sessions: false });
  expectError(await rpc(phone)(opMethod("fs/list"), params), "not_found");
});

test("device rename pushes the current home and removed project device names", async () => {
  const project = { device: ids.personalDevice, workspace: ids.workspace };
  const { topic } = await call("topic/start", launch({ topic_name: "Names", repos: [project] }));
  await harness.db.query("delete from device_workspaces where id=$1", [ids.workspace]);
  const { cursor } = await call("topic/list", {});
  await rpc(owner)("_cove/watch", { subscriptions: [{ topic: "session_topics", after: jsonObject(cursor) }] });
  topicsSeen(owner);
  await call("device/rename", { device: project.device, version, name: "Changed" });
  await app.idle();
  expect(topicsSeen(owner)).toContainEqual(
    expect.objectContaining({
      upserts: expect.arrayContaining([
        expect.objectContaining({ id: topic.id, home: expect.objectContaining({ device_name: "Changed" }), repos: [expect.objectContaining({ device_name: "Changed", removed: true })] }),
      ]),
    }),
  );
});

test("App, CLI and agent sends see a retryable conflict until the move releases the session", async () => {
  const { session } = await start();
  const input = { session: session.id, input_id: "kept", parts: [{ type: "text", text: "Keep my text" }] };
  const release = beginMove(harness.db, session.id, ids.personalDevice);
  const error = { reason: "topic_moving", retryable: true };
  expect(await rpc(owner)("session/prompt", input)).toMatchObject({ error: { data: { name: "conflict", ...error } } });
  expect(await node.cli({ kind: "device" }, "session/prompt", input)).toMatchObject({ ok: false, error: { name: "conflict", ...error } });
  expect(await asAgent(session.id, "session/prompt", input)).toMatchObject({ ok: false, error: { name: "conflict", ...error } });
  release();
  expect(await rpc(owner)("session/prompt", input)).toHaveProperty("result");
});

test("the CLI requires an explicit directory to use a topic home, including after dissolution", async () => {
  supportHomes();
  const { place: _, ...params } = launch({ topic_name: "Home" });
  const { topic } = await call("topic/start", params);
  const device = ids.personalDevice,
    id = String(topic.home?.workspace),
    cwd = String(topic.home?.path);
  await replaceWorkspaces(harness.db, device, [{ id, device, path: cwd, name: "Home", kind: "dir", worktrees: [] }], new Date(now));
  await call("topic/dissolve", { topic: topic.id, close_sessions: false });
  const here = { cwd, implicit_cwd: true };
  const error = { ok: false, error: { name: "invalid_params", message: expect.stringContaining("--cwd") } };
  expect(await node.cli({ kind: "device" }, "session/create", launch({ place: here }))).toMatchObject(error);
  expect(await node.cli({ kind: "device" }, "worktree/create", { ...here, request_id: "from-home" })).toMatchObject(error);
  expect(await node.cli({ kind: "device" }, "session/create", launch({ place: { cwd } }))).toMatchObject({ ok: true });
});

test("home names follow renames and survive dissolution on sessions and workspaces", async () => {
  supportHomes();
  const { place: _, ...params } = launch({ topic_name: "Initial" });
  const { topic, session } = await call("topic/start", params);
  const device = ids.personalDevice,
    workspace = String(topic.home?.workspace);
  const data = { id: workspace, device, kind: "dir", path: topic.home?.path, name: "Folder", worktrees: [] };
  await harness.db.query("insert into device_workspaces(device_id,id,data,position,created_at,updated_at) values($1,$2,$3::text::jsonb,5,$4,$4)", [device, workspace, JSON.stringify(data), now]);
  const check = async (name: string) => {
    const expected = { home_topic: topic.id, home_name: name };
    expect(await listed(session.id)).toMatchObject(expected);
    expect((await call("worktree/list", { device })).items.find((w) => w.id === workspace)).toMatchObject(expected);
  };
  await check("Initial");
  await call("topic/rename", { topic: topic.id, name: "Final", version: topic.version });
  await check("Final");
  await call("topic/dissolve", { topic: topic.id, close_sessions: false });
  await check("Final");
  const other = await start("Other");
  expectError(await rpc(owner)(opMethod("topic/repos"), { topic: other.topic.id, version: other.topic.version, repos: [{ device, workspace }] }), "not_found");
});
