import { expect, test } from "bun:test";
import { backgroundOf, defineAgent, TurnTracker } from "@agent-bridge/adapter";
import echo from "@agent-bridge/adapter-echo";
import { type BackgroundStopParams, type BackgroundTask, EPOCH, type Event, MAX_ENDED_TASKS, type SessionState } from "@agent-bridge/protocol";

import { echoScript, World } from "../src/index.js";

test("the decoder helpers keep task details, count direct children and retain only the newest ended tasks", () => {
  const tasks = new Map<string, Omit<BackgroundTask, "id">>([
    ["outer", { kind: "subagent", status: "running" }],
    ["inner", { kind: "subagent", parent: "outer" }],
    ["watch", { kind: "monitor", events: 2, last_event_text: "updated", tool_call: "tool" }],
  ]);
  const ended = Array.from({ length: MAX_ENDED_TASKS + 1 }, (_, i) => ({ id: String(i), kind: "shell", status: "completed" }));
  const background = backgroundOf(tasks, ended)!;
  expect(background.count).toBe(2);
  expect(background.tasks?.at(-1)).toEqual({ id: "watch", ...tasks.get("watch")! });
  expect(background.ended).toEqual(ended.slice(0, -1));
  expect(backgroundOf(new Map(), ended)).toEqual({ count: 0, tasks: [], ended: background.ended });
});

test("a wake stays on its system turn through the end update", () => {
  const tracker = new TurnTracker();
  const wake = { kind: "monitor", task: "watch", event: "change" };
  expect(tracker.start(EPOCH, { wake })[0]).toMatchObject({ type: "turn_started", turn: { initiator: { kind: "system" }, wake } });
  expect(tracker.end(EPOCH, "completed")[0]).toMatchObject({ type: "turn_updated", turn: { wake } });
  tracker.start(EPOCH);
  expect(tracker.current?.wake).toBeUndefined();
});

test.each(["completed", "failed", "cancelled", "interrupted"])("child interactions follow their owner across parent completion (%s)", async (ending) => {
  const events: Event[] = [];
  const decoder = () => ({ version: "1", decode: () => ({ events: events.splice(0) }) });
  const agent = defineAgent({ ...echo, forms: { terminal: { ...echo.forms.terminal!, decoder } } });
  const world = new World({ adapters: [agent] });
  const session = await echoScript.start(world);
  const reader = await world.connect("reader");
  await reader.subscribe(session);
  const tracker = new TurnTracker();
  const state = (status: string): SessionState => ({
    presence: "live",
    activity: "waiting",
    fresh: true,
    since: EPOCH,
    subagents: [
      { id: "a", name: "same", status },
      { id: "b", name: "same", status: "running" },
    ],
  });
  events.push(...tracker.start(EPOCH), { type: "session_updated", patch: { state: state("running") } });
  for (const id of ["a", "b", "unlisted", "parent"]) {
    events.push({
      type: "interaction_opened",
      interaction: {
        id,
        turn: tracker.current!.id,
        kind: "question",
        state: "pending",
        occurrence: id,
        rev: 1,
        ...(id !== "parent" && { subagent: { id, name: "same" } }),
        title: id,
        prompt: id,
        options: [],
        answerable: [],
        created_at: EPOCH,
        source: { decoder: "echo", decoder_version: "1", channel: "hook", records: [] },
      },
    });
  }
  events.push(...tracker.end(EPOCH, ending === "interrupted" ? "interrupted" : "completed"));
  await echoScript.deliver!(world, session, "finish parent");
  const cards = () => reader.snapshot(session).interactions;
  const open = () =>
    cards()
      .filter((card) => card.state === "pending")
      .map((card) => card.id);
  if (ending === "interrupted") {
    expect(open()).toEqual([]);
    expect(cards().map((c) => c.resolution?.cancel_reason)).toEqual(Array(4).fill("interrupted"));
    return;
  }
  expect(open()).toEqual(["a", "b"]);
  events.push({ type: "session_updated", patch: { state: state(ending) } });
  await echoScript.deliver!(world, session, "finish child");
  expect(open()).toEqual(["b"]);
  expect(cards().find((c) => c.id === "a")).toMatchObject({ state: "cancelled", resolution: { outcome: "cancelled" } });
});

test("new writes are withheld without a declaration and never send keys", async () => {
  const world = new World({ adapters: [echo] });
  const session = await echoScript.start(world);
  const client = await world.connect("client");
  const snapshot = await client.subscribe(session);
  const before = world.typed(session);
  for (const capability of ["session.agent_message@1", "session.background_stop@1", "session.background_wake@1", "status.background@1", "item.subagent@1", "item.monitor@1", "item.schedule@1"]) {
    expect(snapshot.session.withheld).toContainEqual({ capability, reasons: ["not_supported_by_agent"] });
  }
  expect(await client.fails("session/agent_message", { session, agent: "a", text: "hello" })).toBe("capability_missing");
  expect(await client.fails("session/background_stop", { session, task: "x" })).toBe("capability_missing");
  expect(await client.fails("session/background_stop", { session, task: "x", all: true })).toBe("invalid_params");
  expect(world.typed(session)).toBe(before);
});

