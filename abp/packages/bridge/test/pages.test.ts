import { describe, expect, test } from "bun:test";
import { type Event, type Interaction, type Item, type KnownEvent, knownEvent, type Session, type SubscribeFilter, type Turn } from "@agent-bridge/protocol";

import { boundText, filterEvent, fitPage, pageToken, parsePageToken, shapePage, snapshotFromPage, snapshotInteractions, Timeline } from "../src/index.js";

const AT = "2026-01-01T00:00:00.000Z";
const source = { decoder: "x/terminal", decoder_version: "1", channel: "transcript" };
const turn = (id: string, pos: number, status: Turn["status"] = "completed"): Turn => ({ id, pos, initiator: { kind: "user" }, status, started_at: AT });
const item = (id: string, turnId: string, pos: number, body: Item["body"], extra: Partial<Item> = {}): Item => ({
  id,
  turn: turnId,
  pos,
  rev: 1,
  actor: { kind: "agent" },
  created_at: AT,
  final: true,
  fallback: id,
  body,
  source,
  ...extra,
});
const call = (id: string, turnId: string, pos: number, kind: string, extra: Record<string, unknown> = {}) =>
  item(id, turnId, pos, { type: "tool_call", call_id: id, name: kind, kind, title: kind, status: "completed", input: null, ...extra } as Item["body"]);

describe("page tokens", () => {
  test("round trip, also pointing inside a turn; malformed tokens are refused", () => {
    expect(parsePageToken(pageToken(3, 17))).toEqual({ epoch: 3, beforePos: 17 });
    expect(parsePageToken(pageToken(3, 17, 12))).toEqual({ epoch: 3, beforePos: 17, itemBefore: 12 });
    for (const bad of ["", "3", "0.1", "a.b", "3.-1", "3.1.", "3.1.x", "3.1.2.3"]) expect(parsePageToken(bad)).toBeUndefined();
  });
});

describe("page size", () => {
  const big = (id: string, turnId: string, pos: number) => item(id, turnId, pos, { type: "agent_message", text: "x".repeat(400) });
  const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

  test("whole turns while they fit, newest first; the rest on the next page", () => {
    const page = { turns: [turn("t1", 1), turn("t2", 10), turn("t3", 20)], items: [big("a", "t1", 2), big("b", "t2", 11), big("c", "t3", 21)], interactions: [] as Interaction[] };
    const oneTurn = size(turn("t1", 1)) + size(big("a", "t1", 2));
    const max = 200 + 2 * oneTurn + 20; // two turns, not three
    const fitted = fitPage(page, max);
    expect(fitted.turns.map((t) => t.id)).toEqual(["t2", "t3"]);
    expect([fitted.cut, fitted.next]).toEqual([true, { beforePos: 10 }]);
    expect(size({ turns: fitted.turns, items: fitted.items, interactions: fitted.interactions, has_more_before: true, before: "1.10" })).toBeLessThanOrEqual(max);
    expect(fitPage(page, 1 << 20)).toMatchObject({ cut: false });
  });

  test("a turn larger than a page is cut by bytes, newest items first, the token pointing inside it", () => {
    const items = Array.from({ length: 10 }, (_, i) => big(`i${i}`, "t1", 2 + i));
    const page = { turns: [turn("t1", 1)], items, interactions: [{ id: "p", turn: "t1" } as Interaction] };
    const max = 200 + size(turn("t1", 1)) + size(page.interactions[0]) + 2 * size(items[0]) + 20; // two items, not three
    const fitted = fitPage(page, max);
    expect(fitted.turns.map((t) => t.id)).toEqual(["t1"]);
    expect(fitted.items.map((i) => i.id)).toEqual(["i8", "i9"]);
    expect(fitted.interactions.map((i) => i.id)).toEqual(["p"]);
    expect(fitted.next).toEqual({ beforePos: 2, itemBefore: 10 });
    expect(size({ turns: fitted.turns, items: fitted.items, interactions: fitted.interactions, has_more_before: true, before: "1.2.10" })).toBeLessThanOrEqual(max);
    // At least one item, whatever the limit.
    expect(fitPage(page, 10).items.map((i) => i.id)).toEqual(["i9"]);
  });

  test("a snapshot keeps room for the open interactions of turns that are cut away", () => {
    const turns = [turn("t1", 1), turn("t2", 10), turn("t3", 20), turn("t4", 30)];
    const items = turns.map((t) => big(`i-${t.id}`, t.id, t.pos + 1));
    const open = [{ id: "p", turn: "t1", rev: 1, state: "pending", subject: { plan: "y".repeat(700) } } as unknown as Interaction];
    const whole = { turns, items, interactions: open, has_more_before: false };
    const at = { session: {} as Session, cursor: { epoch: 1, seq: 40 }, inputs: [], open };
    const max = 500 + size(open) + 2 * (size(turns[0]) + size(items[0])); // with the interaction two turns, without it three
    const snapshot = snapshotFromPage(whole, { ...at, maxBytes: max });
    expect(snapshot.interactions.map((i) => i.id)).toEqual(["p"]);
    expect(snapshot.turns.map((t) => t.id)).toEqual(["t3", "t4"]);
    expect([snapshot.has_more_before, snapshot.before]).toEqual([true, pageToken(1, 20)]);
    expect(size({ turns: snapshot.turns, items: snapshot.items, interactions: snapshot.interactions })).toBeLessThanOrEqual(max);
    expect(snapshotFromPage(whole, { ...at, maxBytes: 1 << 20 })).toMatchObject({ turns, items, has_more_before: false });
  });
});

