import { afterEach, beforeEach, expect, test } from "bun:test";
import type { JsonObject } from "@agent-bridge/protocol";
import { WatchedStore } from "../../../src/hub/db/abp-store/watched.js";
import { getJobByKey } from "../../../src/hub/db/repos/jobs.js";
import { insertSession } from "../../../src/hub/db/repos/session-writes.js";
import { dispatchLetter } from "../../../src/hub/gateway/cli-letter.js";
import type { NodeAnswer } from "../../../src/hub/handlers/context.js";
import { readLetter } from "../../../src/hub/handlers/read.js";
import { planDelegation, recordDelegation, reportWait, takenBack } from "../../../src/hub/sessions/delegations.js";
import type { SessionDeps } from "../../../src/hub/sessions/deps.js";
import { InFlightLaunches } from "../../../src/hub/sessions/launches.js";
import { reportJobHandlers } from "../../../src/hub/sessions/reports.js";
import { starterOf, tellEnd } from "../../../src/hub/sessions/starter.js";
import { beginMove } from "../../../src/hub/topics/moving.js";
import { COVE_EXT } from "../../../src/ops/types/session.js";
import { REPORT_DRAFT_MS, REPORT_WAIT_MS, REPORT_WITHDRAWN_MS } from "../../../src/shared/constants.js";
import { ids, now } from "../../contract/fixtures.js";
import { hubDatabaseTemplate } from "../../contract/hub-database.js";
import { type TestDatabase, useDatabaseTemplate } from "../../db/database.js";

const open = useDatabaseTemplate(hubDatabaseTemplate);
let harness: TestDatabase;
let deps: SessionDeps;
let at: number;
let seq: number;
let sent: JsonObject[];
let answer: NodeAnswer;
const actor = (session: string) => ({ kind: "agent" as const, session });
const device = ids.personalDevice;
beforeEach(async () => {
  harness = await open();
  at = Date.parse(now);
  seq = 0;
  sent = [];
  answer = { kind: "ok", result: {} };
  const clock = { now: () => new Date(at) };
  deps = {
    clock,
    db: harness.db,
    newId: () => "job-" + ++seq,
    launches: new InFlightLaunches(clock),
    nodes: { call: async () => ({ kind: "unreachable" }) },
    abp: {
      call: async (method, p) => {
        expect(method).toBe("session/prompt");
        sent.push(p);
        return answer;
      },
    },
  };
  for (const id of ["A", "B", "C"]) await insertSession(deps.db, { id, device, created_by: id === "B" ? actor("A") : { kind: "device", device } }, clock.now());
});
afterEach(async () => {
  await harness.close();
});

async function summary(id: string, activity: string, since = now, background = 0) {
  const data = {
    id,
    agent: { id: "echo", name: "Echo", support: "supported" },
    source: "terminal",
    state: { presence: "live", activity, since, ...(background && { background: { count: background } }), fresh: true, ...(activity === "waiting" && { waiting_on: "permission" }) },
    created_at: now,
    updated_at: now,
    last_activity_at: now,
    pending_interactions: activity === "waiting" ? 1 : 0,
    pending_inputs: 0,
    read_only: false,
  };
  await deps.db.query("insert into abp_summaries(session,archived,last_activity_at,summary) values($1,false,$2,$3) on conflict(session) do update set summary=excluded.summary", [
    id,
    now,
    JSON.stringify(data),
  ]);
}

async function turn(session: string, input: string, id: string, status = "completed", reply = "answer", startedAt = now) {
  const pos = ++seq;
  const item = "item-" + pos;
  await deps.db.query("insert into abp_events values($1,1,$2,$3)", [session, pos, JSON.stringify({ event: { input: { id: input, state: "delivered", item } } })]);
  await deps.db.query("insert into abp_turns(session,epoch,id,pos,turn) values($1,1,$2,$3,$4) on conflict do nothing", [session, id, pos, JSON.stringify({ id, status, started_at: startedAt })]);
  await deps.db.query(
    `insert into abp_items(session,epoch,id,turn,pos,item)
 values($1,1,$2,$3,$4,$5),($1,1,$6,$3,$4,$7)`,
    [session, item, id, pos, JSON.stringify({ body: { type: "user_message", input_id: input } }), "reply-" + pos, JSON.stringify({ body: { type: "agent_message", phase: "final", text: reply } })],
  );
}

