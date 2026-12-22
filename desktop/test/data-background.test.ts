import { expect, test } from "bun:test";
import { JsonObjectSchema, type SessionPatch } from "@agent-bridge/protocol";
import { encodeFrame, encodeMessage, FrameKind, notification } from "@agent-bridge/wire";
import { thread } from "../src/renderer/src/background/transcript";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { backgroundFixture, context } from "./background-fixture";

test("a wake starts a turn, a notification inside the first turn does not; each launch belongs to one level", async () => {
  const snap = (await backgroundFixture()).snapshot();
  const { work, transcript } = timelineOf(snap, context);
  expect(transcript.turns).toHaveLength(2);
  expect(transcript.turns[0]?.wake).toBeUndefined();
  expect(transcript.turns[1]?.wake?.source).toBe("failed");
  if (!work) throw new Error("no session index");
  expect(work.byId.get("review")?.request?.subagent?.id).toBe("inner");
  expect(work.sections.flatMap((g) => g.rows).map((e) => e.id)).toEqual(["review", "index", "serve", "ci"]);
  expect(work.count).toBe(4);
  expect(work.byId.get("done")?.active).toBe(false);
  expect(work.byId.get("failed")?.failed).toBe(true);
  expect(transcript.turns[1]?.steps).toMatchObject([{ background: "review", agentCard: true }]);
  expect(thread(work, work.byId.get("review")!)[0]?.steps).toMatchObject([{ background: "inner", agentCard: true }]);
  expect(thread(work, work.byId.get("inner")!)[0]?.steps).toMatchObject([{ background: "nested" }]);
});

test("a creation following a child's tool belongs only to that child and precedes its next message", async () => {
  const snap = (await backgroundFixture()).snapshot();
  const end = snap.items.at(-1)!;
  snap.items.push({ ...end, id: "more", pos: end.pos + 1, created_at: "2026-12-05T10:29:26Z", body: { type: "user_message", origin: "client", text: "review more" } });
  const created = [{ id: "hub/child", at: "2026-12-05T10:29:25Z" }];
  const { work, transcript } = timelineOf(snap, { ...context, created });
  expect(transcript.turns.flatMap((t) => t.steps ?? []).filter((s) => s.tool === "create")).toEqual([]);
  expect(transcript.turns).toHaveLength(2);
  if (!work) throw new Error("no session index");
  const turns = thread(work, work.byId.get("inner")!);
  expect(turns[0]?.steps?.at(-1)).toMatchObject({ tool: "create", session: "hub/child" });
  expect(turns[1]?.text).toBe("review more");
  expect(turns[1]?.steps).toEqual([]);
});

test("a child's thinking keeps only its own text and says how long it took", async () => {
  const snap = (await backgroundFixture()).snapshot();
  const end = snap.items.at(-1)!;
  const thought = (id: string, second: number, body: object) => {
    const item = { ...end, id, pos: end.pos + second, created_at: `2026-12-05T10:30:0${second}Z`, fallback: "Thinking" };
    snap.items.push({ ...item, body: { type: "reasoning", summary: false, ...body } });
  };
  thought("empty", 1, { redacted: true });
  thought("full", 3, { text: "Weighing it" });
  thought("summary", 6, { text: "Reading the config", summary: true });
  thought("timed", 7, { redacted: true, summary: true, duration_ms: 900 });
  thought("latest", 8, { redacted: true });
  const child = snap.session.state.subagents!.find((a) => a.id === "inner")!;
  const steps = () => {
    const { work } = timelineOf(snap, context);
    if (!work) throw new Error("no session index");
    return thread(work, work.byId.get("inner")!)[0]?.steps?.slice(-5);
  };
  const done = [
    { id: "empty", thinking: "", ms: 2000, running: false },
    { id: "full", thinking: "Weighing it", ms: 3000, running: false },
    { id: "summary", thinking: "Reading the config", summary: true, ms: 1000 },
    { id: "timed", thinking: "", ms: 900 },
  ];
  expect(steps()).toMatchObject([...done, { id: "latest", thinking: "", running: true, since: "2026-12-05T10:30:08Z" }]);
  Object.assign(child, { status: "completed", ended_at: "2026-12-05T10:30:12Z" });
  expect(steps()).toMatchObject([...done, { id: "latest", ms: 4000, running: false }]);
});

