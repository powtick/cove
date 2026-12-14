/**
 * How the two drivers carry outputs out, independent of any engine: a fake
 * engine hands each driver the same outputs, and I/O completes only when the
 * test says so, in any order. Lanes, frames that wait for stores, store
 * failures, write batches, backpressure and answers behave the same on the
 * bridge and on the aggregator, except where a driver's lanes differ on
 * purpose (noted per driver at the end).
 */
import { describe, expect, test } from "bun:test";
import { Aggregator, type AggregatorEngine, type AggregatorNotice, type AggregatorOutput } from "@agent-bridge/aggregator";
import { Bridge, type BridgeEngine, type BridgeNotice, type BridgeOutput, type Store, type StoreWrite } from "@agent-bridge/bridge";
import { type EventEnvelope, utf8Decode, utf8Encode } from "@agent-bridge/protocol";

type Out = BridgeOutput | AggregatorOutput;
type In = { readonly type: string; readonly [key: string]: unknown };

/** I/O calls that complete only when the test says so. */
class Held {
  readonly calls: { readonly what: string; resolve(): void; reject(error: Error): void }[] = [];
  readonly log: string[] = [];

  call<T = void>(what: string, value?: T): Promise<T> {
    this.log.push(what);
    return new Promise<T>((resolve, reject) => this.calls.push({ what, resolve: () => resolve(value as T), reject }));
  }

  /** What waits, in the order it was asked for. */
  get pending(): string[] {
    return this.calls.map((c) => c.what);
  }

  /** Completes the first call waiting under `what`; with `error`, fails it. */
  done(what: string, error?: string): void {
    const i = this.calls.findIndex((c) => c.what === what);
    if (i < 0) throw new Error(`nothing waits under ${what}; waiting: ${this.pending.join(" / ")}`);
    const [call] = this.calls.splice(i, 1);
    if (error === undefined) call!.resolve();
    else call!.reject(new Error(error));
  }
}

/** Lets every promise that can settle settle. */
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

/** Completes everything that waits, and what that leads to, in order. */
async function drain(held: Held): Promise<void> {
  await flush();
  while (held.pending.length > 0) {
    held.done(held.pending[0]!);
    await flush();
  }
}

function heldStore(held: Held, batches: boolean): Store {
  const label = (w: StoreWrite) => (w.type === "store_event" ? `event ${w.session} ${w.envelope.seq}` : `${w.type} ${w.session}`);
  const store: Store = {
    appendRaw: (s) => held.call(`store_raw ${s}`),
    appendEvent: (s, e) => held.call(`event ${s} ${e.seq}`),
    appendTerm: (s) => held.call(`store_term ${s}`),
    beginEpoch: (s) => held.call(`begin_epoch ${s}`),
    readRaw: async () => [],
    readEvents: (s) => held.call(`read_events ${s}`, [] as EventEnvelope[]),
    readTerm: async () => [],
    head: (s) => held.call(`head ${s}`, { raw_seq: 0, term_seq: 0, epoch: 1, event_seq: 0, cursors: {} }),
    writeCursor: (s) => held.call(`store_cursor ${s}`),
    putSummary: (summary) => held.call(`put_summary ${summary.id}`),
    listSummaries: () => held.call("list_summaries", { summaries: [] }),
    putTurn: (s) => held.call(`store_turn ${s}`),
    putItem: (s) => held.call(`store_item ${s}`),
    putInteraction: (s) => held.call(`store_interaction ${s}`),
    readTurns: (s) => held.call(`read_turns ${s}`, { turns: [], items: [], interactions: [], has_more_before: false }),
  };
  if (batches) store.writeBatch = (s, writes) => held.call(`batch ${s}: ${writes.map(label).join(", ")}`);
  return store;
}

/** An engine that says what the test tells it to: `step` outputs on a tick, `answer` to anything else. */
class FakeEngine {
  readonly inputs: In[] = [];
  next: Out[] = [];
  answer: (input: In) => Out[] = () => [];