describe("filtering", () => {
  const filtered = (event: Event, filter: SubscribeFilter) => filterEvent(event, knownEvent(event), filter);
  test("items of excluded types, tool kinds, hidden or sub-agent items become placeholders", () => {
    const reasoning = item("r", "t1", 2, { type: "reasoning", summary: true, text: "…" });
    const run = call("c", "t1", 3, "execute");
    const sub = item("s", "t1", 4, { type: "agent_message", text: "x" }, { actor: { kind: "subagent", id: "a" }, parent: "c" });
    const filter = { exclude_item_types: ["reasoning"], exclude_tool_kinds: ["execute"], exclude_subagent_items: true };
    expect(filtered({ type: "item_added", item: reasoning }, filter)).toEqual({ type: "filtered", event_type: "item_added", item: "r" });
    expect(filtered({ type: "item_updated", item: run }, filter)).toEqual({ type: "filtered", event_type: "item_updated", item: "c" });
    expect(filtered({ type: "item_added", item: sub }, filter).type).toBe("filtered");
    const keep = item("m", "t1", 5, { type: "agent_message", text: "hi" });
    expect(filtered({ type: "item_added", item: keep }, filter).type).toBe("item_added");
  });
});

describe("folding", () => {
  test("async messages remain at their positions without displacing the answer", () => {
    const page = {
      turns: [turn("t", 1)],
      items: [
        item("early", "t", 2, { type: "agent_message", delivery: "async", text: "Checking" }),
        call("c", "t", 3, "execute"),
        item("reply", "t", 4, { type: "agent_message", phase: "final", text: "Done" }),
        item("late", "t", 5, { type: "agent_message", delivery: "async", text: "Which?" }),
        item("child", "t", 6, { type: "agent_message", delivery: "async", text: "Nested" }, { parent: "c" }),
      ],
      interactions: [] as Interaction[],
    };
    expect(shapePage(page, { fold: true }).items.map((i) => i.id)).toEqual(["early", "reply", "late"]);
  });
  test("finished turns keep the user message, the last answer and interactions; running turns are whole", () => {
    const page = {
      turns: [turn("t1", 1), turn("t2", 10, "running")],
      items: [
        item("u1", "t1", 2, { type: "user_message", text: "q", origin: "client" }),
        call("c1", "t1", 3, "edit", { content: [{ type: "diff", path: { path: "a.ts" }, change: "modify" }] }),
        call("c2", "t1", 4, "execute", { status: "failed" }),
        item("a0", "t1", 5, { type: "agent_message", text: "draft" }),
        item("a1", "t1", 6, { type: "agent_message", text: "done" }),
        item("u2", "t2", 11, { type: "user_message", text: "q2", origin: "client" }),
        call("c3", "t2", 12, "read"),
      ],
      interactions: [] as Interaction[],
    };
    const shaped = shapePage(page, { fold: true });
    expect(shaped.items.map((i) => i.id)).toEqual(["u1", "a1", "u2", "c3"]);
    expect(shaped.folds).toEqual([{ turn: "t1", hidden_items: 3, tool_counts: { edit: 1, execute: 1 }, tool_names: ["edit", "execute"], changed_files: [{ path: "a.ts" }], errors: 1 }]);
    expect(shapePage(page, {}).items.length).toBe(7);
  });

  test("snapshots hold the open interactions wherever they are", () => {
    const open = { id: "p", rev: 2, state: "pending", turn: "old" } as Interaction;
    const done = { id: "q", rev: 1, state: "resolved", turn: "t1" } as Interaction;
    expect(snapshotInteractions([done], [open]).map((i) => i.id)).toEqual(["q", "p"]);
  });
});