test("capabilities, nested urgency, indexed-only agents, non-stoppable mirrors and unknown targets", async () => {
  const { snapshot } = await backgroundFixture();
  const snap = snapshot();
  const state = snap.session.state;
  const agent = state.subagents!.find((a) => a.id === "review")!;
  const mirror = state.background!.tasks!.find((t) => t.id === "review")!;
  mirror.stoppable = false;
  const work = timelineOf(snap, context).work!;
  expect(work.canStop(work.byId.get(agent.id))).toBe(false);
  expect(work.composer(work.byId.get(agent.id))).toBe("queue");
  expect(work.byId.get(agent.id)?.dot).toBe("wait");
  expect(work.sections[0]?.rows.filter((e) => e.id === agent.id)).toHaveLength(1);
  delete snap.interactions[0]!.subagent;
  state.background!.tasks = state.background!.tasks!.filter((t) => t !== mirror);
  const free = timelineOf(snap, context).work!;
  expect(free.canStop(free.byId.get(agent.id))).toBe(true);
  expect(free.byId.get(agent.id)?.request).toBeUndefined();
  state.background!.ended = [];
  const fallback = timelineOf(snap, context).transcript.turns.at(-1)?.wake;
  expect(fallback?.source).toBeUndefined();
  expect(fallback?.text).toBeTruthy();
  const bulk = timelineOf(snapshot("codex"), context).work!;
  expect(bulk.composer(bulk.byId.get("review"))).toBeUndefined();
  expect(bulk.shells.length).toBeGreaterThan(0);
  const schedule = timelineOf(snapshot("agy"), context);
  expect(schedule.transcript.turns.at(-1)?.wake?.key).toBe("scheduleFired");
  expect(schedule.work?.byId.get("daily")?.group).toBe("schedule");
});

test("streamed child replies, user messages and plan documents stay in their own thread", async () => {
  const snap = (await backgroundFixture()).snapshot();
  const last = snap.items.at(-1)!;
  snap.items.push({ ...last, id: "live", pos: last.pos + 1, body: { type: "agent_message", text: "start" } });
  const result = timelineOf(snap, { ...context, streams: { live: "continued" } });
  const work = result.work!;
  expect(thread(work, work.byId.get("inner")!).at(-1)?.reply).toContainEqual({ md: "continued" });
  expect(result.transcript.turns.at(-1)?.reply ?? []).toEqual([]);
  const request = snap.interactions[0]!;
  request.kind = "plan_approval";
  delete request.subject;
  const parent = snap.items.find((i) => i.id === "call-review")!;
  snap.items.push({ ...parent, id: "plan", pos: last.pos + 2, body: { type: "plan_document", text: "main", status: "proposed" } });
  expect(timelineOf(snap, context).transcript.pending).toMatchObject({ kind: "plan", markdown: request.prompt });
  snap.items.push({ ...last, id: "sub-plan", turn: request.turn, pos: last.pos + 3, body: { type: "plan_document", text: "child", status: "proposed" } });
  expect(timelineOf(snap, context).transcript.pending).toMatchObject({ kind: "plan", markdown: "child" });
});

test("the ABP engine applies state and capability patches: partial lists count the retained rows once", async () => {
  const { wire, runtime, feed, snapshot } = await backgroundFixture();
  const { session } = snapshot();
  const link = runtime.link(context.hubId)!;
  function patch(patch: SessionPatch) {
    const { seq, epoch } = feed.store.getState().snapshot!.cursor;
    const params = { session: session.id, epoch, seq: seq + 1, event: { type: "session_updated", patch } };
    link.onFrame(wire.link, encodeFrame(FrameKind.Rpc, 0, encodeMessage(notification("session/event", JsonObjectSchema.parse(params)))));
    const current = feed.store.getState().snapshot!;
    expect(current.cursor.seq).toBe(seq + 1);
    return timelineOf(current, context).work!;
  }
  const { state, capabilities } = session;
  const work = patch({ state, capabilities });
  expect(work.byId.get("review")?.displayName).toBeTruthy();
  expect(work.count).toBe(4);
  expect(work.composer(work.byId.get("review"))).toBe("queue");
  expect(work.canStop(work.byId.get("serve"))).toBe(true);
  const only = state.background!.tasks!.filter((t) => t.id === "ci");
  const partial = patch({ state: { ...state, background: { tasks: only, incomplete: true } }, capabilities: {} });
  expect(partial.byId.get("serve")?.active).toBe(true);
  expect(partial.canStop(partial.byId.get("serve"))).toBe(false);
  expect(partial.composer(partial.byId.get("review"))).toBeUndefined();
  expect(partial.count).toBe(4);
  const counted = patch({ state: { ...state, background: { incomplete: true, count: 9, tasks: only } } });
  expect(counted.count).toBe(4);
  const ended = patch({ state: { ...state, background: { incomplete: true, count: 0, tasks: only, ended: [{ id: "serve", kind: "shell", status: "cancelled" }] } } });
  expect(ended.sections.flatMap((g) => g.rows).map((e) => e.id)).toEqual(["review", "index", "ci"]);
  expect(ended.count).toBe(3);
  const last = patch({ state: { ...state, subagents: [], background: { tasks: only, ended: [{ id: "serve", kind: "shell", status: "cancelled" }] } } });
  expect(last.byId.get("serve")).toMatchObject({ active: false, status: "cancelled" });
  expect(last.byId.has("review")).toBe(false);
  expect(last.count).toBe(1);
});