async function delegate(sender: string, session: string, input: string, report = true, wait = false) {
  const plan = await planDelegation(deps.db, sender, input, report, wait);
  await deps.db.transaction((tx) => recordDelegation(tx, deps, session, plan));
  return plan;
}

async function processInput(session: string, input: string) {
  const job = await getJobByKey(deps.db, "turn_report", JSON.stringify([session, input]));
  if (!job) throw new Error("missing job for " + input);
  return (await reportJobHandlers(deps).turn_report(job)).kind;
}

test("send inherits only the creator's preference, overrides apply once, terminal users and ordinary turns have no route", async () => {
  async function send(sender: string | undefined, report?: boolean) {
    const params = { session: "B", input_id: "input-" + ++seq, parts: [{ type: "text", text: "task" }], ...(report !== undefined && { report }) };
    const result = await dispatchLetter(deps, sender ? { ...actor(sender), device } : { kind: "person", device }, params, async (prompt) => {
      expect(prompt.report).toBeUndefined();
      return { reply: { ok: true, result: { input_id: prompt.input_id ?? "" } } };
    });
    return result.reply;
  }
  expect(await send("A")).toMatchObject({ result: { report: true } });
  expect(await send("A", false)).toMatchObject({ result: { report: false } });
  expect(await send("A")).toMatchObject({ result: { report: true } });
  await deps.db.query("update sessions set report_default=false where id='B'");
  expect(await send("A")).toMatchObject({ result: { report: false } });
  expect(await send("A", true)).toMatchObject({ result: { report: true } });
  expect(await send("C")).toMatchObject({ result: { report: false } });
  expect(await send("C", true)).toMatchObject({ result: { report: true } });
  expect(await send(undefined, true)).toMatchObject({ result: { report: false } });
  await turn("B", "typed", "user");
  expect(await getJobByKey(deps.db, "turn_report", JSON.stringify(["B", "typed"]))).toBeUndefined();
});

test("A delegates to B who delegates back to A. Each continuation drops exactly one earlier turn", async () => {
  await turn("A", "user", "a1");
  await delegate("A", "B", "first");
  await turn("B", "first", "b1");
  const nested = await delegate("B", "A", "second");
  expect(nested.route).toEqual([["B", "A"]]);
  await turn("A", "second", "a2");
  expect(await processInput("B", "first")).toBe("done");
  expect(JSON.stringify(sent[0])).toContain("1 delegated task");
  expect(await processInput("A", "second")).toBe("done");
  expect(sent[1]).toMatchObject({ session: "B", ext: { [COVE_EXT]: { from: actor("A") } } });
  const continuation = String(sent[1]?.input_id);
  await turn("B", continuation, "b2");
  expect(await processInput("B", continuation)).toBe("done");
  expect(sent[2]).toMatchObject({ session: "A", ext: { [COVE_EXT]: { from: actor("B") } } });
  expect(await getJobByKey(deps.db, "turn_report", JSON.stringify(["A", sent[2]?.input_id]))).toBeUndefined();
  expect(sent).toHaveLength(3);
  expect(tellEnd(starterOf({ initiator: { kind: "system" }, ext: { [COVE_EXT]: { from: actor("B") } } }, []), { main: true, replied: true })).toEqual({ ring: true, inbox: true });
});

