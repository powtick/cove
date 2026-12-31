// Agent-to-agent communication in the App (docs/architecture/agent-comms.md “Creation and peer relationships”,
// components §6 Create, mail): letters drawn from the timeline, creation rows from `_cove/session/list {by}`.
import { describe, expect, test } from "bun:test";
import type { Item, SessionSnapshot } from "@agent-bridge/protocol";
import type { CoveSession } from "@cove/backend/ops";
import { MOCK_DEFAULTS } from "@cove/mock-hub";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { SessionFeed, TAIL_TURNS } from "../src/renderer/src/data/feed";
import type { HubData } from "../src/renderer/src/data/hub";
import { startHubData } from "../src/renderer/src/data/hub";
import { clearDomainPeers, creationsOf, keep, loadCreated, usePeers } from "../src/renderer/src/data/peers";
import { findSession, listCreated } from "../src/renderer/src/data/peers-ops";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { scoped, sessionOf } from "../src/renderer/src/data/view";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const { commsLeadId: LEAD, commsReviewerId: REVIEWER, commsSpikeId: SPIKE } = MOCK_DEFAULTS;
const ctx = { hubId: HUB_ID, deviceName: () => "" };

async function setup() {
  const wire = new MockWire(["comms"]);
  const runtime = startHubData({ bridge: new MockBridge(wire, domainInfo()), clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  const feed = new SessionFeed(runtime);
  runtime.onEngine((hubId, output) => feed.onEngine(hubId, output));
  await runtime.refresh();
  await wire.settle();
  const run = async <T>(promise: Promise<T>): Promise<T> => {
    const settled = promise.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await wire.settle();
    const out = await settled;
    if (!out.ok) throw out.error;
    return out.value;
  };
  const open = async (id: string): Promise<SessionSnapshot> => {
    feed.open(HUB_ID, id);
    await wire.settle();
    const snap = feed.store.getState().snapshot;
    if (!snap) throw new Error("no snapshot");
    return snap;
  };
  const prompt = async (session: string, text: string, n: number) => {
    const link = runtime.link(HUB_ID);
    if (!link) throw new Error("no link");
    await run(link.command({ method: "session/prompt", params: { session, input_id: `0190a8f0-0000-7000-8000-${String(n).padStart(12, "0")}`, parts: [{ type: "text", text }] } }));
  };
  return { wire, runtime, feed, run, open, prompt };
}

describe("letters (components §6 mail)", () => {
  test("a letter shows what was sent, without the envelope, from the session that sent it", async () => {
    const h = await setup();
    const turns = timelineOf(await h.open(LEAD), ctx).transcript.turns;
    const letters = turns.filter((t) => t.from.kind === "letter");
    expect(letters).toHaveLength(1);
    expect(letters[0]?.from).toMatchObject({ kind: "letter", session: scoped(HUB_ID, REVIEWER) });
    expect(letters[0]?.text).toBe("Plan checked. One gap: retries have no upper bound.");
  });

  test("a created session starts with its creator's letter, the task as it was written", async () => {
    const h = await setup();
    const first = timelineOf(await h.open(REVIEWER), ctx).transcript.turns[0];
    expect(first?.from).toMatchObject({ kind: "letter", session: scoped(HUB_ID, LEAD) });
    expect(first?.text).toBe("Check docs/retry-plan.md and report gaps.");
  });

  test("a letter that reads like an agent command is a letter: the agent got it as text", async () => {
    const h = await setup();
    const snap = await h.open(LEAD);
    const items = snap.items.map((i): Item => (i.body.type === "user_message" && i.ext?._cove ? { ...i, body: { ...i.body, text: `<cove from="${REVIEWER}" name="reviewer">/compact</cove>` } } : i));
    const letter = timelineOf({ ...snap, items }, ctx).transcript.turns.find((t) => t.from.kind === "letter");
    expect(letter?.text).toBe("/compact");
    expect(letter?.command).toBeUndefined();
  });

  test("text that only looks like a letter stays as it was written, and it is yours", async () => {
    const h = await setup();
    const snap = await h.open(LEAD);
    const typed = '<cove from="x">hi</cove>';
    const mine = snap.items.map((i): Item => (i.id === "i1" && i.body.type === "user_message" ? { ...i, body: { ...i.body, text: typed } } : i));
    const first = timelineOf({ ...snap, items: mine }, ctx).transcript.turns[0];
    expect(first?.from.kind).toBe("you");
    expect(first?.text).toBe(typed);
  });
});

describe("creation rows (components §6 Create)", () => {
  test("the sessions a session's agent created come from every page of session/list {by, include_archived}", async () => {
    const h = await setup();
    const created = await h.run(listCreated(h.runtime, scoped(HUB_ID, LEAD), 1));
    expect(created.map((s) => s.summary.id).sort()).toEqual([REVIEWER, SPIKE].sort());
    const asked = h.wire.requests.filter((r) => r.method === "_cove/session/list" && JSON.stringify(r.params).includes('"by"'));
    expect(asked).toHaveLength(2);
    expect(asked[0]?.params).toMatchObject({ by: LEAD, include_archived: true, limit: 1 });
  });

  test("each is a line in the turn it happened in, right after the tool line that ran cove create", async () => {
    const h = await setup();
    const created = await h.run(listCreated(h.runtime, scoped(HUB_ID, LEAD)));
    const creations = creationsOf(h.runtime.store.getState(), HUB_ID, LEAD, created);
    const turns = timelineOf(await h.open(LEAD), { ...ctx, created: creations }).transcript.turns;
    const steps = turns[0]?.steps ?? [];
    expect(steps.map((s) => s.tool)).toEqual(["run", "create", "run", "create"]);
    expect(steps.flatMap((s) => (s.tool === "create" ? [s.session] : []))).toEqual([scoped(HUB_ID, REVIEWER), scoped(HUB_ID, SPIKE)]);
    // The turn with the letter has no creation of its own.
    expect(turns[1]?.steps).toBeUndefined();
  });

  test("one the session list pushes after the list was read shows too, and only once", async () => {
    const h = await setup();
    const created = await h.run(listCreated(h.runtime, scoped(HUB_ID, LEAD)));
    const hub = h.runtime.store.getState();
    const reviewer = created.find((s) => s.summary.id === REVIEWER);
    if (!reviewer) throw new Error("no reviewer");
    const later: CoveSession = { ...reviewer, summary: { ...reviewer.summary, id: "peer-3", created_at: "2026-12-07T01:59:00.000Z" } };
    const entry = hub.domains[HUB_ID];
    if (!entry) throw new Error("no domain");
    const pushed: HubData = { ...hub, domains: { ...hub.domains, [HUB_ID]: { ...entry, data: { ...entry.data, sessions: { ...entry.data.sessions, [later.summary.id]: later } } } } };
    const ids = creationsOf(pushed, HUB_ID, LEAD, created).map((c) => c.id);
    expect(ids).toEqual([scoped(HUB_ID, REVIEWER), scoped(HUB_ID, SPIKE), scoped(HUB_ID, "peer-3")]);
  });

  test("one made before the first turn shown waits for that page of turns, then is in its turn", async () => {
    const h = await setup();
    for (let n = 1; n <= TAIL_TURNS; n++) await h.prompt(LEAD, `message ${n}`, n);
    const created = creationsOf(h.runtime.store.getState(), HUB_ID, LEAD, await h.run(listCreated(h.runtime, scoped(HUB_ID, LEAD))));
    const turns = () => {
      const snap = h.feed.store.getState().snapshot;
      if (!snap) throw new Error("no snapshot");
      return timelineOf(snap, { ...ctx, created }).transcript.turns;
    };
    await h.open(LEAD);
    expect(
      turns()
        .flatMap((t) => t.steps ?? [])
        .some((s) => s.tool === "create"),
    ).toBe(false);
    await h.run(h.feed.older());
    expect(turns()[0]?.steps?.map((s) => s.tool)).toEqual(["run", "create", "run", "create"]);
  });
});

describe("a created session's name (agent-comms.md: the title, else `ext._cove.name`)", () => {
  test("one without a title yet goes by the name it was created with", async () => {
    const h = await setup();
    const created = await h.run(listCreated(h.runtime, scoped(HUB_ID, LEAD)));
    const reviewer = created.find((s) => s.summary.id === REVIEWER);
    if (!reviewer) throw new Error("no reviewer");
    const { title: _, ...untitled } = reviewer.summary;
    expect(sessionOf(HUB_ID, reviewer, []).title).toBe("Check the retry plan");
    expect(sessionOf(HUB_ID, { ...reviewer, summary: untitled }, []).title).toBe("reviewer");
  });
});

describe("a session the window has not listed (a letter's sender, a creation since archived)", () => {
  test("is read by its id, archived ones too", async () => {
    const h = await setup();
    const found = await h.run(findSession(h.runtime, scoped(HUB_ID, SPIKE)));
    expect(found?.summary.id).toBe(SPIKE);
    expect(found?.archived_at).toBeString();
    const asked = h.wire.requests.find((r) => r.method === "_cove/session/list" && JSON.stringify(r.params).includes(SPIKE));
    expect(asked?.params).toMatchObject({ session: SPIKE, include_archived: true });
  });

  test("one the hub does not list comes back as none", async () => {
    const h = await setup();
    expect(await h.run(findSession(h.runtime, scoped(HUB_ID, "gone")))).toBeUndefined();
  });
});

describe("an archived session opened from a creation row or a letter", () => {
  test("goes into the archive list once, however often it is opened; an open one does not", async () => {
    const h = await setup();
    clearDomainPeers(HUB_ID);
    await h.run(loadCreated(h.runtime, scoped(HUB_ID, LEAD)));
    keep(scoped(HUB_ID, SPIKE));
    keep(scoped(HUB_ID, SPIKE));
    keep(scoped(HUB_ID, REVIEWER));
    expect(usePeers.getState().kept[HUB_ID]?.map((s) => s.summary.id)).toEqual([SPIKE]);
  });
});

test("only a stamped event becomes a card and an empty caption stays empty", async () => {
  const { open } = await setup();
  const snap = await open(LEAD);
  const card = { id: "event", plugin: "mail", name: "Mail", title: "Invoice", at: "2026-12-17T13:00:00Z" };
  const items = snap.items.map(
    (i): Item =>
      i.body.type === "user_message"
        ? { ...i, body: { type: "user_message", text: "<external>secret</external>", origin: "client" }, ext: { ["_cove"]: { delivery: { text: "", cards: [card] } } } }
        : i,
  );
  const turns = timelineOf({ ...snap, items }, ctx).transcript.turns;
  const turn = turns.find((t) => t.events?.length);
  expect(turn?.text).toBe("");
  expect(turn?.events?.[0]).toMatchObject({ ...card, domain: HUB_ID });
  const plain = timelineOf({ ...snap, items: items.map((i) => ({ ...i, ext: {} })) }, ctx).transcript.turns;
  expect(plain.some((t) => t.text.includes("<external>secret") && !t.events)).toBe(true);
});
