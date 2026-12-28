import { describe, expect, test } from "bun:test";
import type { Item, SessionSnapshot } from "@agent-bridge/protocol";
import { COVE_EXT } from "@cove/backend/ops";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { SessionFeed } from "../src/renderer/src/data/feed";
import { afterRewind } from "../src/renderer/src/data/feed-memory";
import { startHubData } from "../src/renderer/src/data/hub";
import { sections } from "../src/renderer/src/data/process";
import { historyActions, timelineOf } from "../src/renderer/src/data/timeline";
import { makeT, STRINGS, workingText } from "../src/renderer/src/shared";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

/** The mock hub's idle sample session: a finished turn to build on (tools/mock-hub/src/seed.ts). */
const IDLE = "0190a8f0-0000-7000-8000-000000000204";

/** The idle session as the feed has it, to build on. */
async function base(): Promise<SessionSnapshot> {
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
  return snap;
}

const ctx = { hubId: HUB_ID, deviceName: () => "" };

/** `snap` with one more turn: a message, then `bodies` one second apart. `running` leaves the turn going. */
function withTurn(snap: SessionSnapshot, bodies: Item["body"][], running = false): SessionSnapshot {
  const turn = "turn-extra";
  const pos = Math.max(0, ...snap.items.map((i) => i.pos)) + 1;
  const at = (n: number) => new Date(Date.UTC(2026, 11, 11, 9, 0, n)).toISOString();
  const source = snap.items[0]?.source ?? { decoder: "test", decoder_version: "1", channel: "transcript" };
  const item = (n: number, body: Item["body"]): Item => ({
    id: `extra-${n}`,
    turn,
    pos: pos + n,
    rev: 1,
    actor: { kind: body.type === "user_message" ? "user" : "agent" },
    created_at: at(n),
    source,
    fallback: "",
    final: true,
    body,
  });
  const items = [item(0, { type: "user_message", text: "look into it", origin: "client" }), ...bodies.map((b, n) => item(n + 1, b))];
  const started = at(0);
  const ended = at(bodies.length + 1);
  return {
    ...snap,
    items: [...snap.items, ...items],
    turns: [
      ...snap.turns,
      {
        id: turn,
        pos: Math.max(0, ...snap.turns.map((t) => t.pos)) + 1,
        initiator: { kind: "user" },
        status: running ? "running" : "completed",
        started_at: started,
        ...(running ? {} : { ended_at: ended }),
      },
    ],
  };
}

const lastTurn = (snap: SessionSnapshot) => timelineOf(snap, ctx).transcript.turns.at(-1);

test("only a turn that came to its own end is completed: an unconfirmed stop from another device is not", async () => {
  const snap = await base();
  const statusOf = (status: "completed" | "interrupted" | "failed" | "unknown" | "running") => {
    const turns = snap.turns.map((turn, i) => (i === snap.turns.length - 1 ? { ...turn, status, ended_at: "2026-12-07T10:00:00.000Z" } : turn));
    return lastTurn({ ...snap, turns })?.completed;
  };
  expect(statusOf("completed")).toBe(true);
  for (const status of ["interrupted", "failed", "unknown", "running"] as const) expect(statusOf(status)).toBe(false);
});

test("rewind removes all items in the preview and preserves the retained message keys", async () => {
  const kept = await base();
  const full = withTurn(kept, [{ type: "agent_message", text: "withdrawn reply" }]);
  const visible = afterRewind(full, new Set(["turn-extra"]));
  expect(timelineOf(visible, ctx).transcript.turns).toEqual(timelineOf(kept, ctx).transcript.turns);
  expect(visible.items).toEqual(kept.items);
  expect(full.turns).toHaveLength(kept.turns.length + 1);
  expect(visible.turns[0]).toBe(full.turns[0]);
});