// Synthetic evidence and step results exercise bridge routing independently of terminal recordings.
async function setup(params: BackgroundStopParams, while_running = "queue") {
  const calls: unknown[] = [];
  const state: SessionState = {
    presence: "live",
    since: EPOCH,
    fresh: true,
    activity: "idle",
    subagents: [
      { id: "a", name: "same", status: "running" },
      { id: "b", name: "same", status: "completed" },
    ],
    background: {
      tasks: [
        { id: "job", kind: "shell", status: "running", stoppable: true },
        { id: "future", kind: "shell", status: "_future.active", stoppable: true },
        { id: "busy", kind: "shell", stoppable: false },
        { id: "watch", kind: "monitor", stoppable: true },
        { id: "timer", kind: "schedule", stoppable: true },
      ],
      ended: [{ id: "done", kind: "shell", status: "completed" }],
    },
  };
  const terminal = echo.forms.terminal!;
  const agent = defineAgent({
    ...echo,
    capabilities: {
      ...echo.capabilities,
      "item.subagent@1": { requires: ["terminal.read"] },
      "status.background@1": { requires: ["terminal.read"] },
      "session.agent_message@1": { requires: ["input:agent_message"], params: { while_running } },
      "session.background_stop@1": { requires: ["input:background_stop"], params },
    },
    forms: {
      terminal: {
        ...terminal,
        decoder: () => ({ version: "1", decode: () => ({ events: [{ type: "session_updated", patch: { state } }] }) }),
        input: {
          ...terminal.input,
          agent_message: (_, request) => {
            calls.push(request);
            return { step: () => ({ type: "done", value: { state: request.agent === "a" ? "queued" : "delivered" } }) };
          },
          background_stop: (_, request) => {
            calls.push("task" in request ? request.task.id : "all");
            return { step: () => ({ type: "done" }) };
          },
        },
      },
    },
  });
  const world = new World({ adapters: [agent] });
  const session = await echoScript.start(world);
  const client = await world.connect("client");
  await client.subscribe(session, { tail_turns: 0 });
  return { client, session, calls };
}

test("direct messages use ids, preserve the child queue result and never enter the main queue", async () => {
  const { client, session, calls } = await setup({ per_task: ["subagent"], stop_all: false });
  const text = "continue";
  expect(await client.fails("session/agent_message", { session, agent: "same", text })).toBe("unknown_subagent");
  const request = { session, agent: "a", text, idempotency_key: "message" };
  expect(await client.call("session/agent_message", request)).toEqual({ state: "queued" });
  expect(await client.call("session/agent_message", request)).toEqual({ state: "queued" });
  expect(await client.fails("session/agent_message", { ...request, agent: "b" })).toBe("idempotency_mismatch");
  expect(await client.call("session/agent_message", { session, agent: "b", text })).toEqual({ state: "delivered" });
  expect(calls).toEqual([
    { agent: "a", text },
    { agent: "b", text },
  ]);
  expect(client.snapshot(session).inputs).toEqual([]);
});

test("a single stop requires both the advertised kind and a live, individually stoppable target", async () => {
  const { client, session, calls } = await setup({ per_task: ["subagent", "shell", "monitor", "schedule"], stop_all: false });
  for (const task of ["busy", "done", "b"]) expect(await client.fails("session/background_stop", { session, task })).toBe("task_not_stoppable");
  expect(await client.fails("session/background_stop", { session, task: "missing" })).toBe("unknown_task");
  expect(await client.fails("session/background_stop", { session, all: true })).toBe("capability_missing");
  for (const task of ["a", "job", "watch", "timer"]) expect(await client.call("session/background_stop", { session, task })).toEqual({});
  expect(calls).toEqual(["a", "job", "watch", "timer"]);
});

test("a task in the active list can be stopped even with an unfamiliar status", async () => {
  const { client, session, calls } = await setup({ per_task: ["shell"], stop_all: false });
  expect(await client.call("session/background_stop", { session, task: "future" })).toEqual({});
  expect(calls).toEqual(["future"]);
});

test("bulk-only never widens a single stop and deduplicates an explicit all", async () => {
  const { client, session, calls } = await setup({ per_task: [], stop_all: true }, "reject");
  expect(await client.fails("session/agent_message", { session, agent: "a", text: "hello" })).toBe("not_idle");
  for (const task of ["a", "job", "watch", "timer"]) expect(await client.fails("session/background_stop", { session, task })).toBe("task_not_stoppable");
  const request = { session, all: true, idempotency_key: "stop" } as const;
  expect(await client.call("session/background_stop", request)).toEqual({});
  expect(await client.call("session/background_stop", request)).toEqual({});
  expect(calls).toEqual(["all"]);
});
