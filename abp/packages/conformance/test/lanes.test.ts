/**
 * The driver's lanes: each session's stores run in their own queue, nothing
 * reaches a client before it is stored, and a client's frames about one
 * session keep their order. The store here holds appends of a session until
 * the test lets them through, and can be told to fail.
 */
import { expect, test } from "bun:test";
import type { EventEnvelope, RawRecord } from "@agent-bridge/protocol";
import type { TermEntry } from "@agent-bridge/raw";

import { echoScript, MemoryStore, World } from "../src/index.js";

/** A MemoryStore whose appends for held sessions wait until released. */
class GatedStore extends MemoryStore {
  readonly #gates = new Map<string, { promise: Promise<void>; release: () => void }>();
  readonly log: string[] = [];

  hold(session: string): void {
    let release!: () => void;
    const promise = new Promise<void>((r) => (release = r));
    this.#gates.set(session, { promise, release });
  }

  release(session: string): void {
    this.#gates.get(session)?.release();
    this.#gates.delete(session);
  }

  override async appendRaw(session: string, record: RawRecord): Promise<void> {
    await this.#gates.get(session)?.promise;
    await super.appendRaw(session, record);
    this.log.push(`stored raw ${session} ${record.seq}`);
  }

  override async appendEvent(session: string, envelope: EventEnvelope): Promise<void> {
    await this.#gates.get(session)?.promise;
    await super.appendEvent(session, envelope);
    this.log.push(`stored event ${session} ${envelope.seq}`);
  }

  override async appendTerm(session: string, entry: TermEntry): Promise<void> {
    await this.#gates.get(session)?.promise;
    await super.appendTerm(session, entry);
    this.log.push(`stored term ${session} ${entry.seq}`);
  }
}

/** Lets every promise that can make progress do so (without waiting for held stores). */
const flush = async () => {
  for (let i = 0; i < 300; i++) await Promise.resolve();
};

test("a session whose store is slow does not hold up another one", async () => {
  const store = new GatedStore();
  const world = new World({ adapters: [echoScript.agent] }, store);
  const a = await echoScript.start(world);
  const b = await echoScript.start(world);
  const phone = await world.connect("phone");
  await phone.subscribe(a);
  await phone.subscribe(b);
  store.hold(a);
  void echoScript.deliver!(world, a, "one");
  void echoScript.deliver!(world, b, "two");
  await flush();
  expect(phone.snapshot(b).session.state.activity).toBe("working");
  expect(phone.snapshot(a).session.state.activity).toBe("idle");
  store.release(a);
  await world.settle();
  expect(phone.snapshot(a).session.state.activity).toBe("working");
});

test("an event reaches clients only after it is stored", async () => {
  const store = new GatedStore();
  const world = new World({ adapters: [echoScript.agent] }, store);
  const a = await echoScript.start(world);
  const phone = await world.connect("phone");
  await phone.subscribe(a);
  const before = phone.snapshot(a).cursor.seq;
  store.hold(a);
  void echoScript.deliver!(world, a, "one");
  await flush();
  expect(phone.snapshot(a).cursor.seq).toBe(before);
  store.release(a);
  await world.settle();
  expect(phone.snapshot(a).cursor.seq).toBeGreaterThan(before);
  expect(store.log.some((l) => l.startsWith("stored event"))).toBe(true);
});

test("an event that could not be stored is not sent; the client sees a gap", async () => {
  const store = new MemoryStore();
  const world = new World({ adapters: [echoScript.agent] }, store);
  const a = await echoScript.start(world);
  const phone = await world.connect("phone");
  await phone.subscribe(a);
  const before = phone.snapshot(a).cursor.seq;
  store.failing.set(a, 1);
  await echoScript.deliver!(world, a, "one");
  expect(world.errors()).toContain("io_failed");
  expect(phone.snapshot(a).cursor.seq).toBe(before);
  await echoScript.endTurn!(world, a);
  expect(phone.of("resync").map((o) => o.reason)).toEqual(["gap"]);
});

test("terminal output and keys are not held by a slow store", async () => {
  const store = new GatedStore();
  const world = new World({ adapters: [echoScript.agent] }, store);
  const a = await echoScript.start(world);
  const phone = await world.connect("phone");
  const result = (await phone.call("session/subscribe", { session: a, terminal: true })) as { terminal: { channel: number } };
  store.hold(a);
  // An OSC 7501 probe: the bridge answers it (a terminal write) while the store waits.
  void world.bridge.onTerminalOutput(a, new TextEncoder().encode("hello \x1b]7501;?\x07"));
  await flush();
  expect(phone.terminal.get(result.terminal.channel)).toContain("hello");
  expect(world.typed(a)).toContain("\x1b]7501;");
  store.release(a);
  await world.settle();
  expect(store.log.some((l) => l.startsWith(`stored term ${a}`))).toBe(true);
});

