/**
 * The output pump on its own, with a driver whose I/O completes only when
 * the test says so: frames that wait for stores and store failures in every
 * interleaving, backpressure, and I/O that completes out of order.
 */
import { describe, expect, test } from "bun:test";

import { OutputPump, type Route, storeLane } from "../src/pump.js";

/** An output of the fake engine: its name, where it goes, and whether it is done at once. */
interface O {
  readonly name: string;
  readonly route: Route;
  readonly sync?: boolean;
  /** Fails at once, without waiting. */
  readonly throws?: string;
}

class Held {
  readonly calls: { readonly what: string; resolve(): void; reject(error: Error): void }[] = [];

  call(what: string): Promise<void> {
    return new Promise<void>((resolve, reject) => this.calls.push({ what, resolve, reject }));
  }

  get pending(): string[] {
    return this.calls.map((c) => c.what);
  }

  done(what: string, error?: string): void {
    const i = this.calls.findIndex((c) => c.what === what);
    if (i < 0) throw new Error(`nothing waits under ${what}; waiting: ${this.pending.join(" / ")}`);
    const [call] = this.calls.splice(i, 1);
    if (error === undefined) call!.resolve();
    else call!.reject(new Error(error));
  }
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

function rig(options: { batches?: boolean } = {}) {
  const held = new Held();
  /** What was carried out (started, for I/O), in order. */
  const log: string[] = [];
  const failed: string[] = [];
  const storeFailed: { session: string; writes: string[]; reason: string; batched: boolean }[] = [];
  const drained: string[] = [];
  /** What the engine answers, by the name of what it answers to (`drained <conn>` for a drain). */
  const answers = new Map<string, O[]>();
  const pump = new OutputPump<O>({
    route: (o) => o.route,
    perform: (o, answer) => {
      log.push(o.name);
      if (o.throws !== undefined) throw new Error(o.throws);
      if (o.sync) return void answer(answers.get(o.name) ?? []);
      return held.call(o.name).then(() => answer(answers.get(o.name) ?? []));
    },
    failed: (o, reason) => void failed.push(`${o.name}: ${reason}`),
    storeFailed: (session, writes, reason, batched, answer) => {
      storeFailed.push({ session, writes: writes.map((w) => w.name), reason, batched });
      answer(answers.get(`store_failed ${session}`) ?? []);
    },
    drained: (conn, answer) => {
      drained.push(conn);
      answer(answers.get(`drained ${conn}`) ?? []);
    },
    ...(options.batches ? { writeBatch: (session: string, writes: readonly O[]) => held.call(`batch ${session}: ${writes.map((w) => w.name).join(", ")}`) } : {}),
  });
  return { pump, held, log, failed, storeFailed, drained, answers };
}

const write = (name: string, session: string): O => ({ name, route: { kind: "store", session, write: true } });
const read = (name: string, session: string): O => ({ name, route: { kind: "store", session } });
const notice = (name: string, session: string): O => ({ name, route: { kind: "store", session, follows: true }, sync: true });
/** A frame to `conn`; with `after`, it carries what `after`'s stores hold. */
const frame = (name: string, conn: string, after?: string): O => ({ name, route: { kind: "client", conn, lane: `conn:${conn}`, frame: true, ...(after === undefined ? {} : { after }) } });
const closing = (name: string, conn: string): O => ({ name, route: { kind: "client", conn, lane: `conn:${conn}`, frame: false } });
const onLane = (name: string, lane: string, after?: string): O => ({ name, route: { kind: "lane", lane, ...(after === undefined ? {} : { after }) } });

/** Completes everything that waits, in order, until nothing does. */
async function drain(held: Held): Promise<void> {
  await flush();
  while (held.pending.length > 0) {
    held.done(held.pending[0]!);
    await flush();
  }
}

describe("frames that carry stored state, and store failures", () => {
  test("a frame waits for the stores of its session queued before it, not for later ones", async () => {
    const { pump, held } = rig();
    void pump.submit([write("w1", "s1"), frame("A", "c1", "s1"), write("w2", "s1"), frame("B", "c2", "s1")]);
    await flush();
    expect(held.pending).toEqual(["w1"]);
    held.done("w1");
    await flush();
    // A goes once w1 is stored, while w2 is still being written; B waits for w2.
    expect(held.pending.sort()).toEqual(["A", "w2"]);
    held.done("w2");
    await flush();
    expect(held.pending.sort()).toEqual(["A", "B"]);
  });

  test("when a later store fails, a frame that waited only for an earlier one is still sent", async () => {
    const { pump, held, log } = rig();
    void pump.submit([write("w1", "s1"), frame("A", "c1", "s1"), write("w2", "s1"), frame("B", "c1", "s1")]);
    await flush();
    held.done("w1");
    await flush();
    held.done("w2", "disk full");
    await drain(held);
    expect(log.filter((n) => n === "A" || n === "B")).toEqual(["A"]);
  });

  test("a store that fails drops the frames queued before the failure, from its own step and from others; frames queued after it go", async () => {
    const { pump, held, log, storeFailed, answers } = rig();
    answers.set("store_failed s1", [frame("reset", "c1", "s1")]);
    void pump.submit([write("w1", "s1"), frame("A", "c1", "s1")]);
    void pump.submit([write("w2", "s1"), frame("B", "c2", "s1")]);
    await flush();
    held.done("w1", "disk full");
    await flush();
    // w2 (another step, stored fine) does not save B: it was queued before the failure was known.
    held.done("w2");
    await drain(held);
    expect(storeFailed).toEqual([{ session: "s1", writes: ["w1"], reason: "disk full", batched: false }]);
    expect(log).toEqual(["w1", "w2", "reset"]);
    void pump.submit([frame("C", "c1", "s1")]);
    await drain(held);
    expect(log.at(-1)).toBe("C");
  });

  test("a failure of one session drops nothing that waits for another", async () => {
    const { pump, held, log } = rig();
    void pump.submit([write("w1", "s1"), write("v1", "s2"), frame("A", "c1", "s1"), frame("B", "c1", "s2")]);
    await flush();
    held.done("w1", "disk full");
    held.done("v1");
    await drain(held);
    expect(log.filter((n) => n === "A" || n === "B")).toEqual(["B"]);
  });

  test("a store lane goes on after a failure: the writes after it are still carried out", async () => {
    const { pump, held, log } = rig();
    void pump.submit([write("w1", "s1"), write("w2", "s1"), read("r1", "s1"), frame("A", "c1", "s1")]);
    await flush();
    held.done("w1", "disk full");
    await drain(held);
    expect(log).toEqual(["w1", "w2", "r1"]);
  });

  test("a frame with nothing stored before it goes at once", async () => {
    const { pump, held } = rig();
    void pump.submit([frame("A", "c1", "s1")]);
    await flush();
    expect(held.pending).toEqual(["A"]);
  });

  test("output on another lane that waits for stores is dropped the same way", async () => {
    const { pump, held, log } = rig();
    void pump.submit([write("w1", "s1"), onLane("keys", "agent:s1", "s1"), onLane("resize", "agent:s1")]);
    await flush();
    // The resize keeps its place on the lane, behind the keys that wait for w1.
    expect(held.pending).toEqual(["w1"]);
    held.done("w1", "disk full");
    await drain(held);
    expect(log).toEqual(["w1", "resize"]);
  });

  test("with batches: a session's writes of one step go together, a failure is one, and every frame waiting for it is dropped", async () => {
    const { pump, held, storeFailed, log } = rig({ batches: true });
    void pump.submit([write("w1", "s1"), frame("A", "c1", "s1"), write("w2", "s1"), frame("B", "c2", "s1")]);
    await flush();
    // A was queued between the writes, but the batch carries both: A waits for all of it.
    expect(held.pending).toEqual(["batch s1: w1, w2"]);
    held.done("batch s1: w1, w2", "locked");
    await drain(held);
    expect(storeFailed).toEqual([{ session: "s1", writes: ["w1", "w2"], reason: "locked", batched: true }]);
    expect(log).toEqual([]);
  });

  test("with batches: anything else on the session's lane cuts the batch; what follows the writes does not", async () => {
    const { pump, held, log } = rig({ batches: true });
    void pump.submit([write("w1", "s1"), notice("n1", "s1"), write("w2", "s1"), read("r1", "s1"), write("w3", "s1"), notice("n2", "s1")]);
    await flush();
    expect(held.pending).toEqual(["batch s1: w1, w2"]);
    held.done("batch s1: w1, w2");
    await flush();
    // The notice queued between w1 and w2 follows the whole batch.
    expect(log).toEqual(["n1", "r1"]);
    held.done("r1");
    await flush();
    expect(held.pending).toEqual(["batch s1: w3"]);
    held.done("batch s1: w3");
    await flush();
    expect(log).toEqual(["n1", "r1", "n2"]);
  });

  test("with batches: what follows a batch that failed is still carried out", async () => {
    const { pump, held, log } = rig({ batches: true });
    void pump.submit([write("w1", "s1"), notice("n1", "s1")]);
    await flush();
    held.done("batch s1: w1", "locked");
    await flush();
    expect(log).toEqual(["n1"]);
  });

  test("without a batch open, what follows a session's writes waits on its lane like anything else", async () => {
    const { pump, held, log } = rig();
    void pump.submit([write("w1", "s1"), notice("n1", "s1"), write("w2", "s1")]);
    await flush();
    expect(log).toEqual(["w1"]);
    held.done("w1");
    await flush();
    expect(log).toEqual(["w1", "n1", "w2"]);
  });
});

describe("backpressure", () => {
  test("a connection drains once its queue is empty after sending, across steps", async () => {
    const { pump, held, drained } = rig();
    void pump.submit([frame("A", "c1")]);
    void pump.submit([frame("B", "c1")]);
    await flush();
    held.done("A");
    await flush();
    expect(drained).toEqual([]);
    held.done("B");
    await flush();
    expect(drained).toEqual(["c1"]);
  });

  test("connections drain independently", async () => {
    const { pump, held, drained } = rig();
    void pump.submit([frame("A", "c1"), frame("B", "c2"), frame("C", "c1")]);
    await flush();
    held.done("B");
    await flush();
    expect(drained).toEqual(["c2"]);
    await drain(held);
    expect(drained).toEqual(["c2", "c1"]);
  });

  test("a queue that sent nothing does not drain: a close, a frame that failed, a frame dropped for a store", async () => {
    const { pump, held, drained, failed } = rig();
    void pump.submit([closing("bye", "c1"), frame("A", "c2"), write("w1", "s1"), frame("B", "c3", "s1")]);
    await flush();
    held.done("bye");
    held.done("A", "gone");
    held.done("w1", "disk full");
    await flush();
    expect(drained).toEqual([]);
    expect(failed).toEqual(["A: gone"]);
  });

  test("what the engine sends when a connection drained is carried out, and drains again", async () => {
    const { pump, held, drained, answers, log } = rig();
    answers.set("drained c1", [frame("picture", "c1")]);
    const stepped = pump.submit([frame("A", "c1")]);
    await flush();
    held.done("A");
    await flush();
    answers.delete("drained c1");
    held.done("picture");
    await stepped;
    expect(log).toEqual(["A", "picture"]);
    expect(drained).toEqual(["c1", "c1"]);
  });

  test("a frame that failed still counts its connection's queue down", async () => {
    const { pump, held, drained } = rig();
    void pump.submit([frame("A", "c1"), frame("B", "c1")]);
    await flush();
    held.done("A");
    await flush();
    held.done("B", "gone");
    await flush();
    expect(drained).toEqual(["c1"]);
  });
});

describe("out of order", () => {
  test("a lane runs one output at a time in order; lanes complete in any order", async () => {
    const { pump, held, log } = rig();
    let finished = false;
    void pump.submit([onLane("a1", "a"), onLane("a2", "a"), onLane("b1", "b"), onLane("b2", "b")]).then(() => (finished = true));
    await flush();
    expect(held.pending).toEqual(["a1", "b1"]);
    held.done("b1");
    await flush();
    held.done("b2");
    await flush();
    expect(held.pending).toEqual(["a1"]);
    held.done("a1");
    await flush();
    expect(finished).toBe(false);
    held.done("a2");
    await flush();
    expect(finished).toBe(true);
    expect(log).toEqual(["a1", "b1", "b2", "a2"]);
  });

  test("answers are queued in the order the engine gave them, whichever I/O completes first", async () => {
    const { pump, held, answers, log } = rig();
    answers.set("r1", [frame("after r1", "c1")]);
    answers.set("r2", [frame("after r2", "c1")]);
    void pump.submit([read("r1", "s1"), read("r2", "s2")]);
    await flush();
    held.done("r2");
    held.done("r1");
    await drain(held);
    expect(log).toEqual(["r1", "r2", "after r2", "after r1"]);
  });

  test("a step resolves once what it led to is carried out; idle waits for answers to answers", async () => {
    const { pump, held, answers } = rig();
    answers.set("r1", [read("r2", "s1")]);
    answers.set("r2", [frame("loaded", "c1")]);
    let stepped = false;
    let idled = false;
    void pump.submit([read("r1", "s1")]).then(() => (stepped = true));
    await flush();
    void pump.idle().then(() => (idled = true));
    held.done("r1");
    await flush();
    held.done("r2");
    await flush();
    expect([stepped, idled]).toEqual([false, false]);
    held.done("loaded");
    await flush();
    expect([stepped, idled]).toEqual([true, true]);
  });

  test("now-outputs are done during submit, free ones start during it, lanes after", () => {
    const { pump, log } = rig();
    void pump.submit([onLane("lane", "x"), { name: "free", route: { kind: "free" } }, { name: "now", route: { kind: "now" }, sync: true }]);
    expect(log).toEqual(["free", "now"]);
  });

  test("an output that throws at once is a failure, and its lane goes on", async () => {
    const { pump, held, failed, log } = rig();
    void pump.submit([{ name: "bad", route: { kind: "lane", lane: "x" }, throws: "boom" }, onLane("next", "x")]);
    await flush();
    expect(failed).toEqual(["bad: boom"]);
    expect(held.pending).toEqual(["next"]);
    expect(log).toEqual(["bad", "next"]);
  });

  test("a store write that throws at once is a store failure", async () => {
    const { pump, storeFailed } = rig();
    void pump.submit([{ name: "w1", route: { kind: "store", session: "s1", write: true }, throws: "read-only" }]);
    await flush();
    expect(storeFailed).toEqual([{ session: "s1", writes: ["w1"], reason: "read-only", batched: false }]);
  });

  test("the store lane is named after the session", () => {
    expect(storeLane("s1")).toBe("session:s1");
  });
});
