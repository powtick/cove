/**
 * A store that fails: reads and writes that throw are reported, answered
 * with errors clients can retry, and never stop the bridge; what comes after
 * is stored. (Lost events and the gap they leave are in lanes.test.ts; a
 * head or an event read that fails, in driver.test.ts.)
 */
import { describe, expect, spyOn, test } from "bun:test";
import type { Store } from "@agent-bridge/bridge";

import { echoScript, MemoryStore, turn, World } from "../src/index.js";

type Method = keyof Store;

/** A memory store whose methods fail the next `n` times they are called, for one session or all. */
class FlakyStore extends MemoryStore {
  readonly #failing = new Map<Method, { n: number; session?: string }>();

  fail(method: Method, n = 1, session?: string): void {
    this.#failing.set(method, { n, ...(session === undefined ? {} : { session }) });
  }

  #check(method: Method, session?: unknown): void {
    const f = this.#failing.get(method);
    if (!f || f.n <= 0 || (f.session !== undefined && f.session !== session)) return;
    f.n--;
    throw new Error(`${method} failed`);
  }

  override async readRaw(...a: Parameters<MemoryStore["readRaw"]>) {
    this.#check("readRaw", a[0]);
    return super.readRaw(...a);
  }
  override async readTurns(...a: Parameters<MemoryStore["readTurns"]>) {
    this.#check("readTurns", a[0]);
    return super.readTurns(...a);
  }
  override async listSummaries(...a: Parameters<MemoryStore["listSummaries"]>) {
    this.#check("listSummaries");
    return super.listSummaries(...a);
  }
  override async appendRaw(...a: Parameters<MemoryStore["appendRaw"]>) {
    this.#check("appendRaw", a[0]);
    return super.appendRaw(...a);
  }
  override async appendTerm(...a: Parameters<MemoryStore["appendTerm"]>) {
    this.#check("appendTerm", a[0]);
    return super.appendTerm(...a);
  }
  override async putTurn(...a: Parameters<MemoryStore["putTurn"]>) {
    this.#check("putTurn", a[0]);
    return super.putTurn(...a);
  }
  override async putItem(...a: Parameters<MemoryStore["putItem"]>) {
    this.#check("putItem", a[0]);
    return super.putItem(...a);
  }
  override async putSummary(...a: Parameters<MemoryStore["putSummary"]>) {
    this.#check("putSummary", a[0].id);
    return super.putSummary(...a);
  }
  override async writeCursor(...a: Parameters<MemoryStore["writeCursor"]>) {
    this.#check("writeCursor", a[0]);
    return super.writeCursor(...a);
  }
}

const script = echoScript;

