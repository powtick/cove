/**
 * Writes `spec/client-cases/*.json`: each case is written here as steps,
 * run once through the TypeScript client engine to fill in the expected
 * outputs, and checked against what the case is about (the `check` of each
 * case) before it is written. Other client engines (Swift, …) must produce
 * the same outputs and states.
 *
 *   bun tools/fixtures/client-cases.ts
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { ClientEngine, type ClientOutput } from "@agent-bridge/client";
import { clientConfigOf, clientOutputJson, decodeFramesJson, encodeFrameJson, type FrameJson } from "@agent-bridge/conformance";
import { type Command, CommandSchema, type Event, type Interaction, type Item, type JsonObject, type PendingInput, type Session, type SessionSnapshot, utf8Encode } from "@agent-bridge/protocol";

const DIR = join(import.meta.dir, "../../spec/client-cases");
const AT = "2026-01-01T00:00:00.000Z";

const session = (id = "s1"): Session => ({
  id,
  agent: { id: "example", support: "supported" },
  source: "terminal",
  state: { presence: "live", activity: "idle", since: AT, fresh: true },
  capabilities: {},
  created_at: AT,
  updated_at: AT,
  last_activity_at: AT,
});
const snapshot = (epoch = 1, seq = 0, id = "s1"): SessionSnapshot => ({ session: session(id), cursor: { epoch, seq }, turns: [], items: [], interactions: [], inputs: [], has_more_before: false });
const item = (id: string, rev: number, text: string, final = true): Item => ({
  id,
  turn: "t1",
  pos: 2,
  rev,
  actor: { kind: "agent" },
  created_at: AT,
  final,
  fallback: text,
  body: { type: "agent_message", text },
  source: { decoder: "example/terminal", decoder_version: "1", channel: "transcript" },
});
const turn = { id: "t1", pos: 1, initiator: { kind: "user" }, status: "running", started_at: AT };
const interaction = (id: string, rev: number, title: string): Interaction => ({
  id,
  occurrence: `${id}-1`,
  rev,
  turn: "t1",
  kind: "permission",
  title,
  prompt: title,
  options: [{ id: "yes", label: "Yes", kind: "allow_once" }],
  state: "pending",
  answerable: ["client", "terminal"],
  created_at: AT,
  source: { decoder: "example/terminal", decoder_version: "1", channel: "hook" },
});
const pendingInput = (id: string, rev: number, state: PendingInput["state"], extra: object = {}) => ({
  id,
  rev,
  kind: "prompt" as const,
  parts: [{ type: "text" as const, text: "next" }],
  state,
  ...extra,
  created_at: AT,
  updated_at: AT,
});

const rpc = (json: object): FrameJson => ({ kind: 1, channel: 0, json: { jsonrpc: "2.0", ...json } });
const result = (id: number | string, value: unknown): FrameJson => rpc({ id, result: value });
const note = (method: string, params: unknown): FrameJson => rpc({ method, params });
const event = (seq: number, e: Event | object, epoch = 1): FrameJson => note("session/event", { session: "s1", epoch, seq, event: e });
const title = (t: string): Event => ({ type: "session_updated", patch: { title: t } });

type Step =
  | { do: "command"; command: Command }
  | { do: "request"; method: string; params?: JsonObject }
  | { do: "receive"; frames: FrameJson[]; chunk?: number }
  | { do: "receive_hex"; hex: string }
  | { do: "tick"; now_ms: number }
  | { do: "terminal_input"; channel: number; text: string };

interface Case {
  readonly file: string;
  readonly description: string;
  readonly config?: { request_timeout_ms?: number; capabilities?: Record<string, Record<string, never>> };
  readonly steps: Step[];
  /** Sessions whose final snapshot the case fixes (null: none). */
  readonly sessions: string[];
  /** Sessions whose final terminal channel the case fixes (null: not attached). */
  readonly terminals?: string[];
  /** What the case is about; throws when the engine does something else. */
  check(outputs: ClientOutput[][], engine: ClientEngine): void;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
const types = (outputs: ClientOutput[]) => outputs.map((o) => o.type);
const subscribe = (params: object = {}): Step => command("session/subscribe", { session: "s1", ...params });
const snapshotFrame = (id: number, snap: SessionSnapshot = snapshot(), extra: object = {}): FrameJson => result(id, { mode: "snapshot", snapshot: snap, ...extra });
const snapshotResult = (id: number, snap: SessionSnapshot = snapshot(), extra: object = {}): Step => ({ do: "receive", frames: [snapshotFrame(id, snap, extra)] });
const command = (method: string, params: object): Step => ({ do: "command", command: { method, params } as Command });
const terminalInfo = (channel: number) => ({ channel, writable: true, cols: 80, rows: 24, controller: { kind: "local" } });

