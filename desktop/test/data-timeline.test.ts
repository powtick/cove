import { describe, expect, test } from "bun:test";
import type { Item, SessionSnapshot } from "@agent-bridge/protocol";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { SessionFeed } from "../src/renderer/src/data/feed";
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
    const actions = historyActions(view.turnIds, view.transcript.turns.length - 1, caps, false);
    expect(view.transcript.turns.map((_, i) => actions.canRewind(i))).toEqual([false, false, false]);
    expect(view.transcript.turns.map((_, i) => actions.canFork(i))).toEqual([true, false, false]);
    const all = historyActions(["first", "", "last"], 2, { ...caps, forkEarlier: true }, false);
    expect([all.canRewind(0), all.canFork(0)]).toEqual([true, true]);
    expect([all.canRewind(1), all.canFork(1)]).toEqual([false, false]);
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
  expect(streamed?.steps).toEqual([{ tool: "commentary", text: "Looking…", live: true }]);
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
  expect(timelineOf(thinking, ctx).transcript.working).toEqual({ kind: "think", since: "2026-12-11T09:00:01.000Z", item: "extra-1" });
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

describe("grouping the visible process without losing ABP item order", () => {
  const call = (kind: string, callId: string, status = "completed", input: Record<string, string> = {}) =>
    ({ type: "tool_call", kind, title: callId, name: "example", call_id: callId, status, input }) as const;
  test("per-kind runs break at commentary, failures and each open interaction", async () => {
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
    const turn = lastTurn({ ...snap, interactions: [request, { ...request, id: "ask2", tool_call: "confirm", state: "resolving" }] });
    const groups = sections(turn?.steps ?? []);
    expect(groups.flatMap((s) => s.rows.map((r) => [r.at, r.count]))).toEqual([
      [0, 2],
      [2, 1],
      [3, 1],
      [4, 1],
      [5, 2],
      [7, 1],
      [8, 2],
      [10, 2],
      [12, 2],
      [14, 1],
      [15, 1],
      [16, 1],
    ]);
    expect(groups.filter((s) => s.fixed).flatMap((s) => s.rows.map((r) => r.at))).toEqual([4, 7, 16]);
    expect(sections([{ tool: "run", label: "exit", exit: 1 }])[0]?.fixed).toBeTrue();
    expect(
      sections(lastTurn({ ...snap, interactions: [{ ...request, state: "resolved" }] })?.steps ?? [])
        .filter((s) => s.fixed)
        .map((s) => s.at),
    ).toEqual([4]);
  });
  test("the active step owns the working line, its object and clock, then rejoins its run", async () => {
    const idle = await base();
    for (const [body, kind, object] of [
      [call("read", "b", "running", { file_path: "src/docs/api.md" }), "read", "api.md"],
      [call("execute", "b", "running", { command: "bun\ntest" }), "execute", "bun test"],
      [call("search", "b", "running", { pattern: "needle" }), "search", "needle"],
      [call("read", "b", "running"), "read", undefined],
      [{ type: "reasoning", summary: true, text: "checking" }, "think", undefined],
    ] as const) {
      const snap = withTurn(idle, [call("read", "a"), body], true);
      const { turns, working } = timelineOf({ ...snap, session: { ...snap.session, state: { ...snap.session.state, activity: "working" } } }, ctx).transcript;
      expect(working?.kind).toBe(kind);
      expect(working?.object).toBe(object);
      expect(working?.since).toBe(snap.items.at(-1)?.created_at);
      expect(sections(turns.at(-1)?.steps ?? []).flatMap((s) => s.rows.map((r) => r.count))).toEqual([1]);
    }
    expect(sections(lastTurn(withTurn(idle, [call("read", "a"), call("read", "b")]))?.steps ?? [])[0]?.rows[0]?.count).toBe(2);
  });
});
