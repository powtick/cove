import { beforeEach, describe, expect, test } from "bun:test";
import type { Ext, Item, SessionSnapshot } from "@agent-bridge/protocol";
import { asyncKey, asyncReplyExt, formatAsyncAnswer, submitAsyncReply, useAsyncState } from "../src/renderer/src/data/async-replies";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { SessionFeed } from "../src/renderer/src/data/feed";
import { startHubData } from "../src/renderer/src/data/hub";
import { CoveError } from "../src/renderer/src/data/link";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const IDLE = "0190a8f0-0000-7000-8000-000000000204";
const SOURCE = { decoder: "codex", decoder_version: "1.1.9", channel: "transcript" } as const;
const ctx = { hubId: HUB_ID, deviceName: () => "" };

async function baseSnapshot(): Promise<SessionSnapshot> {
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
    ...snap,
    session: {
      ...snap.session,
      archived_at: undefined,
      state: { ...snap.session.state, presence: "live", activity: "working", turn: "t-1", error: undefined, startup_blocked: undefined },
    },
    interactions: [],
    inputs: [],
    turns: [{ id: "t-1", pos: 1, initiator: { kind: "user" }, status: "running", started_at: snap.session.created_at }],
    items: [
      {
        id: "u-1",
        turn: "t-1",
        pos: 1,
        rev: 1,
        actor: { kind: "user" },
        created_at: snap.session.created_at,
        final: true,
        fallback: "run tests",
        body: { type: "user_message", text: "run tests", origin: "client" },
        source: SOURCE,
      },
    ],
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

describe("Codex delivery=async messages and non-blocking async questions", () => {
  beforeEach(() => {
    useAsyncState.getState().resetForTests();
  });

  test("delivery=async with phase=final stays outside process fold, never creates a blocking card, and never ends the turn", async () => {
    const base = await baseSnapshot();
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
  });

  test("cross-client PendingInput and delivered user_message settle async questions without duplicate prompts", async () => {
    const base = await baseSnapshot();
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
      inputs: [
        {
          id: "inp-1",
          rev: 1,
          kind: "prompt",
          parts: [{ type: "text", text: "Yes" }],
          state: "queued",
          position: 1,
          created_at: base.session.created_at,
          updated_at: base.session.created_at,
          ext: asyncReplyExt("async-q"),
        },
      ],
    };
    const queuedView = timelineOf(queuedSnap, ctx).transcript;
    expect(queuedView.asyncQuestions).toBeUndefined();
    const qEntry = queuedView.turns[0]?.entries?.find((e) => e.kind === "reply" && e.id === "async-q");
    expect(qEntry?.kind === "reply" ? qEntry.async?.replyState : undefined).toBe("queued");

    // Failed PendingInput does NOT mark answered so user can retry.
    const failedSnap: SessionSnapshot = {
      ...queuedSnap,
      inputs: [{ ...queuedSnap.inputs[0]!, state: "failed" }],
    };
    expect(timelineOf(failedSnap, ctx).transcript.asyncQuestions?.map((q) => q.itemId)).toEqual(["async-q"]);

    // Delivered user_message settles it permanently across reopen.
    const answeredSnap: SessionSnapshot = {
      ...base,
      items: [...base.items, qItem, makeItem("u-ans", 3, { type: "user_message", text: "Yes", origin: "client", delivery: "steer" }, asyncReplyExt("async-q"))],
    };
    const answeredView = timelineOf(answeredSnap, ctx).transcript;
    expect(answeredView.asyncQuestions).toBeUndefined();
    const ansEntry = answeredView.turns[0]?.entries?.find((e) => e.kind === "reply" && e.id === "async-q");
    expect(ansEntry?.kind === "reply" ? ansEntry.async?.replyState : undefined).toBe("answered");
  });

  test("non-blocking submit steers when working+capable, falls back to prompt, blocks duplicate sends, and preserves draft on error", async () => {
    const calls: { steer: boolean; text: string; ext: Ext }[] = [];
    // Multi-question answer formatting.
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

    // Draft survives Later fold & error failure.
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
    const k = asyncKey("s1", "q1");
    expect(useAsyncState.getState().errors[k]).toBe("internal");
    expect(useAsyncState.getState().questionDrafts[k]?.answers[0]).toEqual({ selected: 0, text: "note" });
    expect(useAsyncState.getState().localReceipts[k]).toBeUndefined();

    // Steer returns not_working -> falls back cleanly to session/prompt and reports queued receipt.
    const ok = await submitAsyncReply({
      sessionId: "s1",
      itemId: "q1",
      text: "A — note",
      canSteer: true,
      canQueue: true,
      working: true,
      send: async ({ steer, parts, ext }) => {
        calls.push({ steer, text: parts[0].text, ext });
        if (steer) throw new CoveError("not_working");
        return { state: "queued" };
      },
    });
    expect(ok).toBe(true);
    expect(calls).toEqual([
      { steer: true, text: "A — note", ext: asyncReplyExt("q1") },
      { steer: false, text: "A — note", ext: asyncReplyExt("q1") },
    ]);
    expect(useAsyncState.getState().localReceipts[k]).toBe("queued");
    expect(useAsyncState.getState().questionDrafts[k]).toBeUndefined();
    expect(useAsyncState.getState().beginSubmit("s1", "q1")).toBe(false);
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
          return { state: "delivered" };
        },
      });
      expect(ok).toBe(true);
    }
    expect(ids).toEqual(["async-reply:async-42", "async-reply:async-42"]);
  });
});