test("durable outbox retries an offline recipient and a lost reply with one id, even with two letters in a turn", async () => {
  for (const id of ["one", "two"]) {
    await delegate("A", "B", id);
    await turn("B", id, "t", "failed", "z".repeat(2300));
  }
  await summary("A", "working");
  expect(await processInput("B", "one")).toBe("again");
  expect(sent).toHaveLength(0);
  await summary("A", "idle");
  answer = { kind: "unreachable" };
  expect(await processInput("B", "one")).toBe("again");
  answer = { kind: "lost" };
  expect(await processInput("B", "one")).toBe("again");
  expect(sent[0]).toEqual(sent[1]);
  expect(JSON.stringify(sent[0])).toContain("failed");
  expect(JSON.stringify(sent[0])).toContain("cove read B");
  await turn("A", String(sent[1]?.input_id), "a2");
  expect(await processInput("B", "one")).toBe("done");
  expect(await processInput("B", "two")).toBe("done");
  expect(sent).toHaveLength(2);
});

test("acknowledged waits suppress only the matching turn, expiration restores delivery and an off input stays silent", async () => {
  await delegate("A", "B", "f", true, true);
  await turn("B", "f", "got");
  await delegate("A", "B", "s");
  await turn("B", "s", "timeout");
  await delegate("A", "B", "off", false);
  await turn("B", "off", "quiet");
  await reportWait(deps, actor("A"), { session: "B" });
  expect(await processInput("B", "s")).toBe("again");
  await reportWait(deps, actor("C"), { session: "B", received: "timeout" });
  await reportWait(deps, actor("A"), { session: "B", received: "got" });
  at += REPORT_WAIT_MS + 1;
  expect(await processInput("B", "f")).toBe("done");
  expect(await processInput("B", "off")).toBe("done");
  expect(sent).toHaveLength(0);
  expect(await processInput("B", "s")).toBe("done");
  expect(sent).toHaveLength(1);
});

test("waiting reports once to a replacement and an archived sender stays closed", async () => {
  await delegate("A", "B", "task");
  await turn("B", "task", "t", "running");
  expect(await processInput("B", "task")).toBe("again");
  await summary("B", "waiting");
  await deps.db.query("update sessions set archived_at=$1,replaced_by='C' where id='A'", [now]);
  expect(await processInput("B", "task")).toBe("again");
  expect(sent[0]?.session).toBe("C");
  expect(JSON.stringify(sent[0])).toContain("waiting");
  await deps.db.query("update sessions set archived_at=$1 where id='C'", [now]);
  await delegate("C", "B", "another");
  await turn("B", "another", "t2");
  expect(await processInput("B", "another")).toBe("done");
  expect(sent).toHaveLength(1);
});

test("a report waiting for an offline main can be collected by wait or redirected before delivery", async () => {
  await delegate("A", "B", "given");
  await turn("B", "given", "got");
  await delegate("A", "B", "another");
  await turn("B", "another", "next");
  answer = { kind: "unreachable" };
  for (const input of ["given", "another"]) expect(await processInput("B", input)).toBe("again");
  await reportWait(deps, actor("A"), { session: "B" });
  await reportWait(deps, actor("A"), { session: "B", received: "got" });
  answer = { kind: "ok", result: {} };
  await deps.db.query("update sessions set replaced_by='C',archived_at=$1 where id='A'", [now]);
  at += REPORT_WAIT_MS + 1;
  expect(await processInput("B", "given")).toBe("done");
  expect(await processInput("B", "another")).toBe("again");
  expect(await processInput("B", "another")).toBe("done");
  expect(sent.slice(2).map((p) => p.session)).toEqual(["C"]);
});

test("a wait on an individual failed input suppresses the failure letter", async () => {
  await delegate("A", "B", "given", true, true);
  await deps.db.query("insert into abp_events values('B',1,1,$1)", [JSON.stringify({ event: { input: { id: "given", state: "failed" } } })]);
  await reportWait(deps, actor("A"), { session: "B", input_id: "given", received: "given" });
  at += REPORT_WAIT_MS + 1;
  expect(await processInput("B", "given")).toBe("done");
  expect(sent).toHaveLength(0);
});