  handle(input: In): Out[] {
    this.inputs.push(input);
    if (input.type !== "tick") return this.answer(input);
    const out = this.next;
    this.next = [];
    return out;
  }

  sessions(): string[] {
    return [];
  }

  /** Inputs of one type, without their time. */
  fed(type: string): In[] {
    return this.inputs.filter((i) => i.type === type).map(({ now_ms: _a, nowMs: _b, ...rest }) => rest as In);
  }
}

interface Rig {
  readonly engine: FakeEngine;
  readonly held: Held;
  readonly notices: { kind: string; code?: string; message?: string }[];
  /** One engine step with these outputs; resolves once they, and what they led to, are carried out. */
  step(outputs: Out[]): Promise<void>;
  idle(): Promise<void>;
  /** Frames sent, by connection, as text. */
  readonly sent: string[];
}

interface Driver {
  readonly name: string;
  rig(options?: { batches?: boolean }): Rig;
}

function clients(held: Held, sent: string[]) {
  return {
    send: async (conn: string, bytes: Uint8Array) => {
      await held.call(`send ${conn} ${utf8Decode(bytes)}`);
      sent.push(`${conn} ${utf8Decode(bytes)}`);
    },
    close: (conn: string, reason: string) => held.call(`close ${conn} ${reason}`),
  };
}

const bridge: Driver = {
  name: "bridge",
  rig({ batches = false } = {}) {
    const engine = new FakeEngine();
    const held = new Held();
    const sent: string[] = [];
    const notices: BridgeNotice[] = [];
    const driver = new Bridge(engine as unknown as BridgeEngine, {
      store: heldStore(held, batches),
      fs: { read: async () => undefined, write: async () => undefined },
      clients: clients(held, sent),
      clock: { now: () => 0 },
    });
    driver.onEvent((n) => notices.push(n));
    return {
      engine,
      held,
      notices: notices as Rig["notices"],
      sent,
      step: (outputs) => {
        engine.next = outputs;
        return driver.tick();
      },
      idle: () => driver.idle(),
    };
  },
};

const aggregator: Driver = {
  name: "aggregator",
  rig({ batches = false } = {}) {
    const engine = new FakeEngine();
    const held = new Held();
    const sent: string[] = [];
    const notices: AggregatorNotice[] = [];
    const driver = new Aggregator(engine as unknown as AggregatorEngine, {
      store: heldStore(held, batches),
      clients: clients(held, sent),
      upstreams: { open: (link) => held.call(`open ${link}`), send: (link) => held.call(`link_send ${link}`), close: (link) => held.call(`link_close ${link}`) },
      clock: { now: () => 0 },
    });
    driver.onNotice((n) => notices.push(n));
    return {
      engine,
      held,
      notices: notices as Rig["notices"],
      sent,
      step: (outputs) => {
        engine.next = outputs;
        return driver.tick();
      },
      idle: () => driver.idle(),
    };
  },
};

const envelope = (session: string, seq: number) => ({ session, epoch: 1, seq, at: "2026-01-01T00:00:00Z", event: { type: "session_patch", patch: {} } }) as unknown as EventEnvelope;
const event = (session: string, seq: number): Out => ({ type: "store_event", session, envelope: envelope(session, seq) });
const turn = (session: string): Out => ({ type: "store_turn", session, epoch: 1, turn: { id: "t1" } as never });
const frame = (conn: string, text: string, session?: string, durable = session !== undefined): Out =>
  ({ type: "client_send", conn, bytes: utf8Encode(text), ...(session === undefined ? {} : { session }), ...(durable ? { durable: true } : {}) }) as Out;
const close = (conn: string): Out => ({ type: "client_close", conn, reason: "bye" });
const load = (session: string): Out => ({ type: "load_session", session });

