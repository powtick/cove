/**
 * A store that cannot be read for a while (it is kept elsewhere, out of
 * reach): a session that loads then records its sources without decoding
 * them, loses nothing, never holds the agent up, and decodes what it
 * recorded once the store answers again, after a restart in between too.
 */
import { describe, expect, test } from "bun:test";
import { StoreUnavailableError, UNDECODED_CURSOR } from "@agent-bridge/bridge";

import { echoScript, MemoryStore, turn, userTexts, World } from "../src/index.js";

/** A memory store whose reads fail as unreachable while it is away; writes still land (as in an outbox). */
class AwayStore extends MemoryStore {
  away = false;
  /** Goes away once this many more raw reads were answered. */
  awayAfter: number | undefined;
  /** The next event read fails (a damaged row), the store being there. */
  eventsDamaged = false;

  #reach(): void {
    if (this.away) throw new StoreUnavailableError();
  }

  override async readRaw(...a: Parameters<MemoryStore["readRaw"]>) {
    this.#reach();
    if (this.awayAfter !== undefined && --this.awayAfter <= 0) {
      this.awayAfter = undefined;
      this.away = true;
    }
    return super.readRaw(...a);
  }
  override async readEvents(...a: Parameters<MemoryStore["readEvents"]>) {
    this.#reach();
    if (this.eventsDamaged) {
      this.eventsDamaged = false;
      throw new Error("a damaged row");
    }
    return super.readEvents(...a);
  }
  override async readTurns(...a: Parameters<MemoryStore["readTurns"]>) {
    this.#reach();
    return super.readTurns(...a);
  }
}

const script = echoScript;

/** A live session with one turn, and the run its terminal is: what the product reattaches after a restart. */
async function started(historyPage?: number): Promise<{ world: World; store: AwayStore; session: string; run: string }> {
  const store = new AwayStore();
  const world = new World({ adapters: [script.agent], ...(historyPage === undefined ? {} : { config: { history_page: historyPage } }) }, store);
  const session = await script.start(world);
  await turn(world, script, session, 1);
  const phone = await world.connect("phone");
  const run = (await phone.subscribe(session)).session.run!.id;
  await world.disconnect(phone);
  return { world, store, session, run };
}

/** The product restarted and opens the session again with its terminal still alive. */
async function reopened(world: World, session: string, run: string): Promise<World> {
  const next = world.restart();
  const spec = world.specs.get(session)!;
  await next.open({ ...spec, reattach: { run } });
  return next;
}

const undecoded = async (store: MemoryStore, session: string) => (await store.head(session)).cursors[UNDECODED_CURSOR]?.offset;
const eventCount = async (store: MemoryStore, session: string) => {
  const head = await store.head(session);
  return { epoch: head.epoch, seq: head.event_seq };
};