describe("the goal above the composer (components §7)", () => {
  test.each([{}, { status: "active" }, { status: "paused" }])("shows a goal with %j", async (fields) => {
    const snap = await base();
    const text = "Finish the review";
    snap.session.extras = [{ key: "goal", label: "Goal", text, ...fields, updated_at: snap.session.updated_at }];
    expect(timelineOf(snap, ctx).transcript.goal).toEqual({ text });
  });

  test.each(["completed", "done", "cleared"])("hides a goal with status %s", async (status) => {
    const snap = await base();
    snap.session.extras = [{ key: "goal", label: "Goal", text: "Finish the review", status, updated_at: snap.session.updated_at }];
    expect(timelineOf(snap, ctx).transcript.goal).toBeUndefined();
  });

  test("ignores other extras and blank goals", async () => {
    const snap = await base();
    snap.session.extras = [
      { key: "note", label: "Note", text: "Other text", updated_at: snap.session.updated_at },
      { key: "goal", label: "Goal", text: " \n ", updated_at: snap.session.updated_at },
    ];
    expect(timelineOf(snap, ctx).transcript.goal).toBeUndefined();
  });
});

describe("the agent's thinking is a step of its turn (components §6 Thinking)", () => {
  test("in the order it came among the tool calls, with what it thought and how long", async () => {
    const snap = withTurn(await base(), [
      { type: "reasoning", text: "First check the tests.", summary: false, duration_ms: 12_000 },
      { type: "tool_call", call_id: "c1", name: "Bash", title: "Run bun test", kind: "execute", status: "completed", input: { command: "bun test" } },
      { type: "agent_message", text: "All green." },
    ]);
    const steps = lastTurn(snap)?.steps ?? [];
    expect(steps.map((s) => s.tool)).toEqual(["think", "run"]);
    expect(steps[0]).toMatchObject({ tool: "think", thinking: "First check the tests.", ms: 12_000 });
  });

  test("thinking the record gives no length for takes until the next thing the agent did", async () => {
    const snap = withTurn(await base(), [
      { type: "reasoning", summary: true, redacted: true },
      { type: "agent_message", text: "Done." },
    ]);
    expect(lastTurn(snap)?.steps?.[0]).toMatchObject({ tool: "think", thinking: "", ms: 1000 });
  });

  test("still thinking at the end of a running turn: no length yet (“Thinking”)", async () => {
    const snap = withTurn(await base(), [{ type: "reasoning", text: "Hmm", summary: false }], true);
    const step = lastTurn(snap)?.steps?.[0];
    expect(step?.tool).toBe("think");
    expect(step).not.toHaveProperty("ms");
  });
});

describe("the agent's own commands leave a line, not a message (components §6)", () => {
  test.each([
    [" /goal    finish the review ", "finish the review"],
    ["/goal", ""],
  ] as const)("a recorded %s supplies only its argument to the goal label", async (text, goal) => {
    const snap = withTurn(await base(), [{ type: "user_message", text, origin: "client" }]);
    expect(lastTurn(snap)).toMatchObject({ command: "goal", text: goal });
  });

  test("a compaction is the “Compacted the context” line, apart from the turn before it", async () => {
    const snap = withTurn(await base(), [
      { type: "agent_message", text: "Working on it." },
      { type: "compaction", trigger: "auto" },
    ]);
    const turns = timelineOf(snap, ctx).transcript.turns;
    expect(turns.at(-2)?.reply).toEqual([{ md: "Working on it." }]);
    expect(turns.at(-1)?.command).toBe("compact");
  });

  test("what the agent goes on with after compacting on its own is no message of yours: no head, no Copy / Rewind / Fork", async () => {
    const snap = withTurn(await base(), [
      { type: "agent_message", text: "Working on it." },
      { type: "compaction", trigger: "auto" },
      { type: "agent_message", text: "Picking up where I was." },
    ]);
    const turns = timelineOf(snap, ctx).transcript.turns;
    expect(turns.at(-2)?.command).toBe("compact");
    expect(turns.at(-1)).toMatchObject({ auto: true, text: "", reply: [{ md: "Picking up where I was." }] });
    expect(turns.filter((t) => t.auto)).toHaveLength(1);
  });

  test("a /compact sent and the compaction it made are one line", async () => {
    const snap = withTurn(await base(), [{ type: "compaction", trigger: "manual" }]);
    const sent = { ...snap, items: snap.items.map((i) => (i.id === "extra-0" ? { ...i, body: { type: "user_message" as const, text: "/compact", origin: "client" as const } } : i)) };
    const turns = timelineOf(sent, ctx).transcript.turns;
    expect(turns.filter((t) => t.command === "compact")).toHaveLength(1);
  });

  test("the context cleared is the “Cleared the context” line", async () => {
    const snap = withTurn(await base(), [{ type: "boundary", kind: "clear" }]);
    expect(lastTurn(snap)?.command).toBe("clear");
  });
});

