import { describe, expect, test } from "bun:test";
import type { Turn as AbpTurn, Item, SessionSnapshot, TodoEntry } from "@agent-bridge/protocol";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { SessionFeed } from "../src/renderer/src/data/feed";
import { startHubData } from "../src/renderer/src/data/hub";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const IDLE = "0190a8f0-0000-7000-8000-000000000204";
const SOURCE = { decoder: "agy", decoder_version: "1.1.6", channel: "transcript" } as const;
const ctx = { hubId: HUB_ID, deviceName: () => "" };

async function baseSnapshot(): Promise<SessionSnapshot> {
  const wire = new MockWire();
  const runtime = startHubData({ bridge: new MockBridge(wire, domainInfo()), clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  const feed = new SessionFeed(runtime);
  runtime.onEngine((hubId, output) => feed.onEngine(hubId, output));
  await runtime.refresh();
  await wire.settle();
  feed.open(HUB_ID, IDLE);
  await wire.settle();
  const snap = feed.store.getState().snapshot;
  if (!snap) throw new Error("no snapshot");
  return {
    ...snap,
    session: {
      ...snap.session,
      archived_at: undefined,
      todos: undefined,
      state: { ...snap.session.state, presence: "live", activity: "working", turn: "t-1", error: undefined, startup_blocked: undefined },
    },
    interactions: [],
    inputs: [],
    turns: [{ id: "t-1", pos: 1, initiator: { kind: "user" }, status: "running", started_at: snap.session.created_at }],
    items: [
      {
        id: "u-1",
        turn: "t-1",
        pos: 1,
        rev: 1,
        actor: { kind: "user" },
        created_at: snap.session.created_at,
        final: true,
        fallback: "fix reconnect",
        body: { type: "user_message", text: "fix reconnect", origin: "client" },
        source: SOURCE,
      },
    ],
  };
}

function todoToolItem(id: string, pos: number, entries: TodoEntry[], status: "completed" | "failed" | "running" = "completed", at = "2026-12-11T09:00:01.000Z"): Item {
  return {
    id,
    turn: "t-1",
    pos,
    rev: 1,
    actor: { kind: "agent" },
    created_at: at,
    final: status !== "running",
    fallback: "Updated steps",
    body: {
      type: "tool_call",
      call_id: id,
      name: "update_steps",
      kind: "todo",
      title: "Updated steps",
      status,
      input: {},
      content: [{ type: "todo", entries }],
    },
    source: SOURCE,
  };
}

describe("docked step checklist projection from Session.todos and todo tool calls", () => {
  test("projects active steps from Session.todos outside pagination, keeping inline todo history rows", async () => {
    const base = await baseSnapshot();
    const entries: TodoEntry[] = [
      { text: "Reproduce duplicate messages", status: "completed" },
      { text: "Deduplicate by item id", status: "in_progress" },
      { text: "Verify reconnect behavior", status: "pending" },
      { text: "Summarize test results", status: "pending" },
    ];
    // Simulate pagination where the todo item itself is not in snapshot.items, only `session.todos.turn` names the running turn.
    const paged: SessionSnapshot = {
      ...base,
      session: {
        ...base.session,
        todos: { entries, item: "old-paged-item", turn: "t-1", updated_at: base.session.created_at },
      },
    };
    const pagedView = timelineOf(paged, ctx).transcript;
    expect(pagedView.steps).toEqual({
      itemId: "old-paged-item",
      turnId: "t-1",
      entries: [
        { text: "Reproduce duplicate messages", status: "completed" },
        { text: "Deduplicate by item id", status: "in_progress" },
        { text: "Verify reconnect behavior", status: "pending" },
        { text: "Summarize test results", status: "pending" },
      ],
      completed: 1,
      total: 4,
      currentIndex: 1,
      currentTitle: "Deduplicate by item id",
    });

    // When todo tool calls are in the page, each keeps its compact inline timeline row alongside the docked checklist.
    const withTools: SessionSnapshot = {
      ...paged,
      items: [...base.items, todoToolItem("step-1", 2, [{ text: "Reproduce duplicate messages", status: "in_progress" }]), todoToolItem("step-2", 3, entries)],
    };
    const view = timelineOf(withTools, ctx).transcript;
    expect(view.steps?.currentIndex).toBe(1);
    expect(view.turns[0]?.steps?.map((s) => s.tool)).toEqual(["todo", "todo"]);
  });

  test("empty snapshot clears checklist; all-terminal steps remove checklist while turn keeps streaming", async () => {
    const base = await baseSnapshot();
    const cleared: SessionSnapshot = {
      ...base,
      session: { ...base.session, todos: { entries: [], item: "step-clear", turn: "t-1", updated_at: base.session.created_at } },
    };
    expect(timelineOf(cleared, ctx).transcript.steps).toBeUndefined();

    const allEnded: SessionSnapshot = {
      ...base,
      session: {
        ...base.session,
        todos: {
          entries: [
            { text: "Step 1", status: "completed" },
            { text: "Step 2", status: "failed" },
            { text: "Step 3", status: "skipped" },
            { text: "Step 4", status: "cancelled" },
          ],
          item: "step-done",
          turn: "t-1",
          updated_at: base.session.created_at,
        },
      },
      items: [
        ...base.items,
        todoToolItem("step-done", 2, [
          { text: "Step 1", status: "completed" },
          { text: "Step 2", status: "failed" },
        ]),
        {
          id: "reply-1",
          turn: "t-1",
          pos: 3,
          rev: 1,
          actor: { kind: "agent" },
          created_at: base.session.created_at,
          final: false,
          fallback: "Streaming answer...",
          body: { type: "agent_message", text: "Streaming answer..." },
          source: SOURCE,
        },
      ],
    };
    const result = timelineOf(allEnded, ctx).transcript;
    expect(result.steps).toBeUndefined();
    // Removing steps must NOT collapse or end the still-running turn.
    expect(result.turns[0]?.terminal).toBe(false);
    expect(result.turns[0]?.live).toBe(true);
    expect(result.turns[0]?.steps?.[0]?.tool).toBe("todo");
  });

  test("owning turn terminal state removes checklist even with unfinished entries; waiting on plan keeps it", async () => {
    const base = await baseSnapshot();
    const entries: TodoEntry[] = [
      { text: "Draft plan", status: "completed" },
      { text: "Implement fix", status: "in_progress" },
    ];
    const withTodo: SessionSnapshot = {
      ...base,
      session: { ...base.session, todos: { entries, item: "step-1", turn: "t-1", updated_at: base.session.created_at } },
    };

    // Waiting on an open plan_approval interaction: turn is non-terminal, checklist stays visible and independent of plan card.
    const waitingPlan: SessionSnapshot = {
      ...withTodo,
      session: { ...withTodo.session, state: { ...withTodo.session.state, activity: "waiting", waiting_on: "plan_approval" } },
      interactions: [
        {
          id: "plan-1",
          occurrence: "1",
          rev: 1,
          turn: "t-1",
          kind: "plan_approval",
          title: "Approve plan",
          prompt: "# Plan\nShip it",
          state: "pending",
          answerable: ["client"],
          options: [{ id: "approve", label: "Approve", kind: "approve" }],
          created_at: base.session.created_at,
          source: SOURCE,
        },
      ],
    };
    const waitingView = timelineOf(waitingPlan, ctx).transcript;
    expect(waitingView.pending?.kind).toBe("plan");
    expect(waitingView.steps?.currentTitle).toBe("Implement fix");

    // Turn finishes (completed / interrupted / failed) -> checklist is removed.
    for (const status of ["completed", "interrupted", "failed"] as AbpTurn["status"][]) {
      const ended: SessionSnapshot = {
        ...withTodo,
        turns: [{ id: "t-1", pos: 1, initiator: { kind: "user" }, status, started_at: base.session.created_at, ended_at: base.session.created_at }],
      };
      expect(timelineOf(ended, ctx).transcript.steps).toBeUndefined();
    }
  });

  test("fallback reads only completed todo tool calls and ignores failed or running calls", async () => {
    const base = await baseSnapshot();
    const snap: SessionSnapshot = {
      ...base,
      items: [
        ...base.items,
        todoToolItem("step-ok", 2, [
          { text: "First", status: "completed" },
          { text: "Second", status: "in_progress" },
        ]),
        todoToolItem("step-fail", 3, [{ text: "Broken", status: "in_progress" }], "failed"),
        todoToolItem("step-running", 4, [{ text: "Uncommitted", status: "in_progress" }], "running"),
      ],
    };
    expect(timelineOf(snap, ctx).transcript.steps).toMatchObject({
      itemId: "step-ok",
      currentTitle: "Second",
      completed: 1,
      total: 2,
    });
  });
});
