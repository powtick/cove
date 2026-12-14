import { describe, expect, test } from "bun:test";
import type { SessionSnapshot } from "@agent-bridge/protocol";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { SessionFeed } from "../src/renderer/src/data/feed";
import { startHubData } from "../src/renderer/src/data/hub";
import { clearDomainInterrupts, interrupting, interruptOnce, interruptRunning } from "../src/renderer/src/data/interrupts";
import { interruptSession } from "../src/renderer/src/data/session-actions";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { scoped } from "../src/renderer/src/data/view";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

/** The mock hub's working sample session (tools/mock-hub/src/seed.ts). */
const WORKING = "0190a8f0-0000-7000-8000-000000000203";
const ASKING = "0190a8f0-0000-7000-8000-000000000201";
const IDLE = "0190a8f0-0000-7000-8000-000000000204";
const QUESTION = "0190a8f0-0000-7000-8000-000000000205";

async function setup(session = WORKING) {
  const wire = new MockWire();
  const runtime = startHubData({ bridge: new MockBridge(wire, domainInfo()), clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  const feed = new SessionFeed(runtime);
  runtime.onEngine((hubId, output) => feed.onEngine(hubId, output));
  await runtime.refresh();
  await wire.settle();
  feed.open(HUB_ID, session);
  await wire.settle();
  const snapshot = () => {
    const snap = feed.store.getState().snapshot;
    if (!snap) throw new Error("no snapshot");
    return snap;
  };
  const view = () => timelineOf(snapshot(), { hubId: HUB_ID, deviceName: () => "" });
  return { wire, runtime, snapshot, view };
}

const interrupts = (methods: readonly string[]) => methods.filter((m) => m === "session/interrupt").length;

describe("interrupting (flows §4)", () => {
  test("the running turn is interrupted once: pressing again while it is under way sends nothing", async () => {
    const h = await setup();
    const key = scoped(HUB_ID, WORKING);
    const turn = h.view().runningTurn;
    expect(turn).toBeString();
    if (!turn) return;
    const first = interruptOnce(h.runtime, key, turn);
    // “Interrupting” at once, before the hub answers.
    expect(interrupting(key, turn)).toBe(true);
    const second = interruptOnce(h.runtime, key, turn);
    await h.wire.settle();
    expect(await first).toBe(true);
    expect(await second).toBe(false);
    expect(interrupts(h.wire.methods)).toBe(1);
  });

  test("once the turn ended interrupted it says so, and the session is idle", async () => {
    const h = await setup();
    const key = scoped(HUB_ID, WORKING);
    const turn = h.view().runningTurn;
    if (!turn) throw new Error("not working");
    const sent = interruptSession(h.runtime, key, { turn });
    await h.wire.settle();
    await sent;
    const v = h.view();
    expect(v.runningTurn).toBeUndefined();
    expect(v.transcript.turns.at(-1)?.stopped).toBe("interrupted");
    expect(v.transcript.working).toBeUndefined();
  });

  test("a turn that ended unknown reads “Couldn't confirm the interrupt” only where it was interrupted from", async () => {
    const h = await setup();
    const snap = h.snapshot();
    const turn = h.view().runningTurn;
    if (!turn) throw new Error("not working");
    const ended: SessionSnapshot = {
      ...snap,
      session: { ...snap.session, state: { ...snap.session.state, activity: "idle", turn: undefined } },
      turns: snap.turns.map((t) => (t.id === turn ? { ...t, status: "unknown" as const, ended_at: t.started_at } : t)),
    };
    const ctx = { hubId: HUB_ID, deviceName: () => "" };
    expect(timelineOf(ended, { ...ctx, interruptedHere: (t) => t === turn }).transcript.turns.at(-1)?.stopped).toBe("unconfirmed");
    expect(timelineOf(ended, ctx).transcript.turns.at(-1)?.stopped).toBeUndefined();
  });

  test("the turn ended before the interrupt got there (E5 3): nothing to say, and the next turn is not stopped", async () => {
    // The permission sample: its own session, so what the tests above left noted does not count here.
    const h = await setup(ASKING);
    const key = scoped(HUB_ID, ASKING);
    const turn = h.snapshot().turns.at(-1)?.id;
    if (!turn) throw new Error("no turn");
    const first = interruptSession(h.runtime, key, { turn });
    await h.wire.settle();
    await first;
    const late = interruptOnce(h.runtime, key, turn);
    await h.wire.settle();
    expect(await late).toBe(false);
    expect(interrupting(key, turn)).toBe(false);
    expect(interrupts(h.wire.methods)).toBe(2);
  });

  test("without a running turn to name, nothing is sent: an interrupt never stops whatever runs next", async () => {
    const h = await setup(IDLE);
    const sent = interruptRunning(h.runtime, scoped(HUB_ID, IDLE), h.snapshot().session);
    await h.wire.settle();
    expect(await sent).toBe(false);
    expect(interrupts(h.wire.methods)).toBe(0);
  });

  test("a turn waiting on a card is still running: it can be interrupted, by name", async () => {
    const h = await setup(ASKING);
    const sent = interruptRunning(h.runtime, scoped(HUB_ID, ASKING), h.snapshot().session);
    await h.wire.settle();
    expect(await sent).toBe(true);
    expect(interrupts(h.wire.methods)).toBe(1);
  });

  test("a refused interrupt can be tried again", async () => {
    const h = await setup();
    const key = scoped(HUB_ID, "0190a8f0-0000-7000-8000-00000000ffff");
    const refused = interruptOnce(h.runtime, key, "t-1").catch((error: unknown) => error);
    await h.wire.settle();
    expect(await refused).toBeInstanceOf(Error);
    expect(interrupting(key, "t-1")).toBe(false);
  });

  test("a domain gone (left or unpaired) forgets what was interrupted there, and only there", async () => {
    const h = await setup(QUESTION);
    const key = scoped(HUB_ID, QUESTION);
    const turn = h.view().runningTurn;
    const sent = interruptRunning(h.runtime, key, h.snapshot().session);
    await h.wire.settle();
    await sent;
    expect(interrupting(key, turn)).toBe(true);
    clearDomainInterrupts("another-hub");
    expect(interrupting(key, turn)).toBe(true);
    clearDomainInterrupts(HUB_ID);
    expect(interrupting(key, turn)).toBe(false);
  });
});
