import { beforeEach, describe, expect, test } from "bun:test";
import type { Ext, InputReceipt, Item, PendingInput, SessionSnapshot } from "@agent-bridge/protocol";
import {
  asyncInputId,
  asyncKey,
  asyncReplyExt,
  asyncReplyStatesOf,
  existingAsyncReceipt,
  formatAsyncAnswer,
  reconcileAsyncSnapshot,
  submitAsyncReply,
  useAsyncState,
} from "../src/renderer/src/data/async-replies";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { SessionFeed } from "../src/renderer/src/data/feed";
import { startHubData } from "../src/renderer/src/data/hub";
import { CoveError } from "../src/renderer/src/data/link";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { scoped } from "../src/renderer/src/data/view";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const IDLE = "0190a8f0-0000-7000-8000-000000000204";
const SOURCE = { decoder: "codex", decoder_version: "1.1.9", channel: "transcript" } as const;
const ctx = { hubId: HUB_ID, deviceName: () => "" };

async function setupFeed() {
  const wire = new MockWire();
  const runtime = startHubData({ bridge: new MockBridge(wire, domainInfo()), clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  const feed = new SessionFeed(runtime);
  runtime.onEngine((hubId, output) => feed.onEngine(hubId, output));
  await runtime.refresh();
  await wire.settle();
  feed.open(HUB_ID, IDLE);
  await wire.settle();
  const snap = feed.store.getState().snapshot;
  if (!snap) throw new Error("no snapshot");
  return {
    wire,
    runtime,
    feed,
    base: {
      ...snap,
      session: {
        ...snap.session,
        archived_at: undefined,
        state: { ...snap.session.state, presence: "live" as const, activity: "working" as const, turn: "t-1", error: undefined, startup_blocked: undefined },
      },
      interactions: [],
      inputs: [],
      turns: [{ id: "t-1", pos: 1, initiator: { kind: "user" as const }, status: "running" as const, started_at: snap.session.created_at }],
      items: [
        {
          id: "u-1",
          turn: "t-1",
          pos: 1,
          rev: 1,
          actor: { kind: "user" as const },
          created_at: snap.session.created_at,
          final: true,
          fallback: "run tests",
          body: { type: "user_message" as const, text: "run tests", origin: "client" as const },
          source: SOURCE,
        },
      ],
    } satisfies SessionSnapshot,
  };
}

function makeItem(id: string, pos: number, body: Item["body"], ext?: Ext): Item {
  return {
    id,
    turn: "t-1",
    pos,
    rev: 1,
    actor: { kind: body.type === "user_message" ? "user" : "agent" },
    created_at: `2026-12-17T09:00:0${pos}.000Z`,
    final: true,
    fallback: "",
    body,
    source: SOURCE,
    ...(ext ? { ext } : {}),
  };
}

function makePendingInput(id: string, state: PendingInput["state"], opts: { itemId?: string; kind?: PendingInput["kind"]; retryable?: boolean } = {}): PendingInput {
  return {
    id,
    rev: 1,
    kind: opts.kind ?? "prompt",
    parts: [{ type: "text", text: "Yes" }],
    state,
    ...(opts.retryable !== undefined ? { retryable: opts.retryable } : {}),
    created_at: "2026-12-17T09:00:05.000Z",
    updated_at: "2026-12-17T09:00:05.000Z",
    ...(opts.itemId ? { ext: asyncReplyExt(opts.itemId) } : {}),
  };
}

function makeReceipt(inputId: string, state: InputReceipt["state"], itemId?: string, replayed = false): InputReceipt {
  return {
    input_id: inputId,
    state,
    replayed,
    ...(itemId ? { ext: asyncReplyExt(itemId) } : {}),
  };
}

describe("Codex delivery=async messages and non-blocking async questions", () => {
  beforeEach(() => {
    useAsyncState.getState().resetForTests();
  });

  test("delivery=async with phase=final stays outside process fold, never creates a blocking card, and never ends the turn", async () => {
    const { base, runtime } = await setupFeed();
    try {
      const snap: SessionSnapshot = {
        ...base,
        items: [
          ...base.items,
          makeItem("t-call-1", 2, { type: "tool_call", call_id: "c1", name: "Bash", kind: "execute", title: "Run tests", status: "completed", input: {} }),
          makeItem("async-plain", 3, { type: "agent_message", delivery: "async", phase: "final", text: "Simulator passed; continuing remaining tests." }),
          makeItem("async-q", 4, {
            type: "agent_message",
            delivery: "async",
            phase: "final",
            text: "Which regression scenarios should I cover?",
            questions: [{ title: "Which regression scenarios should I cover?", options: ["Reconnect and resume", "Reconnect only"] }],
          }),
          makeItem("t-call-2", 5, { type: "tool_call", call_id: "c2", name: "Edit", kind: "edit", title: "Edit reconnect.ts", status: "running", input: {} }),
        ],
      };

      const { transcript } = timelineOf(snap, ctx);
      expect(transcript.pending).toBeUndefined();
      expect(transcript.turns[0]?.terminal).toBe(false);
      expect(transcript.turns[0]?.entries?.map((e) => e.kind)).toEqual(["process", "reply", "reply", "process"]);
      expect(transcript.asyncQuestions).toEqual([
        {
          itemId: "async-q",
          text: "Which regression scenarios should I cover?",
          questions: [{ title: "Which regression scenarios should I cover?", options: ["Reconnect and resume", "Reconnect only"] }],
        },
      ]);
    } finally {
      runtime.stop();
    }
  });

  test("snapshot projection maps queued/sending/unknown/retryable/terminal failed/answered with user_message highest", async () => {
    const { base, runtime } = await setupFeed();
    try {
      const qItem = makeItem("async-q", 2, {
        type: "agent_message",
        delivery: "async",
        text: "Cover both?",
        questions: [{ title: "Cover both?", options: ["Yes", "No"] }],
      });

      // Queued from another client -> marked queued and removed from unsettled asyncQuestions.
      const queuedSnap: SessionSnapshot = {
        ...base,
        items: [...base.items, qItem],
        inputs: [makePendingInput(asyncInputId("async-q"), "queued", { itemId: "async-q" })],
      };
      const queuedView = timelineOf(queuedSnap, ctx).transcript;
      expect(queuedView.asyncQuestions).toBeUndefined();
      const qEntry = queuedView.turns[0]?.entries?.find((e) => e.kind === "reply" && e.id === "async-q");
      expect(qEntry?.kind === "reply" ? qEntry.async?.replyState : undefined).toBe("queued");

      // Unknown input projects as unconfirmed and does NOT reopen question card.
      const unknownSnap: SessionSnapshot = {
        ...queuedSnap,
        inputs: [makePendingInput(asyncInputId("async-q"), "unknown", { itemId: "async-q" })],
      };
      expect(asyncReplyStatesOf(unknownSnap).get("async-q")).toBe("unconfirmed");
      expect(timelineOf(unknownSnap, ctx).transcript.asyncQuestions).toBeUndefined();

      // Retryable failed prompt projects as retryInQueue (reuses queue Resend) and hides async question card.
      const retryableSnap: SessionSnapshot = {
        ...queuedSnap,
        inputs: [makePendingInput(asyncInputId("async-q"), "failed", { itemId: "async-q", retryable: true })],
      };
      expect(asyncReplyStatesOf(retryableSnap).get("async-q")).toBe("retryInQueue");
      expect(timelineOf(retryableSnap, ctx).transcript.asyncQuestions).toBeUndefined();

      // Non-retryable failed input projects as failed and restores async question card for explicit retry.
      const failedSnap: SessionSnapshot = {
        ...queuedSnap,
        inputs: [makePendingInput(asyncInputId("async-q"), "failed", { itemId: "async-q", retryable: false })],
      };
      expect(asyncReplyStatesOf(failedSnap).get("async-q")).toBe("failed");
      expect(timelineOf(failedSnap, ctx).transcript.asyncQuestions?.map((q) => q.itemId)).toEqual(["async-q"]);

      // Delivered user_message wins even if a stale pending input still appears in the same snapshot.
      const answeredSnap: SessionSnapshot = {
        ...failedSnap,
        items: [...base.items, qItem, makeItem("u-ans", 3, { type: "user_message", text: "Yes", origin: "client", delivery: "steer" }, asyncReplyExt("async-q"))],
      };
      const answeredView = timelineOf(answeredSnap, ctx).transcript;
      expect(answeredView.asyncQuestions).toBeUndefined();
      const ansEntry = answeredView.turns[0]?.entries?.find((e) => e.kind === "reply" && e.id === "async-q");
      expect(ansEntry?.kind === "reply" ? ansEntry.async?.replyState : undefined).toBe("answered");
    } finally {
      runtime.stop();
    }
  });

  test("queued/sending keep draft until delivered; direct unknown/failed/cancelled receipts never fake success", async () => {
    const calls: { steer: boolean; inputId: string; text: string; ext: Ext }[] = [];
    expect(
      formatAsyncAnswer(
        [
          { title: "Q1", options: ["A", "B"] },
          { title: "Q2", options: ["X", "Y"] },
        ],
        [
          { selected: 1, text: "" },
          { selected: null, text: "Custom" },
        ],
      ),
    ).toBe("Q1\nB\n\nQ2\nCustom");

    // Pre-acceptance refusal keeps draft and same input ID.
    const k = asyncKey("s1", "q1");
    useAsyncState.getState().updateQuestion("s1", "q1", 1, (d) => ({ ...d, folded: true, answers: [{ selected: 0, text: "note" }] }));
    const failed = await submitAsyncReply({
      sessionId: "s1",
      itemId: "q1",
      text: "A — note",
      canSteer: true,
      canQueue: true,
      working: true,
      send: async () => {
        throw new CoveError("internal");
      },
    });
    expect(failed).toBe(false);
    expect(useAsyncState.getState().errors[k]).toBe("internal");
    expect(useAsyncState.getState().questionDrafts[k]?.answers[0]).toEqual({ selected: 0, text: "note" });
    expect(useAsyncState.getState().nextInputId("s1", "q1")).toBe("async-reply:q1");

    // Steer falls back to prompt -> queued preserves draft until delivered, and blocks duplicate submit.
    const queued = await submitAsyncReply({
      sessionId: "s1",
      itemId: "q1",
      text: "A — note",
      canSteer: true,
      canQueue: true,
      working: true,
      send: async ({ steer, inputId, parts, ext }) => {
        calls.push({ steer, inputId, text: parts[0].text, ext });
        if (steer) throw new CoveError("not_working");
        return makeReceipt(inputId, "queued", "q1");
      },
    });
    expect(queued).toBe(true);
    expect(calls).toEqual([
      { steer: true, inputId: "async-reply:q1", text: "A — note", ext: asyncReplyExt("q1") },
      { steer: false, inputId: "async-reply:q1", text: "A — note", ext: asyncReplyExt("q1") },
    ]);
    expect(useAsyncState.getState().localReceipts[k]).toBe("queued");
    expect(useAsyncState.getState().questionDrafts[k]?.answers[0]).toEqual({ selected: 0, text: "note" });
    expect(useAsyncState.getState().beginSubmit("s1", "q1")).toBe(false);

    // Direct `unknown` receipt -> returns false, sets unconfirmed, keeps draft & same input ID.
    const ku = asyncKey("s1", "q-unk");
    useAsyncState.getState().updateQuestion("s1", "q-unk", 1, (d) => ({ ...d, answers: [{ selected: 1, text: "keep" }] }));
    const unk = await submitAsyncReply({
      sessionId: "s1",
      itemId: "q-unk",
      text: "B — keep",
      canSteer: false,
      canQueue: true,
      working: false,
      send: async ({ inputId }) => makeReceipt(inputId, "unknown", "q-unk", true),
    });
    expect(unk).toBe(false);
    expect(useAsyncState.getState().localReceipts[ku]).toBe("unconfirmed");
    expect(useAsyncState.getState().questionDrafts[ku]?.answers[0]).toEqual({ selected: 1, text: "keep" });
    expect(useAsyncState.getState().nextInputId("s1", "q-unk")).toBe("async-reply:q-unk");
    expect(useAsyncState.getState().canAnswer("s1", "q-unk")).toBe(false);

    // Direct `failed` receipt -> returns false, preserves draft, advances attempt ID, allows explicit retry with edited text.
    const kf = asyncKey("s1", "q-fail");
    const sentIds: string[] = [];
    useAsyncState.getState().updateQuestion("s1", "q-fail", 1, (d) => ({ ...d, answers: [{ selected: 0, text: "v1" }] }));
    const failOnce = await submitAsyncReply({
      sessionId: "s1",
      itemId: "q-fail",
      text: "v1",
      canSteer: false,
      canQueue: true,
      working: false,
      send: async ({ inputId }) => {
        sentIds.push(inputId);
        return makeReceipt(inputId, "failed", "q-fail", true);
      },
    });
    expect(failOnce).toBe(false);
    expect(useAsyncState.getState().localReceipts[kf]).toBe("failed");
    expect(useAsyncState.getState().errors[kf]).toBe("failed");
    expect(useAsyncState.getState().questionDrafts[kf]?.answers[0]).toEqual({ selected: 0, text: "v1" });
    expect(useAsyncState.getState().nextInputId("s1", "q-fail")).toBe("async-retry:1:q-fail");
    expect(useAsyncState.getState().canAnswer("s1", "q-fail")).toBe(true);

    // Direct `cancelled` receipt on attempt 1 -> clears error & localReceipt, advances to attempt 2, keeps draft.
    const cancelled = await submitAsyncReply({
      sessionId: "s1",
      itemId: "q-fail",
      text: "v2",
      canSteer: false,
      canQueue: true,
      working: false,
      send: async ({ inputId }) => {
        sentIds.push(inputId);
        return makeReceipt(inputId, "cancelled", "q-fail", true);
      },
    });
    expect(cancelled).toBe(false);
    expect(useAsyncState.getState().localReceipts[kf]).toBeUndefined();
    expect(useAsyncState.getState().errors[kf]).toBeUndefined();
    expect(useAsyncState.getState().nextInputId("s1", "q-fail")).toBe("async-retry:2:q-fail");

    // Attempt 2 delivered -> returns true and clears draft.
    const delivered = await submitAsyncReply({
      sessionId: "s1",
      itemId: "q-fail",
      text: "v3",
      canSteer: false,
      canQueue: true,
      working: false,
      send: async ({ inputId }) => {
        sentIds.push(inputId);
        return makeReceipt(inputId, "delivered", "q-fail");
      },
    });
    expect(delivered).toBe(true);
    expect(sentIds).toEqual(["async-reply:q-fail", "async-retry:1:q-fail", "async-retry:2:q-fail"]);
    expect(useAsyncState.getState().questionDrafts[kf]).toBeUndefined();
  });

  test("late steer failure and cancellation via feed input_closed recover card, preserve draft, and advance retry IDs", async () => {
    const { feed, base, runtime } = await setupFeed();
    const sessionId = scoped(HUB_ID, IDLE);
    const k = asyncKey(sessionId, "async-q");
    try {
      useAsyncState.getState().updateQuestion(sessionId, "async-q", 1, (d) => ({ ...d, answers: [{ selected: 0, text: "prefer fast path" }] }));

      // 1. Accepted as sending -> snapshot supersedes local receipt without clearing draft.
      const sentIds: string[] = [];
      const accepted = await submitAsyncReply({
        sessionId,
        itemId: "async-q",
        text: "prefer fast path",
        canSteer: true,
        canQueue: true,
        working: true,
        send: async ({ inputId }) => {
          sentIds.push(inputId);
          return makeReceipt(inputId, "sending", "async-q");
        },
      });
      expect(accepted).toBe(true);
      expect(useAsyncState.getState().localReceipts[k]).toBe("sending");

      const sendingSnap: SessionSnapshot = {
        ...base,
        inputs: [makePendingInput("async-reply:async-q", "sending", { itemId: "async-q", kind: "steer" })],
      };
      reconcileAsyncSnapshot(sessionId, sendingSnap);
      expect(useAsyncState.getState().syncedReceipts[k]).toBe("sending");
      expect(useAsyncState.getState().localReceipts[k]).toBeUndefined();
      expect(useAsyncState.getState().questionDrafts[k]?.answers[0]).toEqual({ selected: 0, text: "prefer fast path" });

      // Unrelated session / hub / missing reply_to input_closed must be ignored.
      feed.onEngine("other-hub", { type: "input_closed", session: IDLE, input: makePendingInput("async-reply:async-q", "failed", { itemId: "async-q", kind: "steer", retryable: false }) });
      feed.onEngine(HUB_ID, { type: "input_closed", session: "other-session", input: makePendingInput("async-reply:async-q", "failed", { itemId: "async-q", kind: "steer", retryable: false }) });
      feed.onEngine(HUB_ID, { type: "input_closed", session: IDLE, input: makePendingInput("async-reply:async-q", "failed", { kind: "steer", retryable: false }) });
      expect(useAsyncState.getState().syncedReceipts[k]).toBe("sending");
      expect(useAsyncState.getState().nextInputId(sessionId, "async-q")).toBe("async-reply:async-q");

      // 2. Late terminal steer failure arrives via `input_closed` before `session_changed` removes it from snapshot.inputs.
      feed.onEngine(HUB_ID, {
        type: "input_closed",
        session: IDLE,
        input: makePendingInput("async-reply:async-q", "failed", { itemId: "async-q", kind: "steer", retryable: false }),
      });
      reconcileAsyncSnapshot(sessionId, { ...base, inputs: [] });
      expect(useAsyncState.getState().syncedReceipts[k]).toBeUndefined();
      expect(useAsyncState.getState().localReceipts[k]).toBe("failed");
      expect(useAsyncState.getState().errors[k]).toBe("failed");
      expect(useAsyncState.getState().canAnswer(sessionId, "async-q")).toBe(true);
      expect(useAsyncState.getState().nextInputId(sessionId, "async-q")).toBe("async-retry:1:async-q");
      expect(useAsyncState.getState().questionDrafts[k]?.answers[0]).toEqual({ selected: 0, text: "prefer fast path" });

      // 3. Explicit retry uses async-retry:1:async-q; if later cancelled via input_closed, clears error and advances to attempt 2.
      const retryAccepted = await submitAsyncReply({
        sessionId,
        itemId: "async-q",
        text: "edited reply",
        canSteer: false,
        canQueue: true,
        working: true,
        send: async ({ inputId }) => {
          sentIds.push(inputId);
          return makeReceipt(inputId, "queued", "async-q");
        },
      });
      expect(retryAccepted).toBe(true);
      feed.onEngine(HUB_ID, {
        type: "input_closed",
        session: IDLE,
        input: makePendingInput("async-retry:1:async-q", "cancelled", { itemId: "async-q", kind: "prompt" }),
      });
      // Stale attempt 0 failure after attempt 2 must be ignored.
      feed.onEngine(HUB_ID, {
        type: "input_closed",
        session: IDLE,
        input: makePendingInput("async-reply:async-q", "failed", { itemId: "async-q", kind: "steer", retryable: false }),
      });
      expect(useAsyncState.getState().localReceipts[k]).toBeUndefined();
      expect(useAsyncState.getState().errors[k]).toBeUndefined();
      expect(useAsyncState.getState().nextInputId(sessionId, "async-q")).toBe("async-retry:2:async-q");
      expect(sentIds).toEqual(["async-reply:async-q", "async-retry:1:async-q"]);

      // 4. Snapshot transitions from sending -> retryable failed -> delivered user_message clears draft.
      reconcileAsyncSnapshot(sessionId, { ...base, inputs: [makePendingInput("async-retry:2:async-q", "failed", { itemId: "async-q", retryable: true })] });
      expect(useAsyncState.getState().syncedReceipts[k]).toBe("retryInQueue");
      expect(useAsyncState.getState().canAnswer(sessionId, "async-q")).toBe(false);
      reconcileAsyncSnapshot(sessionId, {
        ...base,
        inputs: [],
        items: [...base.items, makeItem("u-final", 3, { type: "user_message", text: "edited reply", origin: "client" }, asyncReplyExt("async-q"))],
      });
      expect(useAsyncState.getState().syncedReceipts[k]).toBe("answered");
      expect(useAsyncState.getState().questionDrafts[k]).toBeUndefined();
    } finally {
      runtime.stop();
    }
  });

  test("transport uncertainty keeps same input ID; idempotency_mismatch validates current receipt or stays unconfirmed", async () => {
    const k = asyncKey("s1", "q-unc");
    useAsyncState.getState().setReplyDraft("s1", "q-unc", "my reply");
    const ids: string[] = [];

    // Timeout / disconnect -> unconfirmed error, preserves draft, keeps same input ID (no bump).
    const timedOut = await submitAsyncReply({
      sessionId: "s1",
      itemId: "q-unc",
      text: "my reply",
      canSteer: true,
      canQueue: true,
      working: true,
      send: async ({ inputId }) => {
        ids.push(inputId);
        throw new CoveError("timed_out");
      },
    });
    expect(timedOut).toBe(false);
    expect(useAsyncState.getState().errors[k]).toBe("unconfirmed");
    expect(useAsyncState.getState().replyDrafts[k]).toBe("my reply");
    expect(useAsyncState.getState().nextInputId("s1", "q-unc")).toBe("async-reply:q-unc");

    // idempotency_mismatch with invalid/mismatched current -> stays unconfirmed, keeps draft, does NOT fake success.
    const badMismatch = new CoveError("idempotency_mismatch", {
      current: { input_id: "async-reply:other", state: "delivered", replayed: true, ext: asyncReplyExt("other") },
    });
    expect(existingAsyncReceipt(badMismatch, "async-reply:q-unc", "q-unc")).toBeUndefined();
    const mismatchRejected = await submitAsyncReply({
      sessionId: "s1",
      itemId: "q-unc",
      text: "my reply",
      canSteer: false,
      canQueue: true,
      working: false,
      send: async ({ inputId }) => {
        ids.push(inputId);
        throw badMismatch;
      },
    });
    expect(mismatchRejected).toBe(false);
    expect(useAsyncState.getState().errors[k]).toBe("unconfirmed");
    expect(useAsyncState.getState().replyDrafts[k]).toBe("my reply");
    expect(useAsyncState.getState().localReceipts[k]).toBeUndefined();

    // idempotency_mismatch with valid matching `current` (e.g. concurrent steer/prompt on another device) adopts queued receipt cleanly.
    const validMismatch = new CoveError("idempotency_mismatch", {
      current: { input_id: "async-reply:q-unc", state: "queued", replayed: true, ext: asyncReplyExt("q-unc") },
    });
    expect(existingAsyncReceipt(validMismatch, "async-reply:q-unc", "q-unc")?.state).toBe("queued");
    const adopted = await submitAsyncReply({
      sessionId: "s1",
      itemId: "q-unc",
      text: "my reply",
      canSteer: false,
      canQueue: true,
      working: true,
      send: async ({ inputId }) => {
        ids.push(inputId);
        throw validMismatch;
      },
    });
    expect(adopted).toBe(true);
    expect(useAsyncState.getState().localReceipts[k]).toBe("queued");
    expect(useAsyncState.getState().errors[k]).toBeUndefined();
    expect(ids).toEqual(["async-reply:q-unc", "async-reply:q-unc", "async-reply:q-unc"]);

    // idempotency_mismatch whose `current` is failed -> advances attempt ID so next retry succeeds with edited text.
    const kf = asyncKey("s1", "q-mf");
    useAsyncState.getState().setReplyDraft("s1", "q-mf", "edited");
    const failedMismatch = await submitAsyncReply({
      sessionId: "s1",
      itemId: "q-mf",
      text: "edited",
      canSteer: false,
      canQueue: true,
      working: false,
      send: async ({ inputId }) => {
        throw new CoveError("idempotency_mismatch", {
          current: { input_id: inputId, state: "failed", replayed: true, ext: asyncReplyExt("q-mf") },
        });
      },
    });
    expect(failedMismatch).toBe(false);
    expect(useAsyncState.getState().localReceipts[kf]).toBe("failed");
    expect(useAsyncState.getState().replyDrafts[kf]).toBe("edited");
    expect(useAsyncState.getState().nextInputId("s1", "q-mf")).toBe("async-retry:1:q-mf");
  });

  test("only an explicit retryable refusal resends an answer, even after falling back from steering", async () => {
    const itemId = "q-temp";
    const key = asyncKey("s1", itemId);
    const ids: string[] = [];
    let delivered = 0;
    const clock = new StepClock();
    useAsyncState.getState().setReplyDraft("s1", itemId, "keep");
    const ok = await submitAsyncReply({
      sessionId: "s1",
      itemId,
      text: "keep",
      canSteer: true,
      canQueue: true,
      working: true,
      retryClock: {
        now: clock.now,
        after: (ms, fn) => {
          const s = useAsyncState.getState();
          expect(s.submitting[key]).toBe(true);
          expect(s.replyDrafts[key]).toBe("keep");
          expect(s.errors[key]).toBeUndefined();
          expect(s.beginSubmit("s1", itemId)).toBe(false);
          clock.advance(ms);
          fn();
          return () => undefined;
        },
      },
      send: async ({ inputId, steer }) => {
        ids.push(inputId);
        if (steer) throw new CoveError("not_working");
        if (ids.length === 2) throw new CoveError("store_failed", {}, true);
        delivered++;
        return makeReceipt(inputId, "delivered", itemId);
      },
    });
    expect(ok).toBe(true);
    expect(ids).toEqual(Array(3).fill(asyncInputId(itemId)));
    expect(delivered).toBe(1);
    expect(useAsyncState.getState().replyDrafts[key]).toBeUndefined();
  });

  test("five minutes of explicit rejections keep the draft and last reason, other failures never retry", async () => {
    for (const [name, retryable] of [
      ["store_failed", true],
      ["forbidden", false],
      ["timed_out", true],
      ["connection_lost", true],
    ] as const) {
      const key = asyncKey("s1", name);
      useAsyncState.getState().setReplyDraft("s1", name, "keep");
      let ms = 0;
      let sent = 0;
      expect(
        await submitAsyncReply({
          sessionId: "s1",
          itemId: name,
          text: "keep",
          canSteer: false,
          canQueue: true,
          working: false,
          retryClock: {
            now: () => ms,
            after: (delay, fn) => {
              ms += delay;
              fn();
              return () => undefined;
            },
          },
          send: async () => {
            sent++;
            throw new CoveError(name, {}, retryable);
          },
        }),
      ).toBe(false);
      const s = useAsyncState.getState();
      expect(s.errors[key]).toBe(name === "store_failed" || name === "forbidden" ? name : "unconfirmed");
      expect(s.replyDrafts[key]).toBe("keep");
      expect(s.submitting[key]).toBeUndefined();
      if (name === "store_failed") {
        expect(ms).toBe(300_000);
        expect(sent).toBeGreaterThan(1);
      } else expect(sent).toBe(1);
    }
  });

  test("a receipt arriving on another client ends the retry", async () => {
    const itemId = "q-remote";
    const key = asyncKey("s1", itemId);
    let sent = 0;
    await submitAsyncReply({
      sessionId: "s1",
      itemId,
      text: "ok",
      canSteer: false,
      canQueue: true,
      working: false,
      retryClock: {
        now: () => 0,
        after: (_ms, fn) => {
          useAsyncState.getState().receiveReceipt("s1", itemId, makeReceipt(asyncInputId(itemId), "delivered", itemId));
          fn();
          return () => undefined;
        },
      },
      send: async () => {
        sent++;
        throw new CoveError("store_failed", {}, true);
      },
    });
    expect(sent).toBe(1);
    expect(useAsyncState.getState().errors[key]).toBeUndefined();
    expect(useAsyncState.getState().localReceipts[key]).toBe("answered");
  });

  test("two devices answering one asynchronous item use the same ABP input ID across steering and queuing", async () => {
    const ids: string[] = [];
    for (const sessionId of ["phone/session", "mac/session"]) {
      const ok = await submitAsyncReply({
        sessionId,
        itemId: "async-42",
        text: "yes",
        canSteer: true,
        canQueue: true,
        working: sessionId.startsWith("phone/"),
        send: async ({ inputId }) => {
          ids.push(inputId);
          return makeReceipt(inputId, "delivered", "async-42");
        },
      });
      expect(ok).toBe(true);
    }
    expect(ids).toEqual(["async-reply:async-42", "async-reply:async-42"]);
  });
});