async function letter(input: string, state: string, updatedAt: string) {
  await deps.db.query("insert into abp_events values('B',1,$1,$2)", [++seq, JSON.stringify({ event: { input: { id: input, state, updated_at: updatedAt } } })]);
}
async function close(session: string, closed = now) {
  await deps.db.query("update sessions set archived_at=$2 where id=$1", [session, closed]);
}
const later = (minutes: number) => new Date(Date.parse(now) + minutes * 60_000).toISOString();
const bodies = () => sent.map((p) => JSON.stringify(p.parts));

test("closing a session whose last result arrived says nothing about letters it could not match before", async () => {
  for (const input of ["one", "two", "last"]) await delegate("A", "B", input);
  for (const input of ["one", "two"]) await letter(input, "unknown", later(1));
  await turn("B", "last", "t", "completed", "answer", later(2));
  expect(await processInput("B", "last")).toBe("done");
  for (const input of ["one", "two"]) expect(await processInput("B", input)).toBe("again");
  await close("B");
  for (const input of ["one", "two"]) expect(await processInput("B", input)).toBe("done");
  expect(bodies()).toHaveLength(1);
  expect(bodies()[0]).toContain("completed");
});

test("letters without a known outcome share one unconfirmed report per closing", async () => {
  for (const input of ["last", "one", "two"]) await delegate("A", "B", input);
  await delegate("C", "B", "other");
  await turn("B", "last", "t", "completed", "answer", later(1));
  expect(await processInput("B", "last")).toBe("done");
  for (const input of ["one", "two", "other"]) await letter(input, "unknown", later(2));
  await close("B");
  for (const input of ["one", "two", "other"]) expect(await processInput("B", input)).toBe("done");
  expect(sent.map((p) => p.session)).toEqual(["A", "A", "C"]);
  for (const body of bodies().slice(1)) expect(body).toMatch(/— unconfirmed\..*cove read B/);
  await close("B", later(5));
  await delegate("A", "B", "three");
  await letter("three", "unknown", later(4));
  expect(await processInput("B", "three")).toBe("done");
  expect(sent).toHaveLength(4);
});

test("a later turn that was not reported to the sender does not hide an unmatched letter", async () => {
  await delegate("A", "B", "one");
  await letter("one", "unknown", later(1));
  await turn("B", "typed", "t", "completed", "answer", later(2));
  await close("B");
  expect(await processInput("B", "one")).toBe("done");
  expect(bodies()[0]).toContain("unconfirmed");
});

test("letters someone else took back give their sender one report, and none for what the sender took back itself", async () => {
  for (const input of ["one", "two", "own"]) await delegate("A", "B", input);
  await delegate("C", "B", "other");
  for (const input of ["one", "two", "own", "other"])
    await deps.db.query("insert into abp_events values('B',1,$1,$2)", [++seq, JSON.stringify({ event: { input: { id: input, state: "cancelled", returned: true, updated_at: now } } })]);
  await takenBack(deps.db, "B", "A", ["own", "other"]);
  for (const input of ["one", "two", "other"]) expect(await processInput("B", input)).toBe("again");
  at += REPORT_WITHDRAWN_MS;
  for (const input of ["one", "two", "own", "other"]) expect(await processInput("B", input)).toBe("done");
  expect(sent.map((p) => p.session)).toEqual(["A", "C"]);
  for (const body of bodies()) expect(body).toMatch(/— withdrawn\..*taken back before the agent read it/);
  // A report that is taken back has nobody waiting for an answer to it.
  await delegate("A", "B", "report/r");
  await letter("report/r", "cancelled", later(-60));
  expect(await processInput("B", "report/r")).toBe("done");
  expect(sent).toHaveLength(2);
});