describe.each([bridge, aggregator])("a driver carries outputs out", (driver) => {
  test(`${driver.name}: a frame that carries stored state waits for the session's stores before it; others do not`, async () => {
    const { held, step, sent } = driver.rig();
    void step([event("s1", 1), frame("c1", "e1", "s1"), frame("c2", "hello"), frame("c3", "live", "s1", false)]);
    await flush();
    expect(held.pending).toEqual(["event s1 1", "send c2 hello", "send c3 live"]);
    held.done("send c2 hello");
    held.done("send c3 live");
    held.done("event s1 1");
    await flush();
    expect(held.pending).toEqual(["send c1 e1"]);
    held.done("send c1 e1");
    await flush();
    expect(sent).toEqual(["c2 hello", "c3 live", "c1 e1"]);
  });

  test(`${driver.name}: a frame after a store that fails is not sent, and the engine hears of the failure`, async () => {
    const { engine, held, step, sent, notices } = driver.rig();
    void step([event("s1", 1), frame("c1", "e1", "s1"), frame("c1", "other")]);
    await flush();
    held.done("event s1 1", "disk full");
    await flush();
    if (held.pending.includes("send c1 other")) held.done("send c1 other");
    await flush();
    expect(sent).toEqual(["c1 other"]);
    expect(engine.fed("store_failed").map((i) => [i.session, i.output, i.reason])).toEqual([["s1", "store_event", "disk full"]]);
    expect(notices.some((n) => n.kind === "error" && n.code === "io_failed" && n.message?.includes("disk full"))).toBe(true);
  });

  test(`${driver.name}: a frame queued before an earlier step's store failed is dropped; one queued after it goes`, async () => {
    const { held, step, sent } = driver.rig();
    void step([event("s1", 1)]);
    void step([frame("c1", "from a replay", "s1")]);
    await flush();
    expect(held.pending).toEqual(["event s1 1"]);
    held.done("event s1 1", "disk full");
    await flush();
    void step([frame("c1", "after the failure", "s1")]);
    await flush();
    expect(held.pending).toEqual(["send c1 after the failure"]);
    held.done("send c1 after the failure");
    await flush();
    expect(sent).toEqual(["c1 after the failure"]);
  });

  test(`${driver.name}: a session whose store is slow holds up nothing of another session`, async () => {
    const { held, step, sent } = driver.rig();
    void step([event("s1", 1), event("s2", 1), frame("c1", "about s2", "s2"), frame("c1", "about s1", "s1")]);
    await flush();
    held.done("event s2 1");
    await flush();
    expect(held.pending).toContain("event s1 1");
    if (driver.name === "bridge") {
      // A lane per connection and session: the frame about s2 goes at once.
      held.done("send c1 about s2");
      await flush();
      expect(sent).toEqual(["c1 about s2"]);
    }
    held.done("event s1 1");
    await drain(held);
    expect(sent).toEqual(["c1 about s2", "c1 about s1"]);
  });

  test(`${driver.name}: a session's outputs run one at a time in order, whatever order the store answers in`, async () => {
    const { held, step } = driver.rig();
    void step([event("s1", 1), event("s1", 2), turn("s1"), load("s1"), event("s1", 3)]);
    await flush();
    const order: string[] = [];
    while (held.pending.length > 0) {
      expect(held.pending).toHaveLength(1);
      order.push(held.pending[0]!);
      held.done(held.pending[0]!);
      await flush();
    }
    expect(order).toEqual(["event s1 1", "event s1 2", "store_turn s1", "head s1", "event s1 3"]);
  });

  test(`${driver.name}: with batches, a session's writes of one step go in one batch, cut by anything else on its lane`, async () => {
    const { held, step } = driver.rig({ batches: true });
    void step([event("s1", 1), turn("s1"), event("s2", 1), event("s1", 2), load("s1"), event("s1", 3), frame("c1", "e3", "s1")]);
    await flush();
    expect(held.pending).toEqual(["batch s1: event s1 1, store_turn s1, event s1 2", "batch s2: event s2 1"]);
    held.done("batch s1: event s1 1, store_turn s1, event s1 2");
    await flush();
    expect(held.pending).toEqual(["batch s2: event s2 1", "head s1"]);
    held.done("head s1");
    await flush();
    expect(held.pending).toEqual(["batch s2: event s2 1", "batch s1: event s1 3"]);
    held.done("batch s1: event s1 3");
    await flush();
    expect(held.pending).toEqual(["batch s2: event s2 1", "send c1 e3"]);
  });

  test(`${driver.name}: a batch that fails: the frames that wait for it are not sent, and the engine hears it`, async () => {
    const { engine, held, step, sent } = driver.rig({ batches: true });
    void step([event("s1", 1), turn("s1"), event("s1", 2), frame("c1", "e2", "s1")]);
    await flush();
    held.done("batch s1: event s1 1, store_turn s1, event s1 2", "locked");
    await flush();
    expect(held.pending).toEqual([]);
    expect(sent).toEqual([]);
    const failed = engine.fed("store_failed");
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((i) => i.session === "s1" && i.reason === "locked")).toBe(true);
    // The last write the engine hears of says how far the loss goes.
    expect(failed.some((i) => i.output === "store_event")).toBe(true);
  });

  test(`${driver.name}: once a connection's queue is empty after sending, the engine hears it drained, once`, async () => {
    const { engine, held, step } = driver.rig();
    void step([frame("c1", "a"), frame("c1", "b")]);
    await flush();
    held.done("send c1 a");
    await flush();
    expect(engine.fed("client_drained")).toEqual([]);
    held.done("send c1 b");
    await flush();
    expect(engine.fed("client_drained")).toEqual([{ type: "client_drained", conn: "c1" }]);
  });

  test(`${driver.name}: a queue that sent nothing does not drain: only a close, a frame that failed, a frame dropped for a store`, async () => {
    const { engine, held, step } = driver.rig();
    void step([close("c1")]);
    await flush();
    held.done("close c1 bye");
    void step([frame("c2", "x")]);
    await flush();
    held.done("send c2 x", "gone");
    void step([event("s1", 1), frame("c3", "e1", "s1")]);
    await flush();
    held.done("event s1 1", "disk full");
    await flush();
    expect(engine.fed("client_drained")).toEqual([]);
  });

  test(`${driver.name}: what the engine answers to a result is carried out too, and idle waits for it`, async () => {
    const { engine, held, step, idle, sent } = driver.rig();
    engine.answer = (input) => (input.type === "session_loaded" ? [frame("c1", "loaded", "s1")] : []);
    const stepped = step([load("s1")]);
    let idled = false;
    void idle().then(() => (idled = true));
    await flush();
    expect(idled).toBe(false);
    held.done("head s1");
    await flush();
    expect(idled).toBe(false);
    held.done("send c1 loaded");
    await stepped;
    await flush();
    expect(idled).toBe(true);
    expect(sent).toEqual(["c1 loaded"]);
  });

  test(`${driver.name}: answers to results that arrive out of order are carried out in the order the engine gave them`, async () => {
    const { engine, held, step, sent } = driver.rig();
    engine.answer = (input) => (input.type === "session_loaded" ? [frame("c1", `loaded ${input.session}`)] : []);
    void step([load("s1"), load("s2")]);
    await flush();
    held.done("head s2");
    await flush();
    held.done("send c1 loaded s2");
    held.done("head s1");
    await flush();
    held.done("send c1 loaded s1");
    await flush();
    expect(engine.fed("session_loaded").map((i) => i.session)).toEqual(["s2", "s1"]);
    expect(sent).toEqual(["c1 loaded s2", "c1 loaded s1"]);
  });
});