describe("timeline", () => {
  const session = {
    id: "s",
    agent: { id: "x", support: "supported" },
    source: "terminal",
    state: { presence: "live", activity: "idle", since: AT, fresh: true },
    capabilities: {},
    created_at: AT,
    updated_at: AT,
    last_activity_at: AT,
  } as const;

  test("a delivered message retains its submitted upload refs while native messages keep their raw refs", () => {
    const tl = new Timeline({ ...session }, 1, 0, { maxItemText: 500, replayMax: 10, inputRetention: 10 });
    const append = (event: KnownEvent) => tl.append(event, event);
    append({
      type: "input_updated",
      input: {
        id: "input",
        rev: 0,
        kind: "prompt",
        state: "sending",
        created_at: AT,
        updated_at: AT,
        parts: [
          { type: "text", text: "look" },
          { type: "image", ref: "portable-image", name: "photo.jpg", mime: "image/jpeg" },
          { type: "attachment", ref: "portable-file", name: "notes.txt" },
        ],
      },
    });
    const native = [{ kind: "image", ref: "raw:42:0", name: "native.jpg" }];
    const message = { type: "user_message", text: "look", origin: "client", attachments: native } as const;
    const sent = append({ type: "item_added", item: item("sent", "t1", 0, { ...message, input_id: "input" }) });
    expect(sent?.writes).toMatchObject([
      {
        kind: "item",
        item: {
          body: {
            attachments: [
              { kind: "image", ref: "portable-image", name: "photo.jpg", mime: "image/jpeg" },
              { kind: "file", ref: "portable-file", name: "notes.txt" },
            ],
          },
        },
      },
    ]);
    const terminal = append({ type: "item_added", item: item("terminal", "t2", 0, { ...message, origin: "terminal" }) });
    expect(terminal?.writes).toMatchObject([{ kind: "item", item: { body: { attachments: native } } }]);
  });

  test("numbers events, sets pos when added and keeps it on update, counts rev, bounds long output", () => {
    const tl = new Timeline({ ...session }, 1, 0, { maxItemText: 10, replayMax: 2, inputRetention: 10 });
    const append = (event: KnownEvent) => tl.append(event, event);
    expect(append({ type: "turn_started", turn: turn("t1", 0, "running") })?.envelope.seq).toBe(1);
    const added = append({ type: "item_added", item: call("c", "t1", 0, "execute") })!;
    expect(added.envelope).toMatchObject({ epoch: 1, seq: 2 });
    expect((added.envelope.event as { item: Item }).item).toMatchObject({ pos: 2, rev: 1 });
    const updated = append({ type: "item_added", item: call("c", "t1", 0, "execute", { output: { text: "0123456789abcdef", bytes: 16 } }) })!;
    const after = (updated.envelope.event as { type: string; item: Item }).item;
    expect([updated.envelope.event.type, after.pos, after.rev]).toEqual(["item_updated", 2, 2]);
    expect((after.body as { output: { truncated?: string; bytes: number } }).output).toMatchObject({ truncated: "bridge", bytes: 16 });
    expect(tl.recent.map((e) => e.seq)).toEqual([2, 3]);
    expect(append({ type: "session_updated", patch: {} })).toBeUndefined();
  });

  test("long texts keep the start and the end and never split a character", () => {
    const text = "é".repeat(20);
    const b = boundText(text, 11);
    expect(b.truncated).toBe("bridge");
    expect(b.bytes).toBe(40);
    expect(b.text.startsWith("éé") && b.text.endsWith("éé") && !b.text.includes("\uFFFD")).toBe(true);
  });
});