test("switch failures keep their place between an unconfirmed input and a later message", async () => {
  const snapshot = withTurn({ ...(await base()), items: [], turns: [] }, []);
  const sent = "2026-12-11T08:55:00.000Z";
  const target = { service: null, model: "A" };
  const { transcript } = timelineOf(
    {
      ...snapshot,
      inputs: [{ id: "earlier", kind: "prompt", state: "unknown", parts: [{ type: "text", text: "uncertain" }], rev: 1, created_at: sent, updated_at: sent }],
    },
    {
      ...ctx,
      switches: [
        { id: "s1", input_id: "earlier", target, outcome: "switched", at: sent },
        { id: "s2", input_id: "other", target, outcome: "failed", at: "2026-12-11T08:57:00.000Z" },
      ],
    },
  );
  expect(transcript.turns.map((turn) => turn.from.at)).toEqual([sent, "2026-12-11T09:00:00.000Z"]);
  expect(transcript.switchFailures?.[0]?.before).toBe(1);
  expect(transcript.turns[0]?.switched).toBeUndefined();
});

describe("what the agent can do decides what is offered (capabilities)", () => {
  test("rewind keeps automatic turns, wakes, steering and letters up to the next confirmed prompt", async () => {
    const snap = withTurn({ ...(await base()), items: [], turns: [] }, []);
    const first = snap.turns[0];
    const message = snap.items[0];
    if (!first || !message) throw new Error("no prompt");
    const bodies: Item["body"][] = [
      message.body,
      { type: "compaction", trigger: "auto" },
      { type: "user_message", text: "letter", origin: "agent" },
      { type: "user_message", text: "adjust", origin: "client", delivery: "steer" },
      message.body,
      { type: "user_message", text: "injected", origin: "system" },
      message.body,
      { type: "user_message", text: "next prompt", origin: "client", delivery: "queued" },
      { type: "boundary", kind: "clear" },
    ];
    const turns = bodies.map((_, i) => ({ ...first, id: `t-${i + 1}`, pos: i + 1, ...(i === 4 ? { wake: { kind: "background" } } : {}) }));
    const items = bodies.map((body, i) => ({
      ...message,
      id: `m-${i + 1}`,
      turn: `t-${i + 1}`,
      pos: i + 1,
      body,
      ...(i === 6 ? { ext: { [COVE_EXT]: { from: { kind: "agent", session: "other" } } } } : {}),
    }));
    const view = timelineOf({ ...snap, turns, items }, ctx);
    expect(view.turnIds).toEqual(turns.map((turn) => turn.id));
    const actions = historyActions(view.turnIds, view.transcript.turns, { ...view.caps, rewind: true }, false);
    expect(actions.rewindTo(0)).toBe(7);
    expect(actions.rewindTo(7)).toBeUndefined();
    expect(actions.rewindTo(8)).toBeUndefined();
    expect(historyActions(view.turnIds, view.transcript.turns, { ...view.caps, rewind: true }, true).rewindTo(0)).toBeUndefined();
    const firstPrompt = view.transcript.turns[0];
    if (!firstPrompt) throw new Error("no message");
    const sample = [firstPrompt, { ...firstPrompt, auto: true }, { ...firstPrompt, sending: true }, firstPrompt];
    expect(historyActions(undefined, sample, undefined, false).rewindTo(0)).toBe(3);
  });

  test("a later unconfirmed input cannot take the last turn's fork or offer a rewind to nowhere", async () => {
    const initial = await base();
    const snapshot = withTurn({ ...initial, items: [], turns: [] }, [{ type: "agent_message", text: "done" }]);
    const later = "2026-12-11T09:02:00.000Z";
    const earlier = "2026-12-11T09:01:00.000Z";
    const view = timelineOf(
      {
        ...snapshot,
        inputs: [
          { id: "later", kind: "prompt", state: "sending", parts: [{ type: "text", text: "sending" }], rev: 1, created_at: later, updated_at: later },
          { id: "earlier", kind: "prompt", state: "unknown", parts: [{ type: "text", text: "uncertain" }], rev: 1, created_at: earlier, updated_at: earlier },
        ],
      },
      ctx,
    );
    expect(view.transcript.turns.map((t) => t.text)).toEqual(["look into it", "uncertain", "sending"]);
    expect(view.turnIds).toEqual(["turn-extra", ""]);
    const caps = { ...view.caps, rewind: true, fork: true, forkEarlier: false };
    const actions = historyActions(view.turnIds, view.transcript.turns, caps, false);
    expect(view.transcript.turns.map((_, i) => actions.rewindTo(i))).toEqual([undefined, undefined, undefined]);
    expect(view.transcript.turns.map((_, i) => actions.canFork(i))).toEqual([true, false, false]);
    const [prompt, pending] = view.transcript.turns;
    if (!prompt || !pending) throw new Error("missing conversation");
    const all = historyActions(["first", "", "last"], [prompt, pending, prompt], { ...caps, forkEarlier: true }, false);
    expect([all.rewindTo(0), all.canFork(0)]).toEqual([2, true]);
    expect([all.rewindTo(1), all.canFork(1)]).toEqual([undefined, false]);
  });

  test("forking from an earlier turn only where the agent can (`session.fork@1` `at_turn`)", async () => {
    const snap = await base();
    const caps = (atTurn: boolean) => timelineOf({ ...snap, session: { ...snap.session, capabilities: { ...snap.session.capabilities, "session.fork@1": { at_turn: atTurn } } } }, ctx).caps;
    expect(caps(true)).toMatchObject({ fork: true, forkEarlier: true });
    expect(caps(false)).toMatchObject({ fork: true, forkEarlier: false });
  });
});