const cases: Case[] = [
  {
    file: "subscribe-then-events.json",
    description: "A snapshot, then numbered events applied in order.",
    steps: [
      subscribe(),
      snapshotResult(1),
      { do: "receive", frames: [event(1, title("a")), event(2, { type: "turn_started", turn }), event(3, { type: "item_added", item: item("m1", 1, "hello") })] },
    ],
    sessions: ["s1"],
    check(outputs, engine) {
      assert(
        types(outputs[2]!).every((t) => t === "session_changed"),
        "every event applied",
      );
      assert(engine.session("s1")?.items.length === 1 && engine.session("s1")?.cursor.seq === 3, "state after three events");
    },
  },
  {
    file: "background-deliveries.json",
    description: "A schedule wakes one system turn. A monitor delivers into that same turn. The child index needs no history.",
    steps: [
      subscribe({ tail_turns: 0 }),
      snapshotResult(1),
      {
        do: "receive",
        frames: [
          event(1, { type: "turn_started", turn: { ...turn, initiator: { kind: "system" }, wake: { kind: "schedule", task: "timer", event: "fire" } } }),
          event(2, {
            type: "item_added",
            item: { ...item("fire", 1, "Check now"), actor: { kind: "system" }, body: { type: "background_event", kind: "schedule", task: "timer", text: "Check now" } },
          }),
          event(3, {
            type: "item_added",
            item: { ...item("line", 1, "Ready"), pos: 3, actor: { kind: "system" }, body: { type: "background_event", kind: "monitor", task: "watch", text: "Ready", seq: 1 } },
          }),
          event(4, {
            type: "session_updated",
            patch: {
              state: {
                ...session().state,
                activity: "working",
                turn: turn.id,
                background: {
                  count: 1,
                  tasks: [{ id: "watch", kind: "monitor", status: "running", events: 1, last_event_at: AT, last_event_text: "Ready" }],
                  ended: [{ id: "timer", kind: "schedule", mode: "once", status: "completed", ended_at: AT }],
                },
                subagents: [{ id: "child", name: "reader", status: "completed", depth: 1, result: "done" }],
              },
            },
          }),
        ],
      },
    ],
    sessions: ["s1"],
    check(_outputs, engine) {
      const s = engine.session("s1")!;
      assert(s.turns.length === 1 && s.turns[0]?.wake?.event === "fire", "only the first delivery woke the turn");
      assert(s.items.length === 2 && s.items.every((i) => i.body.type === "background_event" && !i.hidden), "both events are visible");
      assert(s.session.state.background?.ended?.[0]?.id === "timer" && s.session.state.subagents?.[0]?.id === "child", "the session holds both indexes");
    },
  },
  {
    file: "duplicates-and-unknown-events.json",
    description: "A repeated seq is ignored; an unknown event advances the cursor and changes nothing.",
    steps: [subscribe(), snapshotResult(1), { do: "receive", frames: [event(1, title("a")), event(1, title("b")), event(2, { type: "_vendor.future", x: 1 })] }],
    sessions: ["s1"],
    check(_o, engine) {
      assert(engine.session("s1")?.session.title === "a" && engine.session("s1")?.cursor.seq === 2, "duplicate ignored, unknown counted");
    },
  },
  {
    file: "gap-asks-to-resubscribe.json",
    description: "An event that skips ahead is not applied; the client is asked to subscribe again after its cursor, and applies nothing until then.",
    steps: [subscribe(), snapshotResult(1), { do: "receive", frames: [event(1, title("a")), event(3, title("c")), event(2, title("b"))] }],
    sessions: ["s1"],
    check(outputs, engine) {
      assert(
        outputs[2]!.some((o) => o.type === "resync" && o.reason === "gap" && o.after?.seq === 1),
        "resync after seq 1",
      );
      assert(engine.session("s1")?.session.title === "a", "nothing applied after the gap");
    },
  },
  {
    file: "another-epoch-is-not-a-duplicate.json",
    description: "An event of another epoch with a lower seq is not taken as a duplicate: the client subscribes again without a cursor.",
    steps: [subscribe(), snapshotResult(1, snapshot(1, 5)), { do: "receive", frames: [event(1, title("x"), 2)] }],
    sessions: ["s1"],
    check(outputs) {
      assert(
        outputs[2]!.some((o) => o.type === "resync" && o.reason === "epoch_changed" && o.after === undefined),
        "resync without a cursor",
      );
    },
  },
  {
    file: "replay-then-synced.json",
    description: "A replay keeps the snapshot, applies the missed events and ends with session/synced; then live events follow.",
    steps: [
      subscribe(),
      snapshotResult(1),
      { do: "receive", frames: [event(1, title("a"))] },
      subscribe({ after: { epoch: 1, seq: 1 } }),
      {
        do: "receive",
        frames: [
          result(2, { mode: "replay", cursor: { epoch: 1, seq: 3 } }),
          event(2, title("b")),
          event(3, title("c")),
          note("session/synced", { session: "s1", cursor: { epoch: 1, seq: 3 } }),
          event(4, title("d")),
        ],
      },
    ],
    sessions: ["s1"],
    check(outputs, engine) {
      assert(
        outputs[4]!.some((o) => o.type === "synced"),
        "synced",
      );
      assert(engine.session("s1")?.session.title === "d", "live events after the replay");
    },
  },
  {
    file: "resets-replace-the-snapshot.json",
    description: "A snapshot with a reset reason replaces the local state; session/reset asks for a new snapshot and events are ignored until it comes.",
    steps: [
      subscribe(),
      snapshotResult(1, snapshot(1, 4)),
      subscribe({ after: { epoch: 1, seq: 4 } }),
      snapshotResult(2, snapshot(1, 40), { reset: "cursor_expired" }),
      { do: "receive", frames: [note("session/reset", { session: "s1", epoch: 2, reason: "rewound" }), event(41, title("ignored"))] },
      subscribe(),
      snapshotResult(3, snapshot(2, 7)),
      { do: "receive", frames: [event(8, title("new"), 2)] },
    ],
    sessions: ["s1"],
    check(outputs, engine) {
      assert(
        outputs[4]!.some((o) => o.type === "resync" && o.reason === "rewound"),
        "asked to subscribe again",
      );
      assert(engine.session("s1")?.cursor.epoch === 2 && engine.session("s1")?.session.title === "new", "the new epoch");
    },
  },
  {
    file: "streamed-text-in-chunks.json",
    description: "Streamed text appends chunk by chunk for the stored version; a chunk out of order drops it; the stored update replaces it.",
    config: { capabilities: { "stream.delta@1": {} } },
    steps: [
      subscribe(),
      snapshotResult(1),
      { do: "receive", frames: [event(1, { type: "turn_started", turn }), event(2, { type: "item_added", item: item("m1", 1, "", false) })] },
      {
        do: "receive",
        frames: [
          note("session/item_stream", { session: "s1", item: "m1", rev: 1, chunk: 1, field: "text", append: "He" }),
          note("session/item_stream", { session: "s1", item: "m1", rev: 1, chunk: 3, field: "text", append: "!" }),
        ],
      },
      { do: "receive", frames: [event(3, { type: "item_updated", item: item("m1", 2, "Hello") })] },
    ],
    sessions: ["s1"],
    check(outputs, engine) {
      assert(types(outputs[3]!).join() === "stream,stream", "appended, then dropped");
      assert(engine.streamText("s1", "m1") === undefined && (engine.session("s1")?.items[0]?.body as { text: string } | undefined)?.text === "Hello", "the stored text");
    },
  },
  {
    file: "updates-keep-the-newer-rev.json",
    description: "An update with a rev that is not newer is ignored; updates of turns that are not loaded are ignored too.",
    steps: [
      subscribe(),
      snapshotResult(1),
      {
        do: "receive",
        frames: [
          event(1, { type: "turn_started", turn }),
          event(2, { type: "item_added", item: item("m1", 1, "one") }),
          event(3, { type: "item_updated", item: item("m1", 3, "three") }),
          event(4, { type: "item_updated", item: item("m1", 2, "two") }),
          event(5, { type: "item_updated", item: { ...item("x", 1, "far"), turn: "t0" } }),
        ],
      },
    ],
    sessions: ["s1"],
    check(_o, engine) {
      const items = engine.session("s1")!.items;
      assert(items.length === 1 && (items[0]!.body as { text: string }).text === "three", "the newer rev wins");
    },
  },
  {
    file: "timeout-and-late-response.json",
    description: "A request times out once; a late response is ignored. Pending inputs in a snapshot are never sent again.",
    config: { request_timeout_ms: 100 },
    steps: [
      subscribe(),
      snapshotResult(1, { ...snapshot(), inputs: [pendingInput("i1", 2, "unknown", { parts: [{ type: "text", text: "hi" }] })] }),
      command("ping", {}),
      { do: "tick", now_ms: 150 },
      { do: "receive", frames: [result(2, {})] },
    ],
    sessions: ["s1"],
    check(outputs) {
      assert(outputs[3]!.length === 1 && outputs[3]![0]!.type === "timed_out", "timed out");
      assert(outputs[4]!.length === 0, "late answer ignored");
    },
  },
  {
    file: "bridge-requests.json",
    description: "The bridge's ping is answered; other requests get method_not_found.",
    steps: [{ do: "receive", frames: [rpc({ id: "ping-1", method: "ping", params: {} }), rpc({ id: 7, method: "session/hello", params: {} })] }],
    sessions: [],
    check(outputs) {
      assert(types(outputs[0]!).join() === "send,send", "two answers");
    },
  },
  {
    file: "snapshot-for-another-session.json",
    description: "A subscribe result for a different session is a protocol error and is not kept.",
    steps: [subscribe(), snapshotResult(1, snapshot(1, 0, "s2"))],
    sessions: ["s1"],
    check(outputs, engine) {
      assert(outputs[1]!.some((o) => o.type === "protocol_error") && engine.session("s1") === undefined, "not kept");
    },
  },
  {
    file: "events-without-snapshot-are-ignored.json",
    description: "Events for a session the client has no snapshot of are ignored.",
    steps: [{ do: "receive", frames: [event(1, title("a"))] }],
    sessions: ["s1"],
    check(outputs) {
      assert(outputs[0]!.length === 0, "ignored");
    },
  },
  {
    file: "unsubscribe-drops-the-snapshot.json",
    description: "After unsubscribing the snapshot is gone and later events are ignored.",
    steps: [subscribe(), snapshotResult(1), command("session/unsubscribe", { session: "s1" }), { do: "receive", frames: [result(2, {}), event(1, title("a"))] }],
    sessions: ["s1"],
    check(_o, engine) {
      assert(engine.session("s1") === undefined, "dropped");
    },
  },
  {
    file: "terminal-attach.json",
    description: "Subscribing with the terminal gives a channel; terminal output on it, state and dropped-input reports come through; input goes out on the channel.",
    steps: [
      subscribe({ terminal: true }),
      snapshotResult(1, snapshot(), { terminal: terminalInfo(1) }),
      {
        do: "receive",
        frames: [
          { kind: 2, channel: 1, text: "$ ls\r\n" },
          note("terminal/state", { channel: 1, cols: 100, rows: 30, controller: { kind: "client", conn: "c1" } }),
          note("terminal/input_dropped", { channel: 1, from: 2, to: 3, reason: "local_input" }),
        ],
      },
      { do: "terminal_input", channel: 1, text: "y" },
    ],
    sessions: ["s1"],
    terminals: ["s1"],
    check(outputs, engine) {
      assert(engine.terminalChannel("s1") === 1, "channel");
      assert(types(outputs[2]!).join() === "terminal,terminal_state,input_dropped", "terminal plane");
    },
  },
  {
    file: "same-rev-is-not-newer.json",
    description: "An update with the same rev as the copy held is ignored, for items, interactions and pending inputs alike; the cursor still moves.",
    steps: [
      subscribe(),
      snapshotResult(1, {
        ...snapshot(1, 3),
        turns: [turn],
        items: [item("m1", 2, "two")],
        interactions: [interaction("q1", 1, "Run the tests?")],
        inputs: [pendingInput("i1", 1, "queued", { position: 1 })],
      }),
      {
        do: "receive",
        frames: [
          event(4, { type: "item_updated", item: item("m1", 2, "other") }),
          event(5, { type: "interaction_updated", interaction: interaction("q1", 1, "Something else?") }),
          event(6, { type: "input_updated", input: pendingInput("i1", 1, "sending") }),
        ],
      },
    ],
    sessions: ["s1"],
    check(outputs, engine) {
      const s = engine.session("s1")!;
      assert(types(outputs[2]!).every((t) => t === "session_changed") && s.cursor.seq === 6, "the cursor moves");
      assert((s.items[0]!.body as { text: string }).text === "two", "the item is kept");
      assert(s.interactions[0]!.title === "Run the tests?", "the interaction is kept");
      assert(s.inputs[0]!.state === "queued", "the input is kept");
    },
  },
  {
    file: "closed-inputs.json",
    description: "Only final failures and cancellations that remove a pending input report its outcome before the changed snapshot.",
    steps: [
      subscribe(),
      snapshotResult(1, {
        ...snapshot(1, 1),
        inputs: [pendingInput("a", 1, "sending", { kind: "steer" }), pendingInput("b", 1, "queued")],
      }),
      {
        do: "receive",
        frames: [
          event(2, { type: "input_updated", input: pendingInput("a", 1, "failed", { kind: "steer" }) }),
          event(3, { type: "input_updated", input: pendingInput("a", 2, "failed", { kind: "steer" }) }),
          event(3, { type: "input_updated", input: pendingInput("a", 2, "failed", { kind: "steer" }) }),
          event(4, { type: "input_updated", input: pendingInput("b", 2, "failed", { retryable: true }) }),
          event(5, { type: "input_updated", input: pendingInput("b", 3, "cancelled") }),
        ],
      },
    ],
    sessions: ["s1"],
    check(outputs, engine) {
      const changes = outputs[2]!;
      assert(types(changes).join() === "session_changed,input_closed,session_changed,session_changed,input_closed,session_changed", "only removals close inputs");
      assert(changes[1]?.type === "input_closed" && changes[1].input.state === "failed", "steer failed");
      assert(changes[4]?.type === "input_closed" && changes[4].input.state === "cancelled", "prompt cancelled");
      assert(engine.session("s1")!.inputs.length === 0, "both left the list");
    },
  },
  {
    file: "terminal-channels.json",
    description:
      "terminal/attach and terminal/take_control name the terminal channel, also without a subscription; terminal/detach, session/unsubscribe and subscribing again without the terminal drop it.",
    steps: [
      // s1: subscribed, then attached; s2: attached only; s3: detached; s4: took control; s5: unsubscribed; s6: subscribed again without the terminal.
      subscribe(),
      command("terminal/attach", { session: "s1" }),
      command("terminal/attach", { session: "s2" }),
      subscribe({ session: "s3", terminal: true }),
      command("terminal/take_control", { session: "s4" }),
      subscribe({ session: "s5", terminal: true }),
      subscribe({ session: "s6", terminal: true }),
      {
        do: "receive",
        frames: [
          snapshotFrame(1),
          result(2, terminalInfo(2)),
          result(3, terminalInfo(3)),
          snapshotFrame(4, snapshot(1, 0, "s3"), { terminal: terminalInfo(4) }),
          result(5, terminalInfo(5)),
          snapshotFrame(6, snapshot(1, 0, "s5"), { terminal: terminalInfo(6) }),
          snapshotFrame(7, snapshot(1, 0, "s6"), { terminal: terminalInfo(7) }),
        ],
      },
      command("terminal/detach", { session: "s3" }),
      command("session/unsubscribe", { session: "s5" }),
      subscribe({ session: "s6" }),
      { do: "receive", frames: [result(8, {}), result(9, {}), snapshotFrame(10, snapshot(1, 0, "s6"))] },
    ],
    sessions: [],
    terminals: ["s1", "s2", "s3", "s4", "s5", "s6"],
    check(_o, engine) {
      const channels = ["s1", "s2", "s3", "s4", "s5", "s6"].map((id) => engine.terminalChannel(id) ?? null);
      assert(channels.join() === "2,3,,5,,", `channels ${channels.join()}`);
    },
  },
  {
    file: "session-list.json",
    description: "Listing and watching: changes with consecutive seq update the list; a jump asks to list again.",
    steps: [
      command("sessions/list", {}),
      { do: "receive", frames: [result(1, { sessions: [], cursor: { epoch: 5, seq: 2 } })] },
      command("sessions/watch", { watch: true, after: { epoch: 5, seq: 2 } }),
      { do: "receive", frames: [result(2, { cursor: { epoch: 5, seq: 2 }, reset: false })] },
      {
        do: "receive",
        frames: [
          note("sessions/changed", {
            cursor: { epoch: 5, seq: 3 },
            upsert: [
              {
                id: "s1",
                agent: session().agent,
                source: "terminal",
                state: session().state,
                pending_interactions: 1,
                pending_inputs: 0,
                read_only: false,
                created_at: AT,
                updated_at: AT,
                last_activity_at: AT,
              },
            ],
          }),
          note("sessions/changed", { cursor: { epoch: 5, seq: 5 }, remove: ["s1"] }),
        ],
      },
    ],
    sessions: [],
    check(outputs, engine) {
      assert(types(outputs[4]!).join() === "list_changed,list_reset", "one change, then a jump");
      assert(
        engine
          .list()
          .map((s) => s.id)
          .join() === "s1",
        "the list before the jump",
      );
    },
  },
  {
    file: "create-with-user-title.json",
    description: "A client supplies a user title at creation and gets it back with its source.",
    steps: [
      command("session/create", { agent: "example", title: "Review", title_source: "user", idempotency_key: "create" }),
      { do: "receive", frames: [result(1, { session: { ...session(), title: "Review", title_source: "user" } })] },
    ],
    sessions: [],
    check(outputs) {
      const sent = outputs[0]![0]!;
      assert(sent.type === "send", "creation request sent");
      const request = CommandSchema.parse((decodeFramesJson(sent.bytes)[0] as FrameJson).json);
      assert(request.method === "session/create" && request.params.title_source === "user", "request carries the title source");
      const reply = outputs[1]![0]!;
      assert(reply.type === "response" && reply.outcome.ok, "creation succeeded");
    },
  },
  {
    file: "command-is-a-framed-request.json",
    description: "A command goes out as one JSON-RPC request in one frame, ids from 1.",
    steps: [command("session/prompt", { session: "s1", input_id: "i1", parts: [{ type: "text", text: "hi" }], ext: { _app: { from: "x" } } })],
    sessions: [],
    check(outputs) {
      assert(outputs[0]!.length === 1 && outputs[0]![0]!.type === "send", "one frame");
    },
  },
  {
    file: "extensions-and-hosts.json",
    description: "Extension requests, extension notifications (`_<ns>/...`) and `hosts/changed` are surfaced; unknown standard notifications are ignored.",
    config: { request_timeout_ms: 100 },
    steps: [
      { do: "request", method: "_atrium/watch", params: { topic: "devices" } },
      { do: "receive", frames: [result(1, { cursor: { epoch: 1, seq: 0 } })] },
      {
        do: "receive",
        frames: [
          note("hosts/changed", { host: { host: { id: "h1", name: "Workstation" }, status: "connected", mirror: true, capabilities: { "bridge.lifecycle@1": { agents: [] } } } }),
          note("_atrium/changed", { topic: "devices", upserts: [{ id: "d1" }] }),
          rpc({ method: "_atrium/ping" }),
          note("future/unknown", { ignored: true }),
          note("hosts/changed", { bad: true }),
        ],
      },
      { do: "request", method: "_atrium/slow", params: { id: "x" } },
      { do: "tick", now_ms: 100 },
    ],
    sessions: [],
    check(outputs) {
      assert(types(outputs[0]!).join() === "send", "extension request sent");
      assert(types(outputs[1]!).join() === "response", "extension response delivered");
      assert(types(outputs[2]!).join() === "host_changed,notification,notification,protocol_error", "hosts/changed and _<ns>/... surfaced, unknown standard ignored, bad hosts/changed reported");
      assert(types(outputs[4]!).join() === "timed_out", "extension request times out");
    },
  },
];