describe("reads that fail", () => {
  test("raw records that cannot be read while a session loads: it is dropped, the request waiting for it gets an error, other sessions go on", async () => {
    const store = new FlakyStore();
    const world = new World({ adapters: [script.agent] }, store);
    const broken = await script.start(world);
    const fine = await script.start(world);
    await turn(world, script, broken, 1);
    await turn(world, script, fine, 1);
    const second = world.restart();
    // Opened again without their terminals: cold, read when first used.
    for (const id of [broken, fine]) await second.open({ ...second.specs.get(id)!, terminal: undefined });
    store.fail("readRaw", 1, broken);
    const phone = await second.connect("phone");
    expect(await phone.fails("session/subscribe", { session: broken })).toBe("unknown_session");
    expect(second.errors()).toContain("load_failed");
    expect(second.notices.some((n) => n.kind === "session_closed" && n.session === broken)).toBe(true);
    expect(second.bridge.engine.sessions()).toEqual([fine]);
    const snapshot = await phone.subscribe(fine);
    expect(snapshot.items.map((i) => i.body.type)).toContain("agent_message");
    // The product may open it again once the store reads.
    await second.open({ ...second.specs.get(broken)!, terminal: undefined });
    expect((await phone.subscribe(broken)).items.map((i) => i.body.type)).toContain("agent_message");
  });

  test("turns that cannot be read for a snapshot or a history page: store_failed, retryable, and asking again works", async () => {
    const store = new FlakyStore();
    const world = new World({ adapters: [script.agent], config: { tail_turns: 1 } }, store);
    const session = await script.start(world);
    for (const n of [1, 2, 3]) await turn(world, script, session, n);
    const phone = await world.connect("phone");
    store.fail("readTurns", 1, session);
    const failed = await phone.request("session/subscribe", { session });
    expect(failed.ok ? undefined : [failed.error.data?.name, failed.error.data?.retryable]).toEqual(["store_failed", true]);
    const snapshot = await phone.subscribe(session);
    expect(snapshot.turns.length).toBe(1);
    const before = (snapshot as { before?: string }).before;
    expect(before).toBeDefined();
    store.fail("readTurns", 1, session);
    const page = await phone.request("session/history", { session, epoch: snapshot.cursor.epoch, before: before! });
    expect(page.ok ? undefined : [page.error.data?.name, page.error.data?.retryable]).toEqual(["store_failed", true]);
    const again = (await phone.call("session/history", { session, epoch: snapshot.cursor.epoch, before: before! })) as { turns: unknown[] };
    expect(again.turns.length).toBe(2);
  });

  test("the turns cannot be read for a rewind: they stay, and what came after them is shown", async () => {
    const store = new FlakyStore();
    const world = new World({ adapters: [script.agent] }, store);
    const session = await script.start(world);
    for (const n of [1, 2]) await turn(world, script, session, n);
    const phone = await world.connect("phone");
    const before = await phone.subscribe(session);
    // The read for the rebuild waits, then fails; the next turn is decoded meanwhile.
    let fail: () => void = () => undefined;
    const read = spyOn(store, "readTurns").mockImplementationOnce(() => new Promise((_, reject) => (fail = () => reject(new Error("too large")))));
    const rewound = script.rewind!(world, session, before.turns[1]!.id);
    for (let i = 0; i < 100 && read.mock.calls.length === 0; i++) await Promise.resolve();
    const next = turn(world, script, session, 3);
    for (let i = 0; i < 1000; i++) await Promise.resolve();
    fail();
    await Promise.all([rewound, next]);
    const after = await phone.subscribe(session);
    expect(after.cursor.epoch).toBe(before.cursor.epoch);
    expect(after.turns.length).toBe(3);
    const shown = (id: string) => after.items.filter((i) => i.turn === id).map((i) => i.body.type);
    expect(shown(after.turns[2]!.id)).toEqual(shown(after.turns[0]!.id));
    expect(shown(after.turns[0]!.id)).toContain("user_message");
    expect(after.turns.slice(0, 2).map((t) => t.id)).toEqual(before.turns.map((t) => t.id));
  });

  test("the summary table cannot be read: sessions/list gets store_failed, retryable; the next list works", async () => {
    const store = new FlakyStore();
    const world = new World({ adapters: [script.agent] }, store);
    const session = await script.start(world);
    const phone = await world.connect("phone");
    store.fail("listSummaries");
    const failed = await phone.request("sessions/list", {});
    expect(failed.ok ? undefined : [failed.error.data?.name, failed.error.data?.retryable]).toEqual(["store_failed", true]);
    const listed = (await phone.call("sessions/list", {})) as { sessions: { id: string }[] };
    expect(listed.sessions.map((s) => s.id)).toEqual([session]);
  });
});