test("progress stays in order with reasoning; final and unphased replies remain verbatim", async () => {
  const s = await base();
  const snap = withTurn(s, [
    { type: "agent_message", phase: "commentary", text: "**Checking**." },
    { type: "reasoning", summary: true, duration_ms: 1000 },
    { type: "agent_message", phase: "commentary", text: "Found it." },
    { type: "agent_message", phase: "final", text: "[Result](file:///tmp/test.md#L3)" },
    { type: "agent_message", text: "No response requested." },
  ]);
  const turn = lastTurn(snap);
  expect(turn?.steps?.map((s) => s.tool)).toEqual(["commentary", "think", "commentary"]);
  expect(turn?.reply).toEqual([{ md: "[Result](file:///tmp/test.md#L3)" }, { md: "No response requested." }]);
  expect(turn?.took).toBe(6);
  const running = withTurn(s, [{ type: "agent_message", phase: "commentary", text: "" }], true);
  const streamed = timelineOf(running, { ...ctx, streams: { "extra-1": "Looking…" } }).transcript.turns.at(-1);
  expect(streamed?.steps).toEqual([{ tool: "commentary", id: "extra-1", text: "Looking…", live: true }]);
  expect(streamed?.reply).toBeUndefined();
  expect(streamed?.stream).toBeUndefined();
});

