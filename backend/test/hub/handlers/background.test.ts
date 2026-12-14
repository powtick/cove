import { expect, test } from "bun:test";
import { EventEnvelopeSchema, type Interaction, type SessionState } from "@agent-bridge/protocol";
import { PostgresAbpStore } from "../../../src/hub/db/abp-store/store.js";
import { listSessions } from "../../../src/hub/db/repos/sessions.js";
import { monitorEvents } from "../../../src/hub/handlers/background.js";
import { sessionViews } from "../../../src/hub/handlers/sessions.js";
import { backgroundSummary, monitorText, taskLines } from "../../../src/ops/background.js";
import { MONITOR_EVENT_MAX_CHARS, TASK_OUTPUT_MAX_CHARS } from "../../../src/shared/constants.js";
import { workItems } from "../../contract/background-fixture.js";
import { ids, now } from "../../contract/fixtures.js";
import { hubDatabaseTemplate } from "../../contract/hub-database.js";
import { useDatabaseTemplate } from "../../db/database.js";

const openDatabase = useDatabaseTemplate(hubDatabaseTemplate);
const special = "a\0b\ud800🙂\\u0000";
const state: SessionState = {
  presence: "live",
  activity: "idle",
  since: now,
  fresh: true,
  subagents: [
    { id: "top", depth: 1, status: "running" },
    { id: "child", depth: 2, parent: "top", status: "running" },
    { id: "foreground", status: "running" },
    { id: "prior", status: "completed" },
  ],
  background: {
    incomplete: true,
    count: 3,
    tasks: [
      { id: "top", kind: "subagent" },
      { id: "nested", kind: "monitor", parent: "child" },
      { id: "timer", kind: "schedule" },
    ],
    ended: [{ id: "shell", parent: "child", kind: "shell", status: "completed", exit_code: 2 }],
  },
};

test("an idle session has three shell rows after its three foreground agents finish, six while they run", () => {
  const tasks = ["one", "two", "three"].map((id) => ({ id, kind: "shell" }));
  const agents = ["a", "b", "c"].map((id) => ({ id, depth: 1, status: "running" }));
  const live = { ...state, subagents: agents, background: { count: 3, tasks, incomplete: true } };
  expect(backgroundSummary(live, false)).toEqual({ count: 6, status: "running" });
  expect(backgroundSummary(live, true)).toEqual({ count: 6, status: "waiting" });
  const done = agents.map((agent) => ({ ...agent, status: "completed", ended_at: now }));
  expect(backgroundSummary({ ...live, subagents: done }, false)).toEqual({ count: 3, status: "running" });
});

test("known outer rows determine the count even with a partial or contradictory ABP total", () => {
  const partial: SessionState = { ...state, background: { count: 1, incomplete: true }, subagents: [{ id: "bg", status: "running", depth: 1 }] };
  expect(backgroundSummary(partial, false)).toEqual({ count: 1, status: "running" });
  for (const incomplete of [true, false]) {
    for (const count of [undefined, 0, 2, 19]) {
      const background = { tasks: state.background!.tasks, incomplete, ...(count !== undefined && { count }) };
      expect(backgroundSummary({ ...state, background }, false)).toEqual({ count: 3, status: "running" });
    }
  }
});

test("an ended or nested agent cannot reappear through its task, or vice versa", () => {
  const subagents = [...state.subagents!, { id: "cancelled", status: "cancelled", depth: 1 }, { id: "end", status: "running", ended_at: now, depth: 1 }];
  const background = {
    tasks: [
      ...["prior", "child", "end", "cancelled", "background"].map((id) => ({ id, kind: "subagent" })),
      { id: "monitor", kind: "monitor" },
      { id: "timer", kind: "schedule" },
      { id: "job", kind: "task" },
    ],
    ended: [{ id: "foreground", kind: "subagent", status: "completed" }],
  };
  expect(backgroundSummary({ ...state, subagents, background }, false)).toEqual({ count: 5, status: "running" });
  const nested = { ...state, subagents: [{ id: "child", depth: 2, status: "running" }], background: { tasks: [{ id: "j", kind: "task", parent: "child" }] } };
  expect(backgroundSummary(nested, false)).toEqual({ count: 0 });
  expect(backgroundSummary({ ...state, subagents: [{ id: "failed", status: "failed" }], background: {} }, false)).toEqual({ count: 0, status: "failed" });
});

