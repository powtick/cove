import { describe, expect, test } from "bun:test";
import { COVE_EXT } from "@cove/backend/ops";
import { MOCK_DEFAULTS } from "@cove/mock-hub";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { SessionFeed } from "../src/renderer/src/data/feed";
import { startHubData } from "../src/renderer/src/data/hub";
import { CoveError } from "../src/renderer/src/data/link";
import { useOpsState } from "../src/renderer/src/data/ops-state";
import { onceOutOfQueue } from "../src/renderer/src/data/pending-inputs";
import {
  cancelPendingInput,
  closeSession,
  confirmFork,
  confirmRewind,
  getRequestStatus,
  interruptSession,
  previewFork,
  previewRewind,
  renameSession,
  respondInteraction,
  runSlashCommand,
  sendPendingInputNow,
  sendPrompt,
  setSessionConfig,
  steerPrompt,
  unknownRequestId,
} from "../src/renderer/src/data/session-actions";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { scoped } from "../src/renderer/src/data/view";
import { attached, drafts, restoreInputs, selectOnMount } from "../src/renderer/src/detail/drafts";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const S = {
  permission: "0190a8f0-0000-7000-8000-000000000201",
  working: "0190a8f0-0000-7000-8000-000000000203",
  idle: "0190a8f0-0000-7000-8000-000000000204",
  question: "0190a8f0-0000-7000-8000-000000000205",
  form: "0190a8f0-0000-7000-8000-000000000207",
  plan: "0190a8f0-0000-7000-8000-000000000208",
} as const;

function seqIds() {
  let n = 0;
  return { next: () => `req-${++n}` };
}

