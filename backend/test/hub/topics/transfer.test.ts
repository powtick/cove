import { afterEach, beforeEach, expect, test } from "bun:test";
import { insertSession } from "../../../src/hub/db/repos/session-writes.js";
import { getTopic, insertTopic } from "../../../src/hub/db/repos/topics.js";
import type { SessionDeps } from "../../../src/hub/sessions/deps.js";
import { InFlightLaunches } from "../../../src/hub/sessions/launches.js";
import { backfillHomes, recordHome } from "../../../src/hub/topics/home.js";
import { topicReplace, topicStart } from "../../../src/hub/topics/ops.js";
import { HomeRequest } from "../../../src/shared/topic-home.js";
import { agent, ids, now } from "../../contract/fixtures.js";
import { hubDatabaseTemplate } from "../../contract/hub-database.js";
import { type TestDatabase, useDatabaseTemplate } from "../../db/database.js";

const open = useDatabaseTemplate(hubDatabaseTemplate);
const source = ids.personalDevice,
  target = ids.linuxDevice;
const caller = { actor: { kind: "device" as const, device: source, client: ids.ownerClient } };
const params = { request_id: "move", topic: "topic", replaces: "old", device: target, agent };
let harness: TestDatabase;
let deps: SessionDeps;
let actions: string[];
let progress: number[];
let drop: boolean;
let onInstall: (() => Promise<void>) | undefined;
beforeEach(async () => {
  harness = await open();
  const db = harness.db;
  const clock = { now: () => new Date(now) };
  let seq = 0;
  drop = false;
  onInstall = undefined;
  actions = [];
  progress = [];
  await insertSession(db, { id: "old", device: source, created_by: caller.actor }, clock.now());
  await insertTopic(db, { id: "topic", main_session: "old", name: "Topic" }, clock.now());
  await recordHome(db, "topic", { device: source, workspace: "project", path: "/source" });
  const session = {
    id: "old",
    agent: { id: "echo", name: "Echo", support: "supported" },
    source: "terminal",
    state: { presence: "live", activity: "working", since: now, fresh: true },
    capabilities: {},
    created_at: now,
    updated_at: now,
    last_activity_at: now,
    pending_interactions: 0,
    pending_inputs: 0,
    read_only: false,
  };
  await db.query("insert into abp_summaries(session,archived,last_activity_at,summary) values('old',false,$1,$2)", [now, JSON.stringify(session)]);
  deps = {
    db,
    clock,
    newId: () => "test-" + ++seq,
    launches: new InFlightLaunches(clock),
    launchProgress: (p) => {
      if (p.stage === "creating_session" && p.copy) {
        expect(p.copy.total_bytes).toBe(1);
        progress.push(p.copy.bytes);
      }
    },
    nodes: {
      homes: () => true,
      call: async (device, op, raw) => {
        expect(op).toBe("topic/home");
        const { step } = HomeRequest.parse(raw);
        actions.push(step.action);
        if (step.action === "send") {
          expect(device).toBe(source);
          return {
            kind: "ok",
            result: actions.includes("receive") ? { digest: "checked" } : { total_bytes: 1, part: { kind: "file", mode: 420, bytes: "YQ==", last: true, offset: 0, path: "file" } },
          };
        }
        if (step.action === "receive" && drop) return { kind: "lost" };
        if (step.action === "install") {
          expect(device).toBe(target);
          expect(step.digest).toBe("checked");
          await onInstall?.();
          return { kind: "ok", result: { workspace: "received", path: "/target" } };
        }
        return { kind: "ok", result: {} };
      },
    },
    abp: {
      call: async (method, p) => {
        actions.push(method);
        if (method === "session/interrupt") {
          session.state.activity = "idle";
          await db.query("update abp_summaries set summary=$1 where session='old'", [JSON.stringify(session)]);
          return { kind: "ok", result: {} };
        }
        expect(p.workspace).toBe(actions.includes("install") ? "received" : "chosen");
        return { kind: "ok", result: { session: { ...session, id: "new" } } };
      },
    },
  };
});
afterEach(async () => {
  await harness.close();
});

test("interrupt precedes transfer and the new session selects the verified copy", async () => {
  const outcome = await topicReplace(deps, caller, params);
  expect(actions).toEqual(["session/interrupt", "send", "receive", "send", "install", "verify", "session/create"]);
  expect(progress).toEqual([0, 1]);
  expect(outcome).toMatchObject({ ok: true, value: { result: { topic: { main_session: "new", home: { path: "/target", device: target, ready: true } } } } });
});
test("a disconnect aborts both halves and keeps the original main and home", async () => {
  drop = true;
  expect(await topicReplace(deps, caller, params)).toMatchObject({ ok: false, error: "host_unreachable" });
  expect(actions).toEqual(["session/interrupt", "send", "receive", "abort", "abort"]);
  expect((await getTopic(deps.db, "topic"))?.main_session).toBe("old");
  expect((await deps.db.query("select path from topic_homes where topic='topic'")).rows).toEqual([{ path: "/source" }]);
});
test("an offline source with a pending registration cannot be replaced by an empty copy", async () => {
  await deps.db.query("delete from topic_homes where topic='topic'");
  deps.nodes.homes = (device) => (device === target ? true : undefined);
  expect(await topicReplace(deps, caller, params)).toMatchObject({ ok: false, error: "host_unreachable" });
  expect(actions).toEqual([]);
});