test("the list drops rows with an end time or failed exit and merges parent facts from tracked agents", () => {
  const subagents = ["nested", "ended", "live"].map((id) => ({ id, status: "running" }));
  const background = {
    incomplete: true,
    tasks: [
      { id: "nested", kind: "subagent", parent: "outer" },
      { id: "ended", kind: "subagent", ended_at: now },
      { id: "stopped", kind: "monitor", ended_at: now },
      { id: "failed", kind: "shell", exit_code: 1 },
      { id: "expired", kind: "schedule" },
    ],
    ended: [{ id: "expired", kind: "schedule", status: "completed" }],
  };
  expect(backgroundSummary({ ...state, subagents, background }, false)).toEqual({ count: 1, status: "running" });
  expect(backgroundSummary({ ...state, subagents: [], background: { tasks: [{ id: "failed", kind: "shell", exit_code: 1 }] } }, false)).toEqual({ count: 0, status: "failed" });
});

test("session rows keep running after a nested failure and prioritize pending agent cards", async () => {
  await using database = await openDatabase();
  const { db } = database;
  const store = new PostgresAbpStore(db);
  const rows = await listSessions(db, { archived: false, limit: 10 });
  const summary = rows.find((r) => r.id === ids.session)!.summary;
  summary.state = state;
  summary.pending_interactions = 1;
  await store.putSummary(summary);
  const view = async () => (await sessionViews(db, await listSessions(db, { archived: false, limit: 10 }))).find((v) => v.summary.id === ids.session)!;
  const card: Interaction = {
    id: "request",
    occurrence: "once",
    rev: 1,
    turn: "t",
    kind: "permission",
    title: "Allow?",
    prompt: special,
    state: "pending",
    answerable: ["client"],
    created_at: now,
    options: [],
    source: { decoder: "fixture", decoder_version: "1", channel: "hook" },
  };
  await store.putInteraction(ids.session, 1, card);
  expect((await view()).background).toEqual({ count: 3, status: "running" });
  for (const kind of ["permission", "question", "form", "plan_approval", "dialog"]) {
    await store.putInteraction(ids.session, 1, { ...card, kind, subagent: { id: "child", name: "Child" } });
    expect(await view()).toMatchObject({ background: { count: 3, status: "waiting" }, summary: { state } });
  }
  await store.putInteraction(ids.session, 2, card);
  expect((await view()).background).toEqual({ count: 3, status: "running" });
  expect(backgroundSummary({ ...state, background: { count: 0 }, subagents: [{ id: "inactive", status: "completed" }] }, false)).toEqual({ count: 0 });
  expect(backgroundSummary({ ...state, background: { tasks: [{ id: "a", kind: "shell" }] }, subagents: [] }, false)).toEqual({ count: 1, status: "running" });
});

test("bounded text handles missing output, ANSI, and surrogate pairs at each cut", () => {
  expect(taskLines({ id: "job", kind: "task" })).toEqual([]);
  const last = "x".repeat(TASK_OUTPUT_MAX_CHARS - 1);
  expect(taskLines({ id: "job", kind: "task", last_line: "🙂" + last })).toEqual([last]);
  const first = "y".repeat(MONITOR_EVENT_MAX_CHARS - 1);
  expect(monitorText(first + "🙂")).toBe(first);
});

test("background indexes preserve ABP text even when JSON contains NUL, lone surrogates or literal escapes", async () => {
  await using database = await openDatabase();
  const { db } = database;
  const store = new PostgresAbpStore(db);
  const session = ids.secondSession;
  const item = { ...workItems[1]!, id: "watch-4", pos: 8, body: { type: "background_event", kind: "monitor", task: "watch", seq: 4, text: special } };
  await store.putItem(session, 1, item);
  const envelope = EventEnvelopeSchema.parse({ session, epoch: 1, seq: 1, event: { type: "item_added", item } });
  await store.appendEvent(session, envelope);
  expect(await store.readEvents(session, 1)).toEqual([envelope]);
  expect((await store.readTurns(session, 1, { limit: 1 })).items).toContainEqual(item);
  expect(await monitorEvents(db, { session, task: "watch", limit: 1 })).toMatchObject({ ok: true, value: { result: { items: [{ id: item.id, seq: 4, text: special }] } } });
});