async function setup() {
  useOpsState.getState().reset();
  const wire = new MockWire();
  const bridge = new MockBridge(wire, domainInfo());
  const runtime = startHubData({ bridge, clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  const feed = new SessionFeed(runtime);
  runtime.onEngine((hubId, output) => feed.onEngine(hubId, output));
  await runtime.refresh();
  await wire.settle();

  const ctx = { hubId: HUB_ID, deviceName: (id: string) => runtime.store.getState().domains[HUB_ID]?.data.devices[id]?.name ?? "" };
  const view = () => {
    const s = feed.store.getState();
    return s.snapshot ? timelineOf(s.snapshot, ctx, s.status) : undefined;
  };
  const open = async (id: string) => {
    feed.open(HUB_ID, id, false);
    await wire.settle();
    return view();
  };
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
  return { wire, bridge, runtime, feed, view, open, run, ids: seqIds() };
}

describe("D2b session write actions", () => {
  test("prompt, slash commands (/goal, /compact), and config changes converge from hub pushes", async () => {
    const h = await setup();
    const key = scoped(HUB_ID, S.idle);
    const before = (await h.open(S.idle))?.transcript.turns.length ?? 0;

    const receipt = await h.run(sendPrompt(h.runtime, key, [{ type: "text", text: "ping hub" }], { ids: h.ids }));
    expect(receipt.state).toBe("delivered");
    const afterPrompt = h.view();
    expect(afterPrompt?.transcript.turns).toHaveLength(before + 1);
    expect(JSON.stringify(afterPrompt?.transcript.turns.at(-1)?.reply)).toContain("echo: ping hub");

    await h.run(runSlashCommand(h.runtime, key, "goal", "finish wave 2", { ids: h.ids }));
    expect(h.view()?.transcript.goal).toEqual({ text: "finish wave 2" });

    await h.run(runSlashCommand(h.runtime, key, "/compact", undefined, { ids: h.ids }));
    expect(JSON.stringify(h.view()?.transcript.turns.at(-1)?.reply)).toContain("/compact executed");

    const modelOpt = h.view()?.config.find((c) => c.id === "model");
    expect(modelOpt).toBeDefined();
    const next = modelOpt?.choices.find((c) => c.value !== modelOpt.value);
    if (!next) throw new Error("missing alternate fixture model");
    await h.run(setSessionConfig(h.runtime, key, "model", next.value, { ids: h.ids }));
    expect(h.view()?.config.find((c) => c.id === "model")?.value).toBe(next.value);
  });

  test("queueing while working, cancelling, send_now, steering, and interrupting", async () => {
    const h = await setup();
    const key = scoped(HUB_ID, S.working);
    await h.open(S.working);

    const q1 = await h.run(sendPrompt(h.runtime, key, [{ type: "text", text: "queued one" }], { whenBusy: "queue", ids: h.ids }));
    expect(q1.state).toBe("queued");
    expect(h.view()?.pendingInputs.map((i) => i.id)).toContain(q1.input_id);

    const qNext = await h.run(sendPrompt(h.runtime, key, [{ type: "text", text: "next" }], { whenBusy: "queue", ids: h.ids }));
    expect(h.view()?.caps.recallAll).toBe(true);
    expect(await h.run(cancelPendingInput(h.runtime, key, qNext.input_id, true))).toMatchObject([{ id: q1.input_id }, { id: qNext.input_id }]);
    expect(h.view()?.pendingInputs.some((i) => i.id === q1.input_id)).toBe(false);

    const steerReceipt = await h.run(steerPrompt(h.runtime, key, [{ type: "text", text: "change direction" }], { ids: h.ids }));
    expect(steerReceipt.state).toBe("delivered");
    // Steering adds a message at its place in the running turn, without starting another turn.
    const steered = () =>
      h
        .view()
        ?.transcript.turns.at(-1)
        ?.entries?.flatMap((entry) => (entry.kind === "user" ? [entry.message.text] : []));
    expect(steered()?.slice(-1)).toEqual(["change direction"]);

    const q2 = await h.run(sendPrompt(h.runtime, key, [{ type: "text", text: "run now please" }], { whenBusy: "queue", ids: h.ids }));
    expect(q2.state).toBe("queued");
    const turn = h.feed.store.getState().snapshot?.turns.at(-1)?.id;
    expect(turn).toBeDefined();
    let taken = 0;
    onceOutOfQueue(h.feed.store, q2.input_id, () => taken++);
    expect(taken).toBe(0);
    await h.run(sendPendingInputNow(h.runtime, key, q2.input_id));
    expect(taken).toBe(1);
    onceOutOfQueue(h.feed.store, q2.input_id, () => taken++);
    expect(taken).toBe(2);
    expect(h.view()?.pendingInputs.some((i) => i.id === q2.input_id)).toBe(false);
    const item = h.feed.store.getState().snapshot?.items.find((i) => i.body.type === "user_message" && i.body.input_id === q2.input_id);
    expect(item).toMatchObject({ turn, body: { delivery: "steer", text: "run now please" } });
    expect(steered()?.slice(-2)).toEqual(["change direction", "run now please"]);

    // Put session back into working via a permission prompt or interrupt a running turn.
    const workingRec = h.wire.hub.state.sessions.get(S.working);
    if (!workingRec) throw new Error("missing working session");
    workingRec.session = { ...workingRec.session, state: { ...workingRec.session.state, activity: "working" } };
    const held = await h.run(sendPrompt(h.runtime, key, [{ type: "text", text: "return this" }], { whenBusy: "queue", ids: h.ids }));
    expect(await h.run(interruptSession(h.runtime, key, { ids: h.ids }))).toMatchObject([{ id: held.input_id, state: "cancelled", returned: true }]);
    expect(h.runtime.store.getState().domains[HUB_ID]?.data.sessions[S.working]?.summary.state.activity).toBe("idle");
  });

  test("interaction cards: permission, question, plan approval, and form (unmasked values) all resolve via interaction/respond", async () => {
    const h = await setup();

    // Permission
    const permView = await h.open(S.permission);
    const permCard = permView?.card;
    if (!permCard) throw new Error("missing permission card");
    const permRes = await h.run(respondInteraction(h.runtime, scoped(HUB_ID, S.permission), permCard, { kind: "permission", optionKind: "allow_once" }, { ids: h.ids }));
    expect(permRes.resolution.outcome).toBe("allowed");
    expect(h.view()?.card).toBeUndefined();

    // Question
    const qView = await h.open(S.question);
    const qCard = qView?.card;
    if (!qCard) throw new Error("missing question card");
    const qFirst = qCard.questions?.[0];
    const optId = qFirst?.options?.[0]?.id;
    if (!qFirst || !optId) throw new Error("missing question option");
    const qRes = await h.run(
      respondInteraction(h.runtime, scoped(HUB_ID, S.question), qCard, { kind: "question", action: "accept", answers: [{ question: qFirst.id, options: [optId] }] }, { ids: h.ids }),
    );
    expect(qRes.resolution.outcome).toBe("answered");
    expect(h.view()?.card).toBeUndefined();

    // Plan approval (request changes with reason)
    const planView = await h.open(S.plan);
    const planCard = planView?.card;
    if (!planCard) throw new Error("missing plan card");
    const planRes = await h.run(respondInteraction(h.runtime, scoped(HUB_ID, S.plan), planCard, { kind: "plan", reason: "add rollback step" }, { ids: h.ids }));
    expect(planRes.resolution.reason).toBe("add rollback step");
    expect(h.view()?.card).toBeUndefined();

    // Form (send real values on the wire)
    const formView = await h.open(S.form);
    const formCard = formView?.card;
    if (!formCard) throw new Error("missing form card");
    const formRes = await h.run(respondInteraction(h.runtime, scoped(HUB_ID, S.form), formCard, { kind: "form", action: "accept", values: { target: "staging", dry_run: false } }, { ids: h.ids }));
    expect(formRes.resolution.outcome).toBe("answered");
    expect(formRes.resolution.values).toEqual({ target: "staging", dry_run: false });
    expect(h.view()?.card).toBeUndefined();
  });

  test("the child's first subscription requests every copied turn even when the parent only shows a page", async () => {
    const h = await setup();
    const key = scoped(HUB_ID, S.idle);
    for (let i = 0; i < 25; i++) await h.run(sendPrompt(h.runtime, key, [{ type: "text", text: `message ${i}` }], { ids: h.ids }));
    const parent = await h.open(S.idle);
    expect(parent?.turnIds).toHaveLength(20);
    const at = parent?.turnIds.at(-2);
    if (!at) throw new Error("missing turn");
    const preview = await h.run(previewFork(h.runtime, key, at));
    expect(preview.turns).toBe(25);
    const fork = await h.run(confirmFork(h.runtime, key, preview, { ids: h.ids, feeds: h.feed }));
    h.wire.requests.length = 0;
    const child = await h.open(fork.result.session.id);
    expect(h.wire.requests.filter((r) => r.method === "session/subscribe" || r.method === "session/history")).toEqual([
      { method: "session/subscribe", params: { session: fork.result.session.id, tail_turns: 25 } },
    ]);
    expect(child?.turnIds).toHaveLength(25);
    expect(child?.turnIds.at(-1)).toBe(at);
    expect(h.feed.store.getState().snapshot?.has_more_before).toBe(false);
  });

  test("two-step rewind restores timeline and returns withdrawn text; two-step fork creates and pushes a new session", async () => {
    const h = await setup();
    const key = scoped(HUB_ID, S.idle);
    await h.open(S.idle);
    await h.run(sendPrompt(h.runtime, key, [{ type: "text", text: "turn alpha" }], { ids: h.ids }));
    await h.run(sendPrompt(h.runtime, key, [{ type: "text", text: "turn beta" }], { ids: h.ids }));
    const before = h.view();
    if (!before) throw new Error("missing view");
    const count = before.transcript.turns.length;
    const betaTurnId = before.turnIds[count - 1];
    const alphaTurnId = before.turnIds[count - 2];
    if (!betaTurnId || !alphaTurnId) throw new Error("missing turn ids");

    // Fork at alphaTurnId first
    const forkPrev = await h.run(previewFork(h.runtime, key, alphaTurnId));
    expect(forkPrev.token).toBeString();
    const forked = await h.run(confirmFork(h.runtime, key, forkPrev, { ids: h.ids }));
    expect(forked.result.session.origin?.kind).toBe("fork");
    expect(h.runtime.store.getState().domains[HUB_ID]?.data.sessions[forked.result.session.id]).toBeDefined();

    // Rewind before betaTurnId
    const rwPrev = await h.run(previewRewind(h.runtime, key, betaTurnId));
    expect(rwPrev.files).toContain("restore");
    expect(rwPrev.returns_text).toBe("turn beta");
    await h.run(confirmRewind(h.runtime, key, rwPrev, "restore", { ids: h.ids, feeds: h.feed }));
    expect(h.view()?.transcript.turns).toHaveLength(count - 1);
    expect(h.view()?.transcript.turns.at(-1)?.text).toBe("turn alpha");
  });

  test("rename and close update domain sessions via hub push without confirmation", async () => {
    const h = await setup();
    const key = scoped(HUB_ID, S.idle);
    await h.run(renameSession(h.runtime, key, "Renamed on Hub", { ids: h.ids }));
    expect(h.runtime.store.getState().domains[HUB_ID]?.data.sessions[S.idle]?.summary.title).toBe("Renamed on Hub");

    await h.run(closeSession(h.runtime, key, { ids: h.ids }));
    const closed = h.runtime.store.getState().domains[HUB_ID]?.data.sessions[S.idle];
    expect(closed?.archived_at).toBeString();
    expect(closed?.summary.state.presence).toBe("exited");
  });

  test("result_unknown detection never auto-replays and reconciles via _cove/request/get", async () => {
    const h = await setup();
    expect(unknownRequestId(new CoveError("result_unknown", { request_id: "req-xyz" }))).toBe("req-xyz");
    expect(unknownRequestId(new CoveError("connection_lost"), "req-local")).toBe("req-local");
    expect(unknownRequestId(new CoveError("timed_out"), "req-local")).toBe("req-local");
    expect(unknownRequestId(new CoveError("invalid_params"), "req-local")).toBeUndefined();

    // Seed a request record on the mock hub and reconcile it via `_cove/request/get`.
    h.wire.hub.state.requests.set("req-settled", {
      request_id: "req-settled",
      caller: MOCK_DEFAULTS.clientDesktopId,
      op: "_cove/session/resume",
      fingerprint: "{}",
      state: "done",
      result: { ok: true },
    });
    const status = await h.run(getRequestStatus(h.runtime, HUB_ID, "req-settled"));
    expect(status).toEqual({ state: "done", op: "_cove/session/resume", result: { ok: true } });
  });
});

test("interrupt returns authenticated letters and uploaded parts before the existing draft", () => {
  const key = scoped(HUB_ID, "restore");
  drafts.set(key, "draft");
  const row = { kind: "prompt" as const, state: "cancelled" as const, rev: 2, created_at: "2026-12-29T00:00:00Z", updated_at: "2026-12-29T00:00:00Z" };
  restoreInputs(key, [
    { ...row, id: "first", parts: [{ type: "text", text: '<cove from="s">one</cove>' }], ext: { [COVE_EXT]: { from: { kind: "agent", session: "s" } } } },
    {
      ...row,
      id: "second",
      parts: [
        { type: "text", text: "two" },
        { type: "image", ref: "r", mime: "image/png" },
      ],
    },
  ]);
  expect(drafts.get(key)).toBe("one\ntwo\ndraft");
  expect(selectOnMount.get(key)).toBe(7);
  expect(attached.get(key)?.[0]?.part).toEqual({ type: "image", ref: "r", mime: "image/png" });
});