test("the progress line follows startup, the delivered message and then the active step", async () => {
  const initial = await base();
  const session = { ...initial.session, agent: { ...initial.session.agent, id: "claude-code" } };
  const since = "2026-12-11T08:59:00.000Z";
  const state = { ...session.state, presence: "starting", since } as const;
  const first = { id: "first", kind: "prompt", state: "queued", parts: [{ type: "text", text: "hello" }], rev: 1, created_at: since, updated_at: since } as const;
  const starting: SessionSnapshot = { ...initial, session: { ...session, state }, turns: [], items: [], inputs: [{ ...first, parts: [...first.parts] }] };
  const { transcript, pendingInputs } = timelineOf(starting, ctx);
  expect(transcript.turns.map((t) => t.text)).toEqual(["hello"]);
  expect(pendingInputs).toBeEmpty();
  expect(transcript.working).toEqual({ kind: "starting", object: "claude", since });
  if (!transcript.working) throw new Error("No startup step");
  expect(workingText(makeT(STRINGS.zh), transcript.working)).toBe("正在启动 Claude Code");
  expect(workingText(makeT(STRINGS.en), transcript.working)).toBe("Starting Claude Code");
  for (const flags of [{ startup_blocked: true }, { activity: "waiting" as const }, { error: { name: "launch_failed", message: "" } }]) {
    expect(timelineOf({ ...starting, session: { ...session, state: { ...state, ...flags } } }, ctx).transcript.working).toBeUndefined();
  }

  const awaiting = { ...starting, session: { ...session, state: { ...state, presence: "live" as const } } };
  expect(timelineOf(awaiting, ctx).transcript.working).toBeUndefined();
  expect(timelineOf(awaiting, ctx).pendingInputs).toHaveLength(1);
  const status = { session: session.id, awaiting_prompt: true };
  const prompt = timelineOf({ ...awaiting, status }, ctx, status);
  expect(prompt.transcript.working).toEqual({ kind: "starting", object: "claude", since });
  expect(prompt.transcript.turns.map((t) => t.text)).toEqual(["hello"]);
  expect(prompt.pendingInputs).toBeEmpty();
  for (const flags of [{ startup_blocked: true }, { activity: "waiting" as const }, { error: { name: "launch_failed", message: "" } }]) {
    expect(timelineOf({ ...awaiting, session: { ...session, state: { ...awaiting.session.state, ...flags } } }, ctx, status).transcript.working).toBeUndefined();
  }
  // turn_started and item_added can arrive before the session_updated patch.
  const recorded = withTurn({ ...awaiting, inputs: [] }, [], true);
  expect(timelineOf(recorded, ctx).transcript.working).toEqual({ kind: "think", since: "2026-12-11T09:00:00.000Z" });
  expect(timelineOf({ ...recorded, items: [] }, ctx).transcript.working).toBeUndefined();
  expect(timelineOf(withTurn({ ...awaiting, inputs: [] }, []), ctx).transcript.working).toBeUndefined();
  const running = { ...session, state: { ...session.state, activity: "working" as const, since } };
  const delivered = withTurn({ ...awaiting, inputs: [], session: running }, [], true);
  expect(timelineOf(delivered, ctx).transcript.working).toEqual({ kind: "think", since: "2026-12-11T09:00:00.000Z" });
  const thinking = withTurn({ ...awaiting, inputs: [], session: running }, [{ type: "reasoning", summary: true, text: "check" }], true);
  const thinkingTimeline = timelineOf(thinking, ctx).transcript;
  expect(thinkingTimeline.working).toBeUndefined();
  expect(thinkingTimeline.turns.at(-1)?.steps?.[0]).toMatchObject({ id: "extra-1", tool: "think", summary: true, thinking: "check", running: true });
});

test("an unresolved earlier input stays before later replies, with real turn ids aligned and the queue in position order", async () => {
  const initial = await base();
  const snapshot = withTurn({ ...initial, items: [], turns: [] }, [{ type: "agent_message", text: "response" }]);
  const earlier = "2026-12-11T08:59:00.000Z";
  const input = { kind: "prompt", parts: [{ type: "text", text: "check this" }], rev: 1, created_at: earlier, updated_at: earlier } as const;
  const view = timelineOf(
    {
      ...snapshot,
      inputs: [
        { ...input, parts: [...input.parts], id: "waiting", state: "unknown" },
        { ...input, parts: [...input.parts], id: "second", state: "queued", position: 2 },
        { ...input, parts: [...input.parts], id: "first", state: "queued", position: 1 },
      ],
    },
    ctx,
  );
  expect(view.transcript.turns.map((t) => t.text)).toEqual(["check this", "look into it"]);
  expect(view.turnIds[1]).toBe("turn-extra");
  expect(view.pendingInputs.map((p) => p.id)).toEqual(["first", "second"]);
});

