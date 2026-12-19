import { describe, expect, test } from "bun:test";
import type { Interaction, SessionSnapshot } from "@agent-bridge/protocol";
import { InteractionCancelReasonSchema } from "@cove/backend/ops";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { SessionFeed } from "../src/renderer/src/data/feed";
import { startHubData } from "../src/renderer/src/data/hub";
import { respondInteraction } from "../src/renderer/src/data/session-actions";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { scoped } from "../src/renderer/src/data/view";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

/** The mock hub's sample sessions waiting on a card (tools/mock-hub/src/seed.ts). */
const S = {
  permission: "0190a8f0-0000-7000-8000-000000000201",
  question: "0190a8f0-0000-7000-8000-000000000205",
  form: "0190a8f0-0000-7000-8000-000000000207",
  plan: "0190a8f0-0000-7000-8000-000000000208",
} as const;

async function setup() {
  const wire = new MockWire();
  const bridge = new MockBridge(wire, domainInfo());
  const runtime = startHubData({ bridge, clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  const feed = new SessionFeed(runtime);
  runtime.onEngine((hubId, output) => feed.onEngine(hubId, output));
  await runtime.refresh();
  await wire.settle();
  const ctx = { hubId: HUB_ID, deviceName: (id: string) => runtime.store.getState().domains[HUB_ID]?.data.devices[id]?.name ?? "" };
  const snapshot = () => {
    const s = feed.store.getState().snapshot;
    if (!s) throw new Error("no snapshot");
    return s;
  };
  const view = (snap: SessionSnapshot = snapshot()) => timelineOf(snap, ctx);
  const open = async (id: string) => {
    feed.open(HUB_ID, id, false);
    await wire.settle();
    return view();
  };
  const answer = async (id: string, card: Interaction, reply: Parameters<typeof respondInteraction>[3]) => {
    const sent = respondInteraction(runtime, scoped(HUB_ID, id), card, reply);
    await wire.settle();
    return sent;
  };
  const thisDevice = () => {
    const devices = Object.values(runtime.store.getState().domains[HUB_ID]?.data.devices ?? {});
    return devices.find((d) => d.id === runtime.store.getState().domains[HUB_ID]?.hello?.client.device)?.name;
  };
  return { feed, runtime, wire, open, answer, view, snapshot, thisDevice };
}

/** The hub's namespace in `ext`, where it stamps who answered. */
const COVE = "_cove";

/** The receipts the conversation shows, every turn's, in order. */
const receipts = (v: ReturnType<typeof timelineOf>) => v.transcript.turns.flatMap((t) => t.receipts ?? []);

/** `snap` with its one interaction settled as given. */
function settled(snap: SessionSnapshot, resolution: Partial<NonNullable<Interaction["resolution"]>>): SessionSnapshot {
  return {
    ...snap,
    interactions: snap.interactions.map((i) => ({ ...i, state: "resolved" as const, resolution: { outcome: "allowed", by: { route: "unknown" }, at: "2026-12-11T09:30:00Z", ...resolution } })),
  };
}

describe("a card answered leaves its receipt in the turn it came in (components §6 receipts)", () => {
  test("answered here: what was chosen, this device's name, and when", async () => {
    const h = await setup();
    const before = await h.open(S.permission);
    expect(receipts(before)).toEqual([]);
    if (!before.card) throw new Error("no card");
    await h.answer(S.permission, before.card, { kind: "permission", optionKind: "allow_once" });
    const after = h.view();
    expect(after.card).toBeUndefined();
    const [receipt] = receipts(after);
    expect(receipt?.what).toEqual({ kind: "allowedOnce" });
    expect(receipt?.by).toEqual({ kind: "device", device: h.thisDevice() ?? "", notification: false });
    expect(receipt?.at).toBeString();
  });

  test("answered first elsewhere: the late answer is refused and the receipt stays the first one (E1 5)", async () => {
    const h = await setup();
    const before = await h.open(S.permission);
    if (!before.card) throw new Error("no card");
    await h.answer(S.permission, before.card, { kind: "permission", optionKind: "deny" });
    const late = respondInteraction(h.runtime, scoped(HUB_ID, S.permission), before.card, { kind: "permission", optionKind: "allow_once" }).catch((error: unknown) => error);
    await h.wire.settle();
    expect(await late).toMatchObject({ name: "already_resolved" });
    expect(receipts(h.view()).map((r) => r.what.kind)).toEqual(["denied"]);
  });

  test("an answered question set lists each question with its answer, a skipped one without; a plan sent back says changes were asked for", async () => {
    const h = await setup();
    const q = await h.open(S.question);
    const card = q.card;
    const first = card?.questions?.[0];
    const option = first?.options?.[0];
    if (!card || !first || !option) throw new Error("no question");
    const snap = h.snapshot();
    await h.answer(S.question, card, { kind: "question", action: "accept", answers: [{ question: first.id, options: [option.id] }] });
    const rest = (card.questions ?? []).slice(1).map((x) => ({ id: x.id, question: x.text }));
    expect(receipts(h.view()).map((r) => r.what)).toEqual([{ kind: "questions", rows: [{ id: first.id, question: first.text, answer: option.label }, ...rest] }]);
    // Two questions, the second skipped: it is listed without an answer. A secret answer is masked.
    type Questions = NonNullable<Interaction["questions"]>;
    const withQuestions = (s: SessionSnapshot, edit: (qs: Questions) => Questions): SessionSnapshot => ({
      ...s,
      interactions: s.interactions.map((i) => (i.id === card.id ? { ...i, questions: edit(i.questions ?? []) } : i)),
    });
    const partial = withQuestions(settled(snap, { outcome: "answered", by: { route: "client" }, answers: [{ question: first.id, options: [option.id] }] }), (qs) =>
      qs.flatMap((q, k) => (k === 0 ? [q, { ...q, id: "q-second", text: "And the second?" }] : [q])),
    );
    expect(receipts(h.view(partial))[0]?.what).toEqual({
      kind: "questions",
      rows: [{ id: first.id, question: first.text, answer: option.label }, { id: "q-second", question: "And the second?" }, ...rest],
    });
    const secret = withQuestions(settled(snap, { outcome: "answered", by: { route: "client" }, answers: [{ question: first.id, text: "s3cr3t" }] }), (qs) => qs.map((q) => ({ ...q, secret: true })));
    expect(receipts(h.view(secret))[0]?.what).toEqual({ kind: "questions", rows: [{ id: first.id, question: first.text, answer: "••••" }, ...rest] });
    expect(receipts(h.view(settled(snap, { outcome: "answered", by: { route: "client" }, answers: [] })))[0]?.what).toEqual({ kind: "notAnswered" });

    const plan = await h.open(S.plan);
    if (!plan.card) throw new Error("no plan");
    await h.answer(S.plan, plan.card, { kind: "plan", reason: "add a rollback step" });
    expect(receipts(h.view()).map((r) => r.what)).toEqual([{ kind: "changesRequested" }]);
  });

  test("declining or cancelling a question leaves one Not answered receipt and preserves system withdrawals", async () => {
    const h = await setup();
    const { card } = await h.open(S.question);
    if (!card) throw new Error("no question");
    const snap = h.snapshot();
    await h.answer(S.question, card, { kind: "question", action: "decline" });
    expect(h.view().card).toBeUndefined();
    expect(receipts(h.view()).map((r) => r.what)).toEqual([{ kind: "notAnswered" }]);
    const cancelled = (extra: Partial<NonNullable<Interaction["resolution"]>>) => receipts(h.view(settled(snap, { outcome: "cancelled", by: { route: "client" }, ...extra })))[0]?.what;
    expect(cancelled({})).toEqual({ kind: "notAnswered" });
    expect(cancelled({ default: true })).toEqual({ kind: "cancelled" });
    expect(cancelled({ cancel_reason: "interrupted" })).toEqual({ kind: "cancelled", reason: "interrupted" });
  });

  test("a form filled in names the form; declined it is a refusal", async () => {
    const h = await setup();
    const form = await h.open(S.form);
    if (!form.card) throw new Error("no form");
    expect(receipts(h.view(settled(h.snapshot(), { outcome: "answered", values: {} })))[0]?.what).toEqual({ kind: "filled", title: form.card.title });
    expect(receipts(h.view(settled(h.snapshot(), { outcome: "denied" })))[0]?.what).toEqual({ kind: "denied" });
  });

  test("the source is where it was decided, never the device looking at it", async () => {
    const h = await setup();
    await h.open(S.permission);
    const snap = h.snapshot();
    const by = (resolution: Partial<NonNullable<Interaction["resolution"]>>) => receipts(h.view(settled(snap, resolution)))[0]?.by;
    expect(by({ by: { route: "terminal" } })).toEqual({ kind: "terminal" });
    expect(by({ by: { route: "agent" } })).toEqual({ kind: "agent" });
    expect(by({ by: { route: "timeout" } })).toEqual({ kind: "timeout" });
    expect(by({ by: { route: "unknown" } })).toEqual({ kind: "unknown" });
    expect(by({ by: { route: "client" } })).toEqual({ kind: "otherDevice" });
    const device = h.runtime.store.getState().domains[HUB_ID]?.hello?.client.device;
    if (!device) throw new Error("missing paired device");
    expect(by({ by: { route: "client" }, ext: { [COVE]: { by: { kind: "device", device, via: "notification" } } } })).toMatchObject({ kind: "device", notification: true });
    expect(by({ by: { route: "client" }, ext: { [COVE]: { by: { kind: "agent", session: "s-2", via: "cli" } } } })).toEqual({ kind: "session", session: scoped(HUB_ID, "s-2") });
    // A fallback nobody chose (`default`) is not a timeout: an interrupt or the session's end cancels the card this way.
    expect(by({ outcome: "cancelled", by: { route: "agent" }, default: true })).toEqual({ kind: "agent" });
  });

  test("what the refusal said goes with it; a scope names itself; a request the session's end cancelled says so", async () => {
    const h = await setup();
    const open = await h.open(S.permission);
    const snap = h.snapshot();
    const what = (resolution: Partial<NonNullable<Interaction["resolution"]>>) => receipts(h.view(settled(snap, resolution)))[0]?.what;
    expect(what({ outcome: "denied", reason: "use bun test instead" })).toEqual({ kind: "denied", note: "use bun test instead" });
    const scope = open.card?.options.find((o) => o.kind === "allow_session" || o.kind === "allow_always");
    if (scope) expect(what({ outcome: "allowed", option: scope.id })).toEqual({ kind: "allowedScope", scope: scope.label });
    expect(what({ outcome: "cancelled" })).toEqual({ kind: "cancelled" });
    for (const reason of InteractionCancelReasonSchema.options) {
      expect(what({ outcome: "cancelled", cancel_reason: reason, by: { route: "agent" }, default: true })).toEqual({ kind: "cancelled", reason });
    }
    expect(what({ outcome: "cancelled", cancel_reason: "future", by: { route: "client" } })).toEqual({ kind: "cancelled" });
  });

  test("one receipt per request: a correction from the agent's record changes it rather than adding one", async () => {
    const h = await setup();
    await h.open(S.permission);
    const snap = settled(h.snapshot(), { outcome: "allowed", by: { route: "client" } });
    const corrected = {
      ...snap,
      interactions: snap.interactions.map((i) => ({ ...i, rev: i.rev + 1, resolution: i.resolution && { ...i.resolution, outcome: "denied" as const, by: { route: "terminal" as const } } })),
    };
    expect(receipts(h.view(corrected)).map((r) => r.id)).toEqual(snap.interactions.map((i) => i.id));
    expect(receipts(h.view(corrected))[0]).toMatchObject({ what: { kind: "denied" }, by: { kind: "terminal" } });
  });
});

test("a terminal dialog keeps the native labels and order, explicit persistence and the answer's origin", async () => {
  const h = await setup();
  const before = await h.open(S.permission);
  if (!before.card) throw new Error("no interaction");
  const [first, second] = before.card.options;
  if (!first || !second) throw new Error("no choices");
  const options = [
    { ...first, label: "Trust this folder", persists: true },
    { ...second, label: "Exit", persists: false },
  ];
  const dialog: Interaction = { ...before.card, kind: "dialog", title: "", prompt: "Confirm\n/tmp/sample", options };
  const snap = { ...h.snapshot(), interactions: [dialog] };
  expect(h.view(snap).transcript.pending).toMatchObject({ kind: "dialog", title: "Confirm", prompt: "/tmp/sample", options: options.map(({ id, label, persists }) => ({ id, label, persists })) });
  const terminal = h.view({ ...snap, interactions: [{ ...dialog, answerable: ["terminal"] }] });
  expect(terminal.transcript.pending).toEqual({ kind: "terminal", subject: "dialog", title: "Confirm", prompt: "/tmp/sample" });
  expect(terminal.card?.id).toBe(dialog.id);
  expect(h.view({ ...snap, interactions: [{ ...dialog, kind: "auth", answerable: [] }] }).transcript.pending?.kind).toBe("terminal");
  const auth = settled({ ...snap, items: [], interactions: [{ ...dialog, kind: "auth", answerable: [], options: [] }] }, { outcome: "answered", by: { route: "terminal" } });
  expect(receipts(h.view(auth))).toMatchObject([{ what: { kind: "answeredInTerminal" }, by: { kind: "terminal" } }]);
  const answered = h.view(settled(snap, { option: first.id, by: { route: "terminal" } }));
  expect(receipts(answered)).toMatchObject([{ what: { kind: "answered", choice: "Trust this folder" }, by: { kind: "terminal" } }]);
  // A native startup dialog has a turn of its own before there is a single visible item.
  const startup = settled({ ...snap, items: [] }, { option: second.id, by: { route: "terminal" } });
  const standalone = h.view(startup);
  expect(standalone.transcript.turns).toMatchObject([{ auto: true, receipts: [{ what: { kind: "answered", choice: "Exit" }, by: { kind: "terminal" } }] }]);
  expect(standalone.turnIds).toEqual([dialog.turn]);
  expect(h.view({ ...startup, turns: [] }).transcript.turns).toEqual([]);
  await h.answer(S.permission, dialog, { kind: "dialog", optionId: first.id, persist: true });
  expect(h.wire.requests.filter((r) => r.method === "interaction/respond").map((r) => r.params)).toEqual([
    expect.objectContaining({ option: first.id, occurrence: dialog.occurrence, allow_persist: true }),
  ]);
});