/** A MemoryStore whose next event appends fail, and whose event appends can be held until released. */
class FailingEvents extends MemoryStore {
  failNext = 0;
  readonly lost: number[] = [];
  held?: Promise<void> | undefined;

  override async appendEvent(session: string, envelope: EventEnvelope): Promise<void> {
    await this.held;
    if (this.failNext > 0) {
      this.failNext--;
      this.lost.push(envelope.seq);
      throw new Error("disk full");
    }
    await super.appendEvent(session, envelope);
  }
}

test("an event that could not be stored: subscribers are reset with gap, and no replay ever sends it", async () => {
  const store = new FailingEvents();
  const world = new World({ adapters: [echoScript.agent] }, store);
  const a = await echoScript.start(world);
  const phone = await world.connect("phone");
  await phone.subscribe(a);
  const before = phone.snapshot(a).cursor;
  store.failNext = 1;
  await echoScript.deliver!(world, a, "one");
  const lost = store.lost[0]!;
  expect(lost).toBeGreaterThan(before.seq);
  expect(world.diagnostics()).toContain("store_failed");
  expect(phone.of("resync").map((o) => o.reason)).toEqual(["gap"]);
  expect(phone.snapshot(a).cursor.seq).toBeLessThan(lost);
  // A client that saw everything before the lost event resumes: it gets a snapshot, not a replay through the hole.
  const late = await world.connect("late");
  const resumed = (await late.call("session/subscribe", { session: a, after: before })) as { mode: string; reset?: string };
  expect([resumed.mode, resumed.reset]).toEqual(["snapshot", "gap"]);
  // One that took a snapshot after it resumes by replay.
  await echoScript.endTurn!(world, a);
  const fresh = await world.connect("fresh");
  const cursor = (await fresh.subscribe(a)).cursor;
  await echoScript.deliver!(world, a, "two");
  const again = await world.connect("again");
  expect(((await again.call("session/subscribe", { session: a, after: cursor })) as { mode: string }).mode).toBe("replay");
  // After a restart the hole in the stored events is known too.
  const second = new World({ adapters: [echoScript.agent] }, store);
  await second.open({ id: a, agent: "echo", agent_version: "1.0.0", terminal: { writable: true, cols: 80, rows: 24 }, reattach: { run: "run-1" } });
  const tablet = await second.connect("tablet");
  const reloaded = (await tablet.call("session/subscribe", { session: a, after: before })) as { mode: string; reset?: string };
  expect([reloaded.mode, reloaded.reset]).toEqual(["snapshot", "gap"]);
});

test("frames queued before a store failed are not sent, from whatever batch: a replay served while the event was being stored never carries it", async () => {
  const store = new FailingEvents();
  const world = new World({ adapters: [echoScript.agent] }, store);
  const a = await echoScript.start(world);
  const phone = await world.connect("phone");
  const before = (await phone.subscribe(a)).cursor;
  const late = await world.connect("late");
  let release!: () => void;
  store.held = new Promise<void>((r) => (release = r));
  store.failNext = 1;
  void echoScript.deliver!(world, a, "one");
  await flush();
  // The event is numbered and in memory, not stored yet: a client resuming now is answered from memory.
  const id = late.send({ method: "session/subscribe", params: { session: a, after: before } });
  await flush();
  release();
  store.held = undefined;
  await world.settle();
  const lost = store.lost[0]!;
  expect(late.answers.get(id)).toBeUndefined(); // dropped with the events it carried; the client asks again
  expect(late.engine.session(a)).toBeUndefined();
  expect(phone.of("resync").map((o) => o.reason)).toEqual(["gap"]);
  expect(phone.snapshot(a).cursor.seq).toBeLessThan(lost);
  const again = (await late.call("session/subscribe", { session: a, after: before })) as { mode: string; reset?: string };
  expect([again.mode, again.reset]).toEqual(["snapshot", "gap"]);
});

test("a subscriber whose snapshot is being read when a store fails is not reset: its snapshot stands past the hole", async () => {
  const store = new FailingEvents();
  const world = new World({ adapters: [echoScript.agent] }, store);
  const a = await echoScript.start(world);
  await echoScript.deliver!(world, a, "one");
  await echoScript.endTurn!(world, a);
  const phone = await world.connect("phone");
  let release!: () => void;
  store.held = new Promise<void>((r) => (release = r));
  store.failNext = 1;
  void echoScript.deliver!(world, a, "two");
  await flush();
  // Subscribing now: the projection read waits behind the stores of "two".
  const id = phone.send({ method: "session/subscribe", params: { session: a } });
  await flush();
  release();
  store.held = undefined;
  await world.settle();
  const lost = store.lost[0]!;
  expect(phone.answers.get(id)?.ok).toBe(true);
  expect(phone.snapshot(a).cursor.seq).toBeGreaterThanOrEqual(lost);
  await echoScript.endTurn!(world, a);
  expect(phone.of("resync")).toEqual([]);
  expect(phone.snapshot(a).session.state.activity).toBe("idle");
});