test("a live and a completed turn interleave progress, a redacted thought and two calls in source order", async () => {
  const s = await base();
  const events: Item["body"][] = [
    { type: "agent_message", phase: "commentary", text: "I will check the tests." },
    { type: "reasoning", summary: true, redacted: true, duration_ms: 12_000 },
    { type: "tool_call", call_id: "c1", name: "Bash", title: "Run bun test", kind: "execute", status: "completed", input: { command: "bun test" } },
    { type: "agent_message", phase: "commentary", text: "The checks have completed." },
    { type: "tool_call", call_id: "c2", name: "Bash", title: "Run bun lint", kind: "execute", status: "completed", input: { command: "bun lint" } },
  ];
  const steps = [
    { tool: "commentary", text: "I will check the tests." },
    { tool: "think", thinking: "", ms: 12_000 },
    { tool: "run", command: "bun test" },
    { tool: "commentary", text: "The checks have completed." },
    { tool: "run", command: "bun lint" },
  ];
  // The review's original turn, then the same turn with a second tool call after the second progress message.
  for (const count of [4, 5]) {
    const input = events.slice(0, count);
    const active = lastTurn(withTurn(s, input, true));
    expect(active?.steps).toHaveLength(count);
    expect(active?.steps).toMatchObject(steps.slice(0, count));
    expect(active?.reply).toBeUndefined();
    const complete = lastTurn(withTurn(s, [...input, { type: "agent_message", phase: "final", text: "All tests passed." }]));
    expect(complete?.steps).toEqual(active?.steps);
    expect(complete?.reply).toEqual([{ md: "All tests passed." }]);
    expect(complete?.took).toBe(count + 2);
  }
});