test("a letter whose text went back into the composer is reported once that draft was sent or given up", async () => {
  for (const input of ["sent", "dropped"]) await delegate("A", "B", input);
  const at0 = at;
  await letter("sent", "cancelled", later(0));
  await letter("dropped", "cancelled", later(0));
  for (const input of ["sent", "dropped"]) expect(await processInput("B", input)).toBe("again");
  // The message names the letter, which itself stays cancelled.
  await turn("B", "sent", "t");
  await letter("sent", "cancelled", later(0));
  expect(await processInput("B", "sent")).toBe("done");
  expect(bodies()).toHaveLength(1);
  expect(bodies()[0]).toContain("completed");
  at = at0 + REPORT_DRAFT_MS;
  expect(await processInput("B", "dropped")).toBe("done");
  expect(bodies()[1]).toContain("withdrawn");
  expect(sent).toHaveLength(2);
});

test("a letter that never reached the agent is still reported as failed, with the reason", async () => {
  await delegate("A", "B", "refused");
  await letter("refused", "failed", later(1));
  expect(await processInput("B", "refused")).toBe("done");
  await delegate("A", "B", "lost");
  await close("B");
  expect(await processInput("B", "lost")).toBe("done");
  expect(sent).toHaveLength(2);
  for (const body of bodies()) expect(body).toMatch(/— failed\..*did not reach the agent/);
});

test("moving main holds reports until failure or successful redirection", async () => {
  for (const replaced of [false, true]) {
    const id = "step-" + replaced;
    await delegate("A", "B", id);
    await turn("B", id, id);
    const release = beginMove(deps.db, "A", device);
    const before = sent.length;
    expect(await processInput("B", id)).toBe("again");
    expect(sent).toHaveLength(before);
    if (replaced) await deps.db.query("update sessions set replaced_by='C' where id='A'");
    release();
    if (replaced) expect(await processInput("B", id)).toBe("again");
    expect(await processInput("B", id)).toBe("done");
    expect(sent.at(-1)?.session).toBe(replaced ? "C" : "A");
  }
});

async function finish(session: string, id: string) {
  await deps.db.query("update abp_turns set turn=$3 where session=$1 and id=$2", [session, id, JSON.stringify({ id, status: "completed" })]);
  await summary(session, "idle");
}
test("each question gets one waiting report and the same turn still reports its end", async () => {
  await delegate("A", "B", "letter");
  await turn("B", "letter", "t", "running");
  for (const offset of [0, 1000]) {
    await summary("B", "waiting", new Date(at + offset).toISOString());
    expect(await processInput("B", "letter")).toBe("again");
    expect(await processInput("B", "letter")).toBe("again");
    await summary("B", "working");
    expect(await processInput("B", "letter")).toBe("again");
  }
  await finish("B", "t");
  expect(await processInput("B", "letter")).toBe("done");
  expect(sent.map((p) => JSON.stringify(p).includes("waiting"))).toEqual([true, true, false]);
  expect(new Set(sent.map((p) => p.input_id)).size).toBe(3);
});
for (const individual of [true, false])
  test((individual ? "send --wait" : "wait") + " sees one question and still gets the final answer", async () => {
    const input = individual ? { input_id: "letter" } : {};
    await delegate("A", "B", "letter", true, individual);
    await turn("B", "letter", "t", "running");
    await summary("B", "waiting");
    await reportWait(deps, actor("A"), { session: "B", ...input });
    const read = await readLetter(deps.db, "B", "letter", false);
    if (!read.ok) throw new Error("read failed");
    const phase = read.value.result.waiting_phase;
    await reportWait(deps, actor("A"), { session: "B", ...input, received: individual ? "letter" : "t", phase });
    at += REPORT_WAIT_MS + 1;
    await processInput("B", "letter");
    expect(sent).toHaveLength(0);
    await finish("B", "t");
    expect(await processInput("B", "letter")).toBe("done");
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0])).toContain("completed");
  });

test("one report per delegator per turn, including both branches after a continuation", async () => {
  for (const [from, input] of [
    ["A", "one"],
    ["C", "two"],
    ["A", "three"],
  ] as const) {
    await delegate(from, "B", input);
    await turn("B", input, "shared");
  }
  await delegate("B", "A", "nested");
  await turn("A", "nested", "child");
  for (const input of ["one", "three", "two"]) expect(await processInput("B", input)).toBe("done");
  expect(sent.map((p) => p.session).sort()).toEqual(["A", "C"]);
  expect(await processInput("A", "nested")).toBe("done");
  expect(sent[2]?.session).toBe("B");
  const report = String(sent[2]?.input_id);
  await turn("B", report, "continuation");
  expect(await processInput("B", report)).toBe("done");
  expect(
    sent
      .slice(3)
      .map((p) => p.session)
      .sort(),
  ).toEqual(["A", "C"]);
});