async function activity(state: string, last?: string, queued = 0) {
  await deps.db.query(`update abp_summaries set summary=(summary::jsonb || $1::text::jsonb)::text where session='old'`, [
    JSON.stringify({
      state: { presence: "live", activity: state, since: now, fresh: true, ...(state === "waiting" && { waiting_on: "permission" }) },
      pending_inputs: queued,
      ...(last && { last_turn: { status: last, prompt: "typed" } }),
    }),
  ]);
}
test("false idle interrupts before copy", async () => {
  await activity("idle", "running");
  expect(await topicReplace(deps, caller, params)).toMatchObject({ ok: true });
  expect(actions[0]).toBe("session/interrupt");
});
test("an unanswered card is interrupted", async () => {
  await activity("waiting");
  expect(await topicReplace(deps, caller, params)).toMatchObject({ ok: true });
  expect(actions[0]).toBe("session/interrupt");
});
test("missing summary and queued text never count as stopped", async () => {
  await activity("idle", undefined, 1);
  expect(await topicReplace(deps, caller, params)).toMatchObject({ error: "topic_home_failed", data: { device: source, reason: "source_changed" } });
  await deps.db.query("delete from abp_summaries where session='old'");
  expect(await topicReplace(deps, caller, params)).toMatchObject({ error: "topic_home_failed", data: { device: source } });
  expect(actions).toEqual([]);
});
test("a terminal turn even if already finished invalidates the copy", async () => {
  onInstall = async () => {
    await deps.db.query("insert into abp_turns(session,epoch,id,pos,turn) values('old',1,'typed',1,'{}')");
  };
  expect(await topicReplace(deps, caller, params)).toMatchObject({ error: "topic_home_failed", data: { device: source, reason: "source_changed" } });
  expect(actions).not.toContain("session/create");
  expect((await getTopic(deps.db, "topic"))?.main_session).toBe("old");
});

test("unknown devices and incapable devices have distinct launch errors", async () => {
  deps.nodes.homes = () => undefined;
  expect(await topicStart(deps, caller, { request_id: "unknown", device: "unknown", topic_name: "New", agent })).toMatchObject({ error: "not_found" });
  deps.nodes.homes = (id) => id === target;
  expect(await topicReplace(deps, caller, params)).toMatchObject({ error: "capability_missing", data: { device: source } });
  deps.nodes.homes = (id) => (id === target ? false : undefined);
  expect(await topicReplace(deps, caller, params)).toMatchObject({ error: "capability_missing", data: { device: target } });
  expect(await topicStart(deps, caller, { request_id: "old", device: target, topic_name: "New", agent })).toMatchObject({ error: "capability_missing" });
});
for (const capable of [true, false])
  test("explicit place on a " + (capable ? "new" : "legacy") + " node opens before backfill and never selects a stale home", async () => {
    await deps.db.query("insert into topic_homes(topic,device,path,workspace,name) values('topic',$1,'/stale','stale','Topic')", [target]);
    await deps.db.query("insert into device_workspaces(device_id,id,data,position,created_at,updated_at) values($1,'chosen',$2::text::jsonb,3,$3,$3)", [
      target,
      JSON.stringify({ id: "chosen", device: target, path: "/chosen", kind: "dir", name: "chosen", worktrees: [] }),
      now,
    ]);
    deps.nodes.homes = (id) => id === source || capable;
    const result = await topicReplace(deps, caller, { ...params, place: { workspace: "chosen" } });
    expect(result).toMatchObject({ ok: true, value: { result: { topic: { home: { ready: false, device: target } } } } });
    expect(actions).toEqual(["session/create"]);
    deps.nodes.homes = (id) => (id === source ? undefined : true);
    expect(await backfillHomes(deps, target, "topic")).toEqual([]);
    expect(actions).toEqual(["session/create"]);
    deps.nodes.homes = () => true;
    expect(await backfillHomes(deps, source, "topic")).toEqual(["topic"]);
    expect(actions).toEqual(["session/create", "send", "receive", "send", "install", "verify"]);
    expect(await backfillHomes(deps, target, "topic")).toEqual([]);
  });

test("unknown node errors never leak ad hoc reasons to the client", async () => {
  deps.nodes.call = async () => ({ kind: "error", name: "internal", data: { reason: "unexpected_internal_detail" } });
  expect(await topicReplace(deps, caller, params)).toMatchObject({ error: "topic_home_failed", data: { reason: "io_error", device: source } });
});