describe("chronological live stream without merging or premature folding", () => {
  const call = (kind: string, callId: string, status = "completed", input: Record<string, string> = {}) =>
    ({ type: "tool_call", kind, title: callId, name: "example", call_id: callId, status, input }) as const;

  test("consecutive tool calls never merge, failed tools fold on turn end, only waiting/agent cards stay pinned", async () => {
    const snap = withTurn(await base(), [
      call("read", "a"),
      call("read", "b"),
      { type: "agent_message", phase: "commentary", text: "Next." },
      call("read", "c"),
      call("read", "broken", "failed"),
      call("read", "d"),
      call("read", "e"),
      call("read", "confirm"),
      call("search", "f"),
      call("search", "g"),
      call("fetch", "h"),
      call("fetch", "i"),
      call("web_search", "j"),
      call("web_search", "k"),
      call("execute", "l"),
      call("execute", "m"),
      { ...call("read", "n"), interaction: "ask" },
    ]);
    const item = snap.items.at(-1);
    if (!item) throw new Error("no item");
    const request = {
      id: "ask",
      occurrence: "1",
      rev: 1,
      turn: item.turn,
      kind: "permission",
      title: "Allow?",
      prompt: "",
      state: "pending",
      answerable: ["client"],
      options: [],
      created_at: item.created_at,
      source: item.source,
    } satisfies SessionSnapshot["interactions"][number];

    // Open interaction keeps the turn non-terminal even if turn status were completed.
    const waitingTurn = lastTurn({ ...snap, interactions: [request, { ...request, id: "ask2", tool_call: "confirm", state: "resolving" }] });
    expect(waitingTurn?.terminal).toBe(false);
    expect(waitingTurn?.live).toBe(true);
    expect(waitingTurn?.took).toBeUndefined();
    const groups = sections(waitingTurn?.steps ?? []);
    // Every single tool call keeps its own row (17 rows total, no merging).
    expect(groups.flatMap((s) => s.rows.map((r) => r.at))).toEqual(Array.from({ length: 17 }, (_, i) => i));
    // Only open waiting interactions stay pinned; failed tool call (at 4) is NOT pinned.
    expect(groups.filter((s) => s.fixed).flatMap((s) => s.rows.map((r) => r.at))).toEqual([7, 16]);
    expect(sections([{ tool: "run", label: "exit", exit: 1 }])[0]?.fixed).toBe(false);

    // Once the interaction resolves and the turn is terminal, failed tool folds with the rest of the process.
    const doneTurn = lastTurn({ ...snap, interactions: [{ ...request, state: "resolved" }] });
    expect(doneTurn?.terminal).toBe(true);
    expect(doneTurn?.took).toBeDefined();
    expect(sections(doneTurn?.steps ?? []).filter((s) => s.fixed)).toEqual([]);
  });

  test("running tool calls stay in place by id without a duplicate bottom working line, supporting parallel calls", async () => {
    const idle = await base();
    const snap = withTurn(idle, [call("read", "a"), call("execute", "b", "running", { command: "bun test" }), call("search", "c", "running", { pattern: "needle" })], true);
    const { turns, working } = timelineOf({ ...snap, session: { ...snap.session, state: { ...snap.session.state, activity: "working" } } }, ctx).transcript;
    expect(working).toBeUndefined();
    const turn = turns.at(-1);
    expect(turn?.terminal).toBe(false);
    expect(turn?.steps?.map((s) => ({ id: s.id, running: s.tool !== "commentary" && s.running === true }))).toEqual([
      { id: "extra-1", running: false },
      { id: "extra-2", running: true },
      { id: "extra-3", running: true },
    ]);
  });

  test("unphased agents fold mid-turn narration on completion while keeping multi-paragraph final replies outside", async () => {
    const idle = await base();
    const bodies: Item["body"][] = [
      { type: "agent_message", text: "Checking the retry handler." },
      call("read", "retry.ts"),
      { type: "agent_message", text: "Editing now." },
      call("edit", "retry.ts"),
      { type: "agent_message", text: "Fixed the retry loop." },
      { type: "agent_message", text: "All tests pass." },
    ];
    // While running: never folds even though reply text and item.final are present.
    const running = lastTurn(withTurn(idle, bodies, true));
    expect(running?.terminal).toBe(false);
    expect(running?.live).toBe(true);
    expect(running?.took).toBeUndefined();
    // When completed: mid-turn unphased messages became process commentary, trailing paragraphs stay outside as reply.
    const finished = lastTurn(withTurn(idle, bodies, false));
    expect(finished?.terminal).toBe(true);
    expect(finished?.steps?.map((s) => s.tool)).toEqual(["commentary", "read", "commentary", "edit"]);
    expect(finished?.reply).toEqual([{ md: "Fixed the retry loop." }, { md: "All tests pass." }]);
  });

  test("interleaved steered user message, receipt, async message and todo call preserve real pos order", async () => {
    const idle = await base();
    const snap = withTurn(
      idle,
      [
        { type: "agent_message", phase: "commentary", text: "Starting." },
        {
          type: "tool_call",
          call_id: "t1",
          name: "update_steps",
          title: "Updated steps",
          kind: "todo",
          status: "completed",
          input: {},
          content: [{ type: "todo", entries: [{ text: "Step 1", status: "in_progress" }] }],
        },
        { type: "user_message", text: "Also check mobile", origin: "client", delivery: "steer" },
        { type: "agent_message", delivery: "async", phase: "final", text: "Simulator passed, continuing." },
        call("execute", "run-tests", "completed"),
        { type: "agent_message", phase: "final", text: "All done." },
      ],
      false,
    );
    const turn = lastTurn(snap);
    expect(turn?.entries?.map((e) => e.kind)).toEqual(["process", "process", "user", "reply", "process", "reply"]);
    const todoStep = turn?.steps?.[1];
    expect(todoStep?.tool).toBe("todo");
    if (todoStep && todoStep.tool === "todo") {
      expect(todoStep.todos).toEqual([{ text: "Step 1", status: "in_progress" }]);
    }
    expect(turn?.reply).toEqual([{ md: "Simulator passed, continuing." }, { md: "All done." }]);
  });
});