describe("writes that fail", () => {
  test("a raw record, a terminal entry, a projection row or a summary that cannot be stored is reported; the bridge goes on and stores what follows", async () => {
    const store = new FlakyStore();
    const world = new World({ adapters: [script.agent] }, store);
    const session = await script.start(world);
    const check = await world.connect("check");
    await check.subscribe(session, { terminal: true });
    await turn(world, script, session, 1);
    for (const method of ["appendRaw", "appendTerm", "putTurn", "putSummary"] as const) store.fail(method, 1, session);
    await world.output(session, "lost?\r\n");
    await turn(world, script, session, 2);
    await world.advance(1_000);
    expect(world.diagnostics().filter((d) => d === "store_failed").length).toBeGreaterThanOrEqual(3);
    expect(world.errors().filter((e) => e === "io_failed").length).toBe(4);
    // What follows is stored: the next turn, its terminal output, its summary.
    await world.output(session, "kept\r\n");
    await turn(world, script, session, 3);
    await world.advance(1_000);
    expect((await store.readTerm(session)).some((e) => e.kind === "output" && new TextDecoder().decode(e.bytes).includes("kept"))).toBe(true);
    const listed = (await check.call("sessions/list", {})) as { sessions: { id: string; last_turn?: { prompt?: string } }[] };
    expect(listed.sessions[0]?.last_turn?.prompt).toBe("question 3");
    // The projection row of the failed write was written again: a new subscriber sees every turn.
    const late = await world.connect("late");
    const snapshot = await late.subscribe(session);
    expect(snapshot.turns.map((t) => t.status)).toEqual(["completed", "completed", "completed"]);
    expect(snapshot.items.flatMap((i) => (i.body.type === "agent_message" ? [(i.body as { text: string }).text] : []))).toEqual(["answer 1", "answer 2", "answer 3"]);
    // A subscriber whose frames were dropped with the failed store was told to subscribe again.
    expect(check.of("resync").map((r) => r.reason)).toContain("gap");
  });

  test("a projection row that cannot be stored is written again at its latest version: on tick for a quiet session, backing off while it keeps failing", async () => {
    const store = new FlakyStore();
    const world = new World({ adapters: [script.agent] }, store);
    const session = await script.start(world);
    await script.deliver!(world, session, "question");
    await script.reply!(world, session, "answer");
    // The turn's last version (completed) is not stored.
    store.fail("putTurn", 1, session);
    await script.endTurn!(world, session);
    const statuses = async () => (await store.readTurns(session, 1, { limit: 5 })).turns.map((t) => t.status);
    expect(await statuses()).toEqual(["running"]);
    await world.advance(1_000);
    expect(await statuses()).toEqual(["completed"]);
    // A store that keeps failing: the row is tried again after 1 s, then 2 s, 4 s, 8 s…, not on every tick.
    await script.deliver!(world, session, "again");
    store.fail("putTurn", 1_000, session);
    await script.endTurn!(world, session);
    const failures = () => world.notices.filter((n) => n.kind === "diagnostic" && n.diagnostic.code === "store_failed" && (n.diagnostic.data as { output?: string }).output === "store_turn").length;
    const first = failures();
    for (let i = 0; i < 60; i++) await world.advance(250);
    expect(failures() - first).toBeLessThanOrEqual(4);
    store.fail("putTurn", 0, session);
    await world.advance(16_000);
    expect(await statuses()).toEqual(["completed", "completed"]);
  });

  test("a row that could not be stored goes again with the session's next writes, and never over a newer version", async () => {
    const store = new FlakyStore();
    const world = new World({ adapters: [script.agent] }, store);
    const session = await script.start(world);
    await script.deliver!(world, session, "question");
    // The first version of the answer is not stored; the second is.
    store.fail("putItem", 1, session);
    await script.reply!(world, session, "draft", { final: false, id: "m1" });
    const answer = async () => (await store.readTurns(session, 1, { limit: 5 })).items.find((i) => i.id === "m1");
    expect(await answer()).toBeUndefined();
    await script.reply!(world, session, "final", { id: "m1" });
    expect([(await answer())?.rev, ((await answer())!.body as { text?: string }).text]).toEqual([2, "final"]);
    await world.advance(2_000);
    expect([(await answer())?.rev, ((await answer())!.body as { text?: string }).text]).toEqual([2, "final"]);
    // A turn row that failed is written with the next event of the session, before any tick.
    store.fail("putTurn", 1, session);
    await script.endTurn!(world, session);
    expect((await store.readTurns(session, 1, { limit: 5 })).turns.map((t) => t.status)).toEqual(["running"]);
    await script.deliver!(world, session, "next");
    expect((await store.readTurns(session, 1, { limit: 5 })).turns.map((t) => t.status)).toEqual(["completed", "running"]);
  });

  test("a cursor that could not be stored: after a restart the file is read again from the stored one, and no record is stored twice", async () => {
    const store = new FlakyStore();
    const world = new World({ adapters: [script.agent] }, store);
    const session = await script.start(world);
    await turn(world, script, session, 1);
    store.fail("writeCursor", 100, session);
    await turn(world, script, session, 2);
    store.fail("writeCursor", 0, session);
    expect(world.diagnostics()).toContain("store_failed");
    const before = (await store.readRaw(session)).filter((r) => r.channel === "transcript");
    const path = before[0]!.file!.path;
    const second = world.restart();
    await second.open({ ...second.specs.get(session)!, reattach: { run: "run-1" } });
    await second.bridge.fileChanged(path);
    await second.settle();
    const after = (await store.readRaw(session)).filter((r) => r.channel === "transcript");
    expect(after.map((r) => r.file?.offset)).toEqual(before.map((r) => r.file?.offset));
    // New records are stored once, and the cursor catches up.
    await turn(second, script, session, 3);
    const offsets = (await store.readRaw(session)).filter((r) => r.channel === "transcript").map((r) => r.file?.offset);
    expect(new Set(offsets).size).toBe(offsets.length);
    const tablet = await second.connect("tablet");
    expect((await tablet.subscribe(session)).items.filter((i) => i.body.type === "agent_message").map((i) => (i.body as { text: string }).text)).toEqual(["answer 1", "answer 2", "answer 3"]);
  });
});
