import { describe, expect, test } from "bun:test";
import { type Event, type EventEnvelope, type JsonValue, type Session, type SessionSnapshot, type SessionSummary, utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import { encodeFrame, encodeMessage, FrameDecoder, FrameKind, notification, success } from "@agent-bridge/wire";

import { ClientEngine, type ClientOutput } from "../src/index.js";

const AT = "2026-01-01T00:00:00.000Z";
const session: Session = {
  id: "s1",
  agent: { id: "example", support: "supported" },
  source: "terminal",
  state: { presence: "live", activity: "idle", since: AT, fresh: true },
  capabilities: {},
  created_at: AT,
  updated_at: AT,
  last_activity_at: AT,
};
const snapshot = (epoch = 1, seq = 0): SessionSnapshot => ({ session, cursor: { epoch, seq }, turns: [], items: [], interactions: [], inputs: [], has_more_before: false });
const rpc = (message: Parameters<typeof encodeMessage>[0]) => encodeFrame(FrameKind.Rpc, 0, encodeMessage(message));
const event = (seq: number, e: Event, epoch = 1): Uint8Array => rpc(notification("session/event", { session: "s1", epoch, seq, event: e } as unknown as Record<string, JsonValue>));
const title = (t: string): Event => ({ type: "session_updated", patch: { title: t } });
const types = (outputs: readonly ClientOutput[]) => outputs.map((o) => o.type);

function subscribed(engine: ClientEngine, result: object = { mode: "snapshot", snapshot: snapshot() }): void {
  const [send] = engine.command({ method: "session/subscribe", params: { session: "s1" } });
  if (send?.type !== "send" || send.request === undefined) throw new Error("no request");
  engine.onBytes(rpc(success(send.request, result as JsonValue)));
}

describe("subscribing", () => {
  test("a restored session ignores an old unsubscribe and becomes live only at the replay boundary", () => {
    const engine = new ClientEngine();
    const saved = snapshot(1, 2);
    engine.command({ method: "session/unsubscribe", params: { session: "s1" } });
    engine.restoreSession(saved);
    expect(engine.isSessionSynced("s1")).toBe(false);
    expect(engine.onBytes(event(3, title("stale")))).toEqual([]);
    engine.command({ method: "session/subscribe", params: { session: "s1", after: saved.cursor } });
    const cursor = { epoch: 1, seq: 3 };
    engine.onBytes(rpc(success(2, { mode: "replay", cursor })));
    expect(types(engine.onBytes(rpc(success(1, {}))))).toEqual(["response"]);
    engine.onBytes(event(3, title("new")));
    expect(engine.isSessionSynced("s1")).toBe(false);
    engine.onBytes(rpc(notification("session/synced", { session: "s1", cursor })));
    expect(engine.isSessionSynced("s1")).toBe(true);
    expect(engine.session("s1")?.session.title).toBe("new");
    expect(saved.cursor.seq).toBe(2);
  });

  test("a snapshot, then events in order; duplicates are ignored", () => {
    const engine = new ClientEngine();
    subscribed(engine);
    expect(types(engine.onBytes(event(1, title("a"))))).toEqual(["session_changed"]);
    expect(engine.onBytes(event(1, title("a")))).toEqual([]);
    expect(engine.session("s1")?.session.title).toBe("a");
  });

  test("a gap asks to resubscribe after the cursor; nothing is applied until then", () => {
    const engine = new ClientEngine();
    subscribed(engine);
    engine.onBytes(event(1, title("a")));
    expect(engine.onBytes(event(3, title("c")))).toEqual([{ type: "resync", session: "s1", reason: "gap", after: { epoch: 1, seq: 1 } }]);
    expect(engine.onBytes(event(2, title("b")))).toEqual([]);
    expect(engine.session("s1")?.session.title).toBe("a");
  });

  test("an event of another epoch is never a duplicate: resubscribe without a cursor", () => {
    const engine = new ClientEngine();
    subscribed(engine);
    engine.onBytes(event(1, title("a")));
    expect(engine.onBytes(event(1, title("x"), 2))).toEqual([{ type: "resync", session: "s1", reason: "epoch_changed" }]);
  });

  test("session/reset asks for a new snapshot; the next snapshot is taken as is", () => {
    const engine = new ClientEngine();
    subscribed(engine);
    expect(engine.onBytes(rpc(notification("session/reset", { session: "s1", epoch: 2, reason: "rewound" })))).toEqual([{ type: "resync", session: "s1", reason: "rewound" }]);
    subscribed(engine, { mode: "snapshot", snapshot: snapshot(2, 5), reset: "rewound" });
    expect(engine.session("s1")?.cursor).toEqual({ epoch: 2, seq: 5 });
    expect(types(engine.onBytes(event(6, title("b"), 2)))).toEqual(["session_changed"]);
  });

  test("a replay keeps the snapshot, applies the missed events, and ends with synced", () => {
    const engine = new ClientEngine();
    subscribed(engine);
    engine.onBytes(event(1, title("a")));
    subscribed(engine, { mode: "replay", cursor: { epoch: 1, seq: 3 } });
    engine.onBytes(event(2, title("b")));
    engine.onBytes(event(3, title("c")));
    expect(engine.onBytes(rpc(notification("session/synced", { session: "s1", cursor: { epoch: 1, seq: 3 } })))).toEqual([{ type: "synced", session: "s1" }]);
    expect(engine.session("s1")?.session.title).toBe("c");
  });
});

describe("notifications", () => {
  test("streamed text is kept per item and version; out of step it is dropped", () => {
    const engine = new ClientEngine({ capabilities: { "stream.delta@1": {} } });
    subscribed(engine);
    const item = {
      id: "m",
      turn: "t",
      pos: 2,
      rev: 1,
      actor: { kind: "agent" },
      created_at: AT,
      final: false,
      fallback: "",
      body: { type: "agent_message", text: "" },
      source: { decoder: "x", decoder_version: "1", channel: "transcript" },
    };
    engine.onBytes(event(1, { type: "turn_started", turn: { id: "t", pos: 1, initiator: { kind: "user" }, status: "running", started_at: AT } }));
    engine.onBytes(event(2, { type: "item_added", item } as Event));
    const stream = (chunk: number, append: string, rev = 1) => rpc(notification("session/item_stream", { session: "s1", item: "m", rev, chunk, field: "text", append }));
    engine.onBytes(stream(1, "He"));
    engine.onBytes(stream(2, "llo"));
    expect(engine.streamText("s1", "m")).toEqual({ field: "text", text: "Hello" });
    engine.onBytes(stream(4, "!"));
    expect(engine.streamText("s1", "m")).toBeUndefined();
  });

  test("status merges; the bridge's ping is answered", () => {
    const engine = new ClientEngine();
    subscribed(engine);
    engine.onBytes(rpc(notification("session/status", { session: "s1", typing: { where: "local" } })));
    expect(engine.status("s1")?.typing).toEqual({ where: "local" });
    engine.onBytes(rpc(notification("session/status", { session: "s1", typing: null })));
    expect(engine.status("s1")?.typing).toBeUndefined();
    const [reply] = engine.onBytes(rpc({ kind: "request", id: "ping-1", method: "ping", params: {} }));
    const frame = new FrameDecoder().push((reply as { bytes: Uint8Array }).bytes).frames[0]!;
    expect(JSON.parse(utf8Decode(frame.payload))).toEqual({ jsonrpc: "2.0", id: "ping-1", result: {} });
  });

  test("the session list follows sessions/changed with consecutive seq; a jump asks to list again", () => {
    const engine = new ClientEngine();
    const [send] = engine.command({ method: "sessions/watch", params: { watch: true } });
    engine.onBytes(rpc(success((send as { request: number }).request, { cursor: { epoch: 9, seq: 4 }, reset: false })));
    const summary: SessionSummary = {
      id: "s1",
      agent: session.agent,
      source: "terminal",
      state: session.state,
      pending_interactions: 0,
      pending_inputs: 0,
      read_only: false,
      created_at: AT,
      updated_at: AT,
      last_activity_at: AT,
    };
    expect(types(engine.onBytes(rpc(notification("sessions/changed", { cursor: { epoch: 9, seq: 5 }, upsert: [summary as JsonValue] }))))).toEqual(["list_changed"]);
    expect(engine.list().map((s) => s.id)).toEqual(["s1"]);
    expect(types(engine.onBytes(rpc(notification("sessions/changed", { cursor: { epoch: 9, seq: 7 }, remove: ["s1"] }))))).toEqual(["list_reset"]);
  });

  test("terminal frames, state and dropped input reports", () => {
    const engine = new ClientEngine();
    expect(engine.onBytes(encodeFrame(FrameKind.TerminalOutput, 3, utf8Encode("hi")))).toEqual([{ type: "terminal", channel: 3, bytes: utf8Encode("hi") }]);
    const dropped = engine.onBytes(rpc(notification("terminal/input_dropped", { channel: 3, from: 2, to: 4, reason: "local_input" })));
    expect(dropped).toEqual([{ type: "input_dropped", dropped: { channel: 3, from: 2, to: 4, reason: "local_input" } }]);
  });

  test("hosts/changed and _<ns>/... extension notifications are surfaced; unknown standard notifications are ignored", () => {
    const engine = new ClientEngine();
    const host = { host: { id: "h1", name: "Workstation" }, status: "connected" as const, mirror: true, capabilities: {} };
    expect(engine.onBytes(rpc(notification("hosts/changed", { host })))).toEqual([{ type: "host_changed", host }]);
    expect(engine.onBytes(rpc(notification("_atrium/changed", { topic: "devices" })))).toEqual([{ type: "notification", method: "_atrium/changed", params: { topic: "devices" } }]);
    expect(engine.onBytes(rpc({ kind: "notification", method: "_atrium/ping" }))).toEqual([{ type: "notification", method: "_atrium/ping" }]);
    expect(engine.onBytes(rpc(notification("future/something", { a: 1 })))).toEqual([]);
    expect(engine.onBytes(rpc(notification("_BAD/x", {})))).toEqual([]);
    expect(types(engine.onBytes(rpc(notification("hosts/changed", { bad: true }))))).toEqual(["protocol_error"]);
  });
});

describe("requests", () => {
  test("time out once; a late response is ignored", () => {
    const engine = new ClientEngine({ requestTimeoutMs: 100 });
    const [send] = engine.command({ method: "ping", params: {} });
    const id = (send as { request: number }).request;
    expect(engine.tick(150)).toEqual([{ type: "timed_out", request: id }]);
    expect(engine.onBytes(rpc(success(id, {})))).toEqual([]);
  });

  test("generic request sends extension methods and returns responses", () => {
    const engine = new ClientEngine({ requestTimeoutMs: 100 });
    const [send] = engine.request("_atrium/watch", { topic: "devices" });
    expect(send?.type).toBe("send");
    const id = (send as { request: number }).request;
    const frame = new FrameDecoder().push((send as { bytes: Uint8Array }).bytes).frames[0]!;
    expect(JSON.parse(utf8Decode(frame.payload))).toEqual({ jsonrpc: "2.0", id, method: "_atrium/watch", params: { topic: "devices" } });
    expect(engine.onBytes(rpc(success(id, { ok: true })))).toEqual([{ type: "response", request: id, outcome: { ok: true, value: { ok: true } } }]);
  });
});

void (null as unknown as EventEnvelope);