describe.each([bridge, aggregator])("answers from two lanes at once", (driver) => {
  for (const first of ["head s1", "send c2 x"]) {
    test(`${driver.name}: the engine's answers are queued in the order it gave them (${first} first)`, async () => {
      const { engine, held, step } = driver.rig();
      // A store read and a connection that drains: both answers are frames to c3.
      engine.answer = (input) => (input.type === "session_loaded" ? [frame("c3", "loaded")] : input.type === "client_drained" ? [frame("c3", "drained")] : []);
      void step([frame("c2", "x"), load("s1")]);
      await flush();
      // Both complete in the same turn: their answers race for c3's queue.
      held.done(first);
      held.done(first === "head s1" ? "send c2 x" : "head s1");
      await flush();
      const fed = engine.inputs.filter((i) => i.type === "session_loaded" || i.type === "client_drained").map((i) => i.type);
      expect(fed).toHaveLength(2);
      expect(held.pending).toEqual([fed[0] === "session_loaded" ? "send c3 loaded" : "send c3 drained"]);
    });
  }
});

describe("where the drivers' lanes differ on purpose", () => {
  test("bridge: frames to one connection about different sessions do not wait for each other", async () => {
    const { held, step } = bridge.rig();
    void step([event("s1", 1), frame("c1", "about s1", "s1"), frame("c1", "about nothing")]);
    await flush();
    expect(held.pending).toEqual(["event s1 1", "send c1 about nothing"]);
  });

  test("aggregator: frames to one connection keep their order, whatever session they are about", async () => {
    const { held, step } = aggregator.rig();
    void step([event("s1", 1), frame("c1", "about s1", "s1"), frame("c1", "about nothing")]);
    await flush();
    expect(held.pending).toEqual(["event s1 1"]);
  });

  test("bridge: a notice about a session follows the session's writes before it, and a batch's notices follow the batch", async () => {
    for (const batches of [false, true]) {
      const { held, step, notices } = bridge.rig({ batches });
      const opened: Out = { type: "notify", notice: { kind: "session_closed", session: "s1" } as never };
      void step([event("s1", 1), opened, event("s1", 2)]);
      await flush();
      expect(notices).toEqual([]);
      held.done(held.pending[0]!);
      await flush();
      expect(notices.map((n) => n.kind)).toEqual(["session_closed"]);
      if (!batches) expect(held.pending).toEqual(["event s1 2"]);
    }
  });

  test("bridge: a batch that fails is reported once, and once per kind of write to the engine", async () => {
    const { engine, held, step, notices } = bridge.rig({ batches: true });
    void step([event("s1", 1), turn("s1"), event("s1", 2)]);
    await flush();
    held.done("batch s1: event s1 1, store_turn s1, event s1 2", "locked");
    await flush();
    expect(notices.filter((n) => n.kind === "error").map((n) => n.message)).toEqual(["3 store writes (store_event, store_turn): locked"]);
    expect(engine.fed("store_failed").map((i) => [i.output, i.seq, (i.rows as unknown[] | undefined)?.length])).toEqual([
      ["store_event", 2, undefined],
      ["store_turn", undefined, 1],
    ]);
  });

  test("aggregator: a batch that fails is one failure, named by its last write", async () => {
    const { engine, held, step, notices } = aggregator.rig({ batches: true });
    void step([event("s1", 1), turn("s1"), event("s1", 2)]);
    await flush();
    held.done("batch s1: event s1 1, store_turn s1, event s1 2", "locked");
    await flush();
    expect(notices.filter((n) => n.kind === "error").map((n) => n.message)).toEqual(["store_event: locked"]);
    expect(engine.fed("store_failed")).toEqual([{ type: "store_failed", session: "s1", output: "store_event", reason: "locked" }]);
  });

  test("aggregator: an upstream connection that cannot open is closed for the engine; a summary list and an extension call wait for no lane", async () => {
    const { engine, held, step } = aggregator.rig();
    void step([{ type: "link_open", link: "l1", host: { id: "h1" } } as Out, event("s1", 1), { type: "list_summaries", request: "r1", query: { limit: 10 } } as Out]);
    await flush();
    // Started at once, before anything on a lane; the lanes start independently.
    expect(held.pending[0]).toBe("list_summaries");
    expect(held.pending.slice(1).sort()).toEqual(["event s1 1", "open l1"]);
    held.done("open l1", "refused");
    await flush();
    expect(engine.fed("link_closed")).toEqual([{ type: "link_closed", link: "l1", reason: "refused" }]);
  });
});