for (const c of cases) {
  const engine = new ClientEngine(clientConfigOf(c.config));
  const outputs: ClientOutput[][] = [];
  const steps = c.steps.map((step) => {
    let out: ClientOutput[] = [];
    switch (step.do) {
      case "command":
        out = engine.command(CommandSchema.parse(step.command));
        break;
      case "request":
        out = engine.request(step.method, step.params);
        break;
      case "receive": {
        const bytes = step.frames.flatMap((f) => [...encodeFrameJson(f)]);
        out = engine.onBytes(Uint8Array.from(bytes));
        break;
      }
      case "receive_hex":
        throw new Error("not used");
      case "tick":
        out = engine.tick(step.now_ms);
        break;
      case "terminal_input":
        out = engine.terminalInput(step.channel, utf8Encode(step.text));
        break;
    }
    outputs.push(out);
    return { ...step, expect: out.map(clientOutputJson) };
  });
  c.check(outputs, engine);
  const sessions = Object.fromEntries(c.sessions.map((id) => [id, engine.session(id) ?? null]));
  const json = {
    description: c.description,
    ...(c.config ? { config: c.config } : {}),
    steps,
    ...(c.sessions.length > 0 ? { sessions } : {}),
    ...(c.terminals ? { terminals: Object.fromEntries(c.terminals.map((id) => [id, engine.terminalChannel(id) ?? null])) } : {}),
  };
  writeFileSync(join(DIR, c.file), `${JSON.stringify(json, null, 2)}\n`);
}
console.log(`wrote ${cases.length} client cases`);
