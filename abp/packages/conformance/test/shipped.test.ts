/**
 * The shipped store on its own: an outbox in memory and an aggregator that
 * hosts it (HostedHub). What is durable when, what a restart knows without
 * the aggregator, checkpoints, an outbox that fails, and a link that goes
 * silent.
 */
import { describe, expect, test } from "bun:test";
import { ShippedStore, type ShippedStoreError, StoreUnavailableError } from "@agent-bridge/bridge";
import type { RawRecord } from "@agent-bridge/protocol";
import { encodeFrame, FrameKind } from "@agent-bridge/wire";

import { echoScript, HostedHub, hostedStores, MemoryOutbox, MemoryStore, storeSuiteSummary, turn, World } from "../src/index.js";

const raw = (seq: number): RawRecord => ({ seq, channel: "hook", data: { text: `record ${seq}` } });

async function hosted(options: Parameters<typeof ShippedStore.from>[2] = {}) {
  const outbox = new MemoryOutbox();
  const hubStore = new MemoryStore();
  const hub = new HostedHub(hubStore, undefined, options.maxFramePayload);
  await hub.start();
  const store = ShippedStore.from(outbox, await outbox.read(), options);
  await hub.attach(store);
  return { outbox, hubStore, hub, store };
}

describe("a shipped store", () => {
  test("a write is durable once it is in the outbox; it is shipped in order, and a checkpoint trims what was acknowledged", async () => {
    const { outbox, hubStore, hub, store } = await hosted({ checkpointEvery: 3 });
    for (let seq = 1; seq <= 7; seq++) await store.appendRaw("s1", raw(seq));
    await store.writeCursor("s1", "/path/to/user/a.jsonl", { offset: 42 });
    await hub.settle();
    expect((await hubStore.readRaw("s1")).map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(store.unacknowledged).toBe(0);
    expect(outbox.checkpoints).toBeGreaterThan(0);
    expect(outbox.records.length).toBeLessThan(8);
    // A restart reads the checkpoint and what follows it: the same heads, without the aggregator.
    const again = ShippedStore.from(outbox, outbox.contents());
    expect(await again.head("s1")).toEqual(await store.head("s1"));
    expect((await again.head("s1")).raw_seq).toBe(7);
    expect(again.sessions()).toEqual(["s1"]);
  });

  test("without the aggregator: writes keep landing in the outbox, reads fail as unreachable, and a restart knows the heads; once it is back, everything is shipped once", async () => {
    const { outbox, hubStore, hub, store } = await hosted();
    await store.appendRaw("s1", raw(1));
    await hub.settle();
    await hub.down();
    await store.appendRaw("s1", raw(2));
    await store.beginEpoch("s1", 1, "x@1");
    await store.appendEvent("s1", { session: "s1", epoch: 1, seq: 1, event: { type: "session_updated", patch: {} } });
    expect(store.unacknowledged).toBe(3);
    await expect(store.readRaw("s1")).rejects.toBeInstanceOf(StoreUnavailableError);
    const restarted = ShippedStore.from(outbox, outbox.contents());
    expect(await restarted.head("s1")).toMatchObject({ raw_seq: 2, epoch: 1, event_seq: 1, decoder: "x@1" });
    await expect(restarted.appendRaw("s1", raw(2))).rejects.toThrow();
    await restarted.appendRaw("s1", raw(3));
    await hub.attach(restarted);
    await hub.up();
    expect(restarted.unacknowledged).toBe(0);
    expect((await hubStore.readRaw("s1")).map((r) => r.seq)).toEqual([1, 2, 3]);
    expect((await hubStore.readEvents("s1", 1)).map((e) => e.seq)).toEqual([1]);
    expect((await restarted.readRaw("s1", { from: 2 })).map((r) => r.seq)).toEqual([2, 3]);
  });

  test("discarding drops what was not acknowledged, also a write still on its way to the outbox; heads stay, and what is written after ships as usual", async () => {
    const { outbox, hubStore, hub, store } = await hosted();
    await store.appendRaw("s1", raw(1));
    await hub.settle();
    await hub.down();
    await store.appendRaw("s1", raw(2));
    const late = store.appendRaw("s2", raw(1));
    await store.discard();
    await late;
    expect(store.unacknowledged).toBe(0);
    expect(outbox.records).toEqual([]);
    const restarted = ShippedStore.from(outbox, outbox.contents());
    expect((await restarted.head("s1")).raw_seq).toBe(2);
    expect(restarted.sessions().sort()).toEqual(["s1", "s2"]);
    await restarted.appendRaw("s1", raw(3));
    await hub.attach(restarted);
    await hub.up();
    expect(restarted.unacknowledged).toBe(0);
    expect((await hubStore.readRaw("s1")).map((r) => r.seq)).toEqual([1, 3]);
    expect(await hubStore.readRaw("s2")).toEqual([]);
  });

  test("appends that do not follow are refused before they reach the outbox; an outbox that fails refuses the writes, and the next ones are checked against what it has", async () => {
    const { outbox, store } = await hosted();
    await store.appendRaw("s1", raw(1));
    await expect(store.appendRaw("s1", raw(1))).rejects.toThrow("does not follow");
    outbox.failing = 1;
    await expect(store.appendRaw("s1", raw(2))).rejects.toThrow("disk full");
    await store.appendRaw("s1", raw(2));
    expect((await store.head("s1")).raw_seq).toBe(2);
    expect(outbox.records.map((r) => r.n)).toEqual([1, 3]);
  });

  test("a batch larger than a record is split into records the aggregator stores together, also when there are more of them than the window", async () => {
    const { hubStore, hub, store } = await hosted({ recordBytes: 64, window: 2 });
    await store.writeBatch(
      "s1",
      [1, 2, 3, 4, 5].map((seq) => ({ type: "store_raw" as const, session: "s1", record: raw(seq) })),
    );
    await hub.settle();
    expect((await hubStore.readRaw("s1")).map((r) => r.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(store.unacknowledged).toBe(0);
  });

  test("a read comes after every write accepted before it, also one still on its way to the outbox", async () => {
    const { outbox, hub, store } = await hosted();
    await store.putSummary(storeSuiteSummary("s1", "2026-01-01T00:00:01.000Z", { title: "old" }));
    await hub.settle();
    // The outbox is slow: the next append waits.
    let release: () => void = () => undefined;
    const append = outbox.append.bind(outbox);
    outbox.append = (records) => new Promise<void>((resolve) => (release = () => void append(records).then(resolve)));
    const put = store.putSummary(storeSuiteSummary("s1", "2026-01-01T00:00:02.000Z", { title: "new" }));
    const list = store.listSummaries({ limit: 10 });
    // The append has started and waits.
    for (let i = 0; i < 10; i++) await Promise.resolve();
    release();
    await put;
    await hub.settle();
    expect((await list).summaries.map((x) => x.title)).toEqual(["new"]);
  });

  test("a link the aggregator stays silent on is dropped, and a read it does not answer fails as unreachable", async () => {
    let now = 0;
    const outbox = new MemoryOutbox();
    const store = ShippedStore.from(outbox, await outbox.read(), { clock: { now: () => now } });
    const sent: Uint8Array[] = [];
    store.connected((bytes) => void sent.push(bytes));
    // The aggregator answers `store/open`, then nothing more.
    const open = frame({ jsonrpc: "2.0", id: 1, result: { protocol_version: "draft" } });
    store.received(open);
    expect(store.linked).toBe(true);
    const read = store.readRaw("s1");
    now += 30_000;
    store.tick();
    await expect(read).rejects.toBeInstanceOf(StoreUnavailableError);
    now += 30_000;
    store.tick();
    expect(store.linked).toBe(false);
  });

  test("a page of turns larger than a frame comes in parts, each of whole turns", async () => {
    const { hub, hubStore, store } = await hosted({ maxFramePayload: 8192, recordBytes: 1024 });
    await store.beginEpoch("s1", 1, "x@1");
    for (let n = 1; n <= 12; n++) await putTurn(store, n, 1500);
    await hub.settle();
    const whole = await hubStore.readTurns("s1", 1, { limit: 500 });
    expect(JSON.stringify(whole).length).toBeGreaterThan(8192);
    const pages = [await store.readTurns("s1", 1, { limit: 500 })];
    while (pages[0]!.has_more_before) pages.unshift(await store.readTurns("s1", 1, { before_pos: pages[0]!.turns[0]!.pos, limit: 500 }));
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.flatMap((p) => p.turns)).toEqual(whole.turns);
    expect(pages.flatMap((p) => p.items)).toEqual(whole.items);
    expect(store.linked).toBe(true);
  });

  test("a list is cut by its bytes, not its characters", async () => {
    const { hub, store } = await hosted({ maxFramePayload: 8192, recordBytes: 1024 });
    // Three bytes each in UTF-8: a frame's worth of characters is three frames.
    const text = "记".repeat(600);
    for (let seq = 1; seq <= 12; seq++) await store.appendRaw("s1", { seq, channel: "transcript", data: { text } });
    await hub.settle();
    expect((await store.readRaw("s1")).map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(store.linked).toBe(true);
  });

  test("an answer no frame can hold is refused, for good, and the link stays", async () => {
    const { hub, store } = await hosted({ maxFramePayload: 8192, recordBytes: 1024 });
    await store.beginEpoch("s1", 1, "x@1");
    await putTurn(store, 1, 5000, 2);
    await putTurn(store, 2, 100);
    await hub.settle();
    expect((await store.readTurns("s1", 1, { limit: 500 })).turns.map((t) => t.id)).toEqual(["t2"]);
    const error = await store.readTurns("s1", 1, { before_pos: 200, limit: 500 }).catch((e: unknown) => e);
    expect(String(error)).toContain("more than a frame holds");
    expect(error).not.toBeInstanceOf(StoreUnavailableError);
    expect(store.linked).toBe(true);
  });

  test("a rewind in a session larger than a frame starts the new epoch with every turn that stays", async () => {
    const hubStore = new MemoryStore();
    const world = new World({ adapters: [echoScript.agent] }, hostedStores({ hubStore: () => hubStore, shipped: { maxFramePayload: 8192, recordBytes: 1024 } }).fresh());
    const session = await echoScript.start(world);
    for (let n = 1; n <= 12; n++) await turn(world, echoScript, session, n);
    const before = await hubStore.readTurns(session, 1, { limit: 500 });
    expect(before.turns.length).toBe(12);
    expect(JSON.stringify(before).length).toBeGreaterThan(8192);
    await echoScript.rewind!(world, session, before.turns.at(-1)!.id);
    const after = await hubStore.readTurns(session, 2, { limit: 500 });
    expect(after.turns.map((t) => t.id)).toEqual(before.turns.slice(0, -1).map((t) => t.id));
    expect(after.items.map((i) => i.id)).toEqual(before.items.filter((i) => i.turn !== before.turns.at(-1)!.id).map((i) => i.id));
  });

  test("a link that breaks, or that the aggregator stays silent on, is closed from this side, and the cause is told", async () => {
    let now = 0;
    const outbox = new MemoryOutbox();
    const errors: ShippedStoreError[] = [];
    let closed = 0;
    const store = ShippedStore.from(outbox, await outbox.read(), { clock: { now: () => now }, maxFramePayload: 64, onError: (_message, error) => errors.push(error) });
    const connect = () => {
      store.connected(
        () => undefined,
        () => closed++,
      );
      store.received(frame({ jsonrpc: "2.0", id: 1, result: { protocol_version: "draft" } }));
      expect(store.linked).toBe(true);
    };
    connect();
    const read = store.readRaw("s1");
    store.received(frame({ jsonrpc: "2.0", id: 2, result: { kind: "raw", records: [raw(1)] } }));
    await expect(read).rejects.toBeInstanceOf(StoreUnavailableError);
    expect([store.linked, closed]).toEqual([false, 1]);
    expect(errors).toEqual([{ code: "frame_too_large", bytes: expect.any(Number), limit: 64 }]);
    connect();
    now += 60_000;
    store.tick();
    expect([store.linked, closed, errors.at(-1)]).toEqual([false, 2, { code: "link_silent" }]);
    // The product says the link closed: nothing is left to close.
    connect();
    store.disconnected();
    expect(closed).toBe(2);
  });

  test("onOpen fires only after store/open succeeds and linked is true", async () => {
    const outbox = new MemoryOutbox();
    let opens = 0;
    let linkedInCallback = false;
    const store = ShippedStore.from(outbox, await outbox.read(), {
      onOpen: () => {
        opens++;
        linkedInCallback = store.linked;
      },
    });
    store.connected(() => undefined);
    expect(opens).toBe(0);
    expect(store.linked).toBe(false);
    store.received(frame({ jsonrpc: "2.0", id: 1, result: { protocol_version: "draft" } }));
    expect(opens).toBe(1);
    expect(linkedInCallback).toBe(true);
  });
});

/** Turn `t<n>` of session `s1`, at position n × 100, with `items` messages of `size` characters. */
async function putTurn(store: ShippedStore, n: number, size: number, items = 1): Promise<void> {
  const started_at = "2026-01-01T00:00:00.000Z";
  await store.putTurn("s1", 1, { id: `t${n}`, pos: n * 100, initiator: { kind: "user" }, status: "completed", started_at });
  for (let i = 1; i <= items; i++) {
    const text = "x".repeat(size);
    await store.putItem("s1", 1, {
      id: `t${n}-${i}`,
      turn: `t${n}`,
      pos: n * 100 + i,
      rev: 1,
      actor: { kind: "agent" },
      created_at: started_at,
      final: true,
      fallback: "",
      body: { type: "agent_message", text },
      source: { decoder: "x/terminal", decoder_version: "1", channel: "transcript" },
    });
  }
}

/** One JSON-RPC frame. */
function frame(message: object): Uint8Array {
  return encodeFrame(FrameKind.Rpc, 0, new TextEncoder().encode(JSON.stringify(message)));
}