test("one sender's printed result cannot suppress the other sender's report", async () => {
  for (const sender of ["A", "C"]) {
    await delegate(sender, "B", sender, true, sender === "A");
    await turn("B", sender, "shared");
  }
  await reportWait(deps, actor("A"), { session: "B", received: "shared" });
  for (const input of ["A", "C"]) expect(await processInput("B", input)).toBe("done");
  expect(sent.map((p) => p.session)).toEqual(["C"]);
});

function hosted() {
  return new WatchedStore(
    deps.db,
    () => undefined,
    () => undefined,
    deps,
    () => undefined,
  );
}
test("an initial report includes the number of unfinished background tasks", async () => {
  await delegate("A", "B", "letter");
  await turn("B", "letter", "initial");
  await summary("B", "idle", now, 2);
  expect(await processInput("B", "letter")).toBe("done");
  expect(JSON.stringify(sent[0])).toContain("2 background");
});
test("a wake without a letter inherits all senders until a user turn intervenes", async () => {
  const store = hosted();
  for (const sender of ["A", "C"]) {
    await delegate(sender, "B", sender);
    await turn("B", sender, "initial");
  }
  const wake = (id: string) => ({ id, pos: ++seq, status: "completed" as const, initiator: { kind: "system" as const }, started_at: now, ended_at: now });
  const first = wake("wake1");
  await store.putTurn("B", 1, first);
  await store.putTurn("B", 1, first);
  expect(await processInput("B", "wake/1/wake1")).toBe("done");
  expect(sent.map((p) => p.session).sort()).toEqual(["A", "C"]);
  await store.writeBatch("B", [{ type: "store_turn", session: "B", epoch: 1, turn: wake("wake2") }]);
  expect(await processInput("B", "wake/1/wake2")).toBe("done");
  expect(
    sent
      .slice(2)
      .map((p) => p.session)
      .sort(),
  ).toEqual(["A", "C"]);
  await turn("B", "typed", "user");
  await store.putTurn("B", 1, wake("wake3"));
  expect(await getJobByKey(deps.db, "turn_report", JSON.stringify(["B", "wake/1/wake3"]))).toBeUndefined();
});

test("a wait on the second letter holds the merged report even when the first job runs first", async () => {
  for (const input of ["first", "second"]) {
    await delegate("A", "B", input, true, input === "second");
    await turn("B", input, "merged");
  }
  expect(await processInput("B", "first")).toBe("again");
  expect(sent).toHaveLength(0);
  await reportWait(deps, actor("A"), { session: "B", input_id: "second", received: "second" });
  at += REPORT_WAIT_MS + 1;
  for (const input of ["first", "second"]) expect(await processInput("B", input)).toBe("done");
  expect(sent).toHaveLength(0);
});

test("delayed questions stay ahead of the final result regardless of delivery id order", async () => {
  await delegate("A", "B", "letter");
  await turn("B", "letter", "t", "running");
  await summary("A", "working");
  await summary("B", "waiting");
  let number = 3;
  const reordered = { ...deps, newId: () => "report-id-" + --number };
  const job = await getJobByKey(deps.db, "turn_report", JSON.stringify(["B", "letter"]));
  if (!job) throw new Error("missing job");
  expect((await reportJobHandlers(reordered).turn_report(job)).kind).toBe("again");
  await finish("B", "t");
  await summary("A", "idle");
  expect((await reportJobHandlers(reordered).turn_report(job)).kind).toBe("done");
  expect(sent.map((p) => JSON.stringify(p).includes("waiting"))).toEqual([true, false]);
});