describe("a store that cannot be read for a while", () => {
  test("a session that loads records its sources without decoding them, answers hooks at once, and decodes them once the store answers", async () => {
    const { world, store, session, run } = await started();
    const before = await eventCount(store, session);
    const rawBefore = (await store.head(session)).raw_seq;
    store.away = true;
    const second = await reopened(world, session, run);
    expect(second.bridge.engine.sessions()).toContain(session);
    expect(second.diagnostics()).toContain("history_unavailable");
    // Where decoding stopped is stored, before anything recorded.
    expect(await undecoded(store, session)).toBe(rawBefore + 1);

    // The agent goes on: a whole turn, and terminal output. Hooks are answered at once.
    await turn(second, script, session, 2);
    await second.output(session, "working…\r\n");
    expect(second.hookAnswers.every((a) => a.status === 200)).toBe(true);
    const raw = await MemoryStore.prototype.readRaw.call(store, session, { from: rawBefore + 1 });
    expect(raw.map((r) => r.channel)).toEqual(["hook", "transcript", "hook"]);
    expect((await store.readTerm(session)).some((e) => e.kind === "output" && new TextDecoder().decode(e.bytes) === "working…\r\n")).toBe(true);
    // Nothing is numbered while the stored events cannot be read.
    expect(await eventCount(store, session)).toEqual(before);

    // Clients are refused with an error they can retry.
    const tablet = await second.connect("tablet");
    const answer = await tablet.request("session/subscribe", { session });
    expect(answer.ok ? undefined : [answer.error.data?.name, (answer.error.data as { retryable?: boolean }).retryable]).toEqual(["store_failed", true]);

    // Back: the history is read, what was recorded is decoded, in order.
    store.away = false;
    await second.advance(2_000);
    expect(await undecoded(store, session)).toBe(0);
    const snapshot = await tablet.subscribe(session);
    expect(userTexts(snapshot)).toEqual(["question 1", "question 2"]);
    expect(snapshot.session.run?.id).toBe(run);
    expect(snapshot.session.state.record).toBe("following");
    expect(second.errors()).toEqual([]);
    // It goes on live.
    await turn(second, script, session, 3);
    expect(userTexts(tablet.snapshot(session))).toEqual(["question 1", "question 2", "question 3"]);
  });

  test("a restart while recording keeps what was recorded: the next bridge records on and decodes all of it once the store answers", async () => {
    const { world, store, session, run } = await started();
    store.away = true;
    const second = await reopened(world, session, run);
    await turn(second, script, session, 2);
    const third = await reopened(second, session, run);
    // Still away: the stored marker says where decoding stopped; it records on after the last record.
    expect(third.diagnostics()).toContain("history_unavailable");
    await turn(third, script, session, 3);
    await third.advance(5_000);
    expect(third.bridge.engine.sessions()).toContain(session);
    store.away = false;
    await third.advance(10_000);
    const tablet = await third.connect("tablet");
    expect(userTexts(await tablet.subscribe(session))).toEqual(["question 1", "question 2", "question 3"]);
    expect(await undecoded(store, session)).toBe(0);
    expect(third.errors()).toEqual([]);
  });

  test("the store comes back in the middle of decoding what was recorded, then goes away again: nothing is decoded twice", async () => {
    const { world, store, session, run } = await started(2);
    store.away = true;
    const second = await reopened(world, session, run);
    for (let n = 2; n <= 6; n++) await turn(second, script, session, n);
    const recordedFrom = (await undecoded(store, session))!;
    // Pages of two raw records: priming takes some, then the store goes away after the first pages of the backlog.
    const primingReads = Math.ceil((recordedFrom - 1) / 2);
    store.away = false;
    store.awayAfter = primingReads + 2;
    await second.advance(2_000);
    expect(store.away).toBe(true);
    // The marker went on with the pages decoded, written with their events.
    const marker = (await undecoded(store, session))!;
    expect(marker).toBeGreaterThan(recordedFrom);
    // A restart now: the next bridge decodes from the marker, not from where recording began.
    const third = await reopened(second, session, run);
    store.away = false;
    await third.advance(20_000);
    const tablet = await third.connect("tablet");
    expect(userTexts(await tablet.subscribe(session))).toEqual(["question 1", "question 2", "question 3", "question 4", "question 5", "question 6"]);
    // Every event of the epoch once: no item twice.
    const events = await store.readEvents(session, (await store.head(session)).epoch);
    const added = events.flatMap((e) => (e.event.type === "item_added" ? [(e.event as { item: { id: string } }).item.id] : []));
    expect(new Set(added).size).toBe(added.length);
  });

  test("stored events that cannot be read once the store answers: the raw records are decoded into a new epoch, the recorded ones too, and nothing is lost", async () => {
    const { world, store, session, run } = await started();
    store.away = true;
    const second = await reopened(world, session, run);
    await turn(second, script, session, 2);
    store.away = false;
    store.eventsDamaged = true;
    await second.advance(5_000);
    expect(second.diagnostics()).toContain("events_unreadable");
    const tablet = await second.connect("tablet");
    expect(userTexts(await tablet.subscribe(session))).toEqual(["question 1", "question 2"]);
    const head = await store.head(session);
    expect([head.epoch, await undecoded(store, session)]).toEqual([2, 0]);
    const events = await store.readEvents(session, 2);
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
  });

  test("a store that keeps failing for another reason still drops the session, as before", async () => {
    const { world, store, session, run } = await started();
    store.readRaw = () => Promise.reject(new Error("damaged"));
    const second = world.restart();
    await expect(second.open({ ...world.specs.get(session)!, reattach: { run } })).rejects.toThrow();
    expect(second.errors()).toContain("load_failed");
  });

  test("storeConnected() wakes recording sessions at once without waiting for the backoff timer", async () => {
    const { world, store, session, run } = await started();
    store.away = true;
    const second = await reopened(world, session, run);
    await turn(second, script, session, 2);

    // Still backed off while away: client gets retryable store_failed.
    const tablet = await second.connect("tablet");
    const whileAway = await tablet.request("session/subscribe", { session });
    expect(whileAway.ok ? undefined : whileAway.error.data?.name).toBe("store_failed");

    // Store reconnects: storeConnected() recovers immediately without advancing the clock.
    store.away = false;
    await second.bridge.storeConnected();
    expect(await undecoded(store, session)).toBe(0);
    const snapshot = await tablet.subscribe(session);
    expect(userTexts(snapshot)).toEqual(["question 1", "question 2"]);
    expect(snapshot.session.run?.id).toBe(run);
    expect(second.errors()).toEqual([]);
  });

  test("storeConnected() arriving while a failed history read is still in flight retries immediately without waiting for tick", async () => {
    const { world, store, session, run } = await started();
    let failInFlight: (() => void) | undefined;
    const origReadRaw = store.readRaw.bind(store);
    let heldFirst = false;
    store.readRaw = (...a) => {
      if (!heldFirst) {
        heldFirst = true;
        return new Promise((_, reject) => {
          failInFlight = () => reject(new StoreUnavailableError());
        });
      }
      return origReadRaw(...a);
    };

    const second = world.restart();
    const opening = second.open({ ...world.specs.get(session)!, reattach: { run } });
    // Wait until the initial readRaw is in flight (before it rejects).
    while (!failInFlight) await Promise.resolve();
    // Store connects before the doomed in-flight read rejects.
    const connected = second.bridge.storeConnected();
    failInFlight();
    await Promise.all([opening, connected]);

    // Session recovered immediately without advancing the clock.
    expect(await undecoded(store, session)).toBe(0);
    const tablet = await second.connect("tablet");
    const snapshot = await tablet.subscribe(session);
    expect(userTexts(snapshot)).toEqual(["question 1"]);
    expect(second.errors()).toEqual([]);
  });
});
