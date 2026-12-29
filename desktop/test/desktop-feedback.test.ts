import { describe, expect, test } from "bun:test";
import { SessionSchema, SessionSnapshotSchema } from "@agent-bridge/protocol";
import { uploadAttachments } from "../src/renderer/src/data/attachments-ops";
import { operationError, sendFailure } from "../src/renderer/src/data/messages";
import { promptBlockOf, timelineOf } from "../src/renderer/src/data/timeline";
import { phaseOf } from "../src/renderer/src/data/view";
import { readPreferences, resolveLanguage, resolveTheme, savePreferences } from "../src/renderer/src/settings/preferences";
import { makeT, STRINGS } from "../src/renderer/src/shared";

const AT = "2026-12-07T00:00:00.000Z";
const base = SessionSchema.parse({
  id: "test-session",
  agent: { id: "agent", support: "untested" },
  source: "terminal",
  state: { presence: "live", activity: "idle", since: AT, fresh: true },
  created_at: AT,
  updated_at: AT,
  last_activity_at: AT,
});

describe("desktop real-session feedback", () => {
  test("a read-only reason does not masquerade as a missing transcript; a permitted untested agent may still send", () => {
    const note = (...reasons: string[]) => {
      const block = promptBlockOf({ ...base, withheld: [{ capability: "session.prompt@1", reasons }] });
      return block && [operationError(makeT(STRINGS.en), block), operationError(makeT(STRINGS.zh), block)];
    };
    expect(note("external_session", "version_unknown")).toEqual(["Read-only. The agent version could not be identified.", "此对话为只读，无法识别 agent 版本"]);
    expect(note("untested_version")).toEqual(["Read-only. This agent version has not been tested.", "此对话为只读，当前 agent 版本尚未测试"]);
    expect(note("unsupported_version")).toEqual(["Read-only. This agent version is not supported.", "此对话为只读，当前 agent 版本不受支持"]);
    expect(note("future_reason")).toEqual(["Read-only conversation", "此对话为只读"]);
    expect(promptBlockOf({ ...base, capabilities: { "session.prompt@1": {} } })).toBeUndefined();
    expect(promptBlockOf(base)).toBe("read_only");
  });

  test("localizes delivery errors and omits raw RPC error names from fallback", () => {
    const key = (value: string) => value;
    const vars = { machine: "Mac mini", agent: "Codex" };
    expect(sendFailure(key, "delivery_unknown", vars)).toBe("sendFailure.unknown");
    expect(sendFailure(key, "send_failed", vars)).toBe("sendFailure.rejected");
    expect(operationError(key, "new_private_error")).toBe("errors.generic");
    expect(operationError(key, "pg_dump_failed")).toBe("errors.backup");
  });

  test("withdrawing a queued image keeps its uploaded reference in the same domain only", async () => {
    const part = { type: "image", ref: "ref:test", mime: "image/png", name: "attached.png" } as const;
    const item = { name: part.name, hubId: "here", part };
    const upload = () => Promise.reject(new Error("an already staged file must not be uploaded again"));
    expect(await uploadAttachments("here", [item], upload)).toEqual([part]);
    expect(await uploadAttachments("away", [item], upload)).toEqual([]);
  });

  test("only the failed or unknown input blocking this queue can release it, with its own rev", () => {
    const ctx = { hubId: "hub-1", deviceName: () => "Mac" };
    const snap = SessionSnapshotSchema.parse({
      session: { ...base, queue_paused: { reason: "send_failed", input_id: "failed" } },
      cursor: { epoch: 1, seq: 1 },
      has_more_before: false,
      turns: [],
      items: [],
      interactions: [],
      inputs: [
        { id: "old", rev: 8, kind: "prompt", state: "unknown", parts: [{ type: "text", text: "unconfirmed" }], error: { name: "timed_out", message: "No receipt" }, created_at: AT, updated_at: AT },
        {
          id: "failed",
          rev: 3,
          kind: "prompt",
          state: "failed",
          retryable: true,
          parts: [{ type: "attachment", ref: "doc", name: "test.pdf" }],
          error: { name: "attachment_unavailable", message: "Gone" },
          created_at: AT,
          updated_at: AT,
        },
      ],
    });
    const view = timelineOf(snap, ctx);
    expect(view.queuePaused).toEqual({ reason: "send_failed", input_id: "failed" });
    const turns = view.transcript.turns;
    expect(turns[0]?.unsent).toMatchObject({ canRetry: false, code: "delivery_unknown", detail: "timed_out\nNo receipt" });
    expect(turns[1]?.unsent).toMatchObject({ canRetry: true, revision: 3, code: "attachment_unavailable" });
    expect(turns[1]?.attachments?.[0]?.ref).toBe("doc");
    const paused = { ...snap, session: { ...base, queue_paused: { reason: "delivery_unknown" as const, input_id: "old" } } };
    expect(timelineOf(paused, ctx).transcript.turns.map((t) => t.unsent?.canRetry)).toEqual([true, false]);
    const hidden = timelineOf(paused, { ...ctx, inputActions: { old: { rev: 8, dismissed: true } } });
    expect(hidden.transcript.turns.map((t) => t.key)).toEqual(["input:failed"]);
    for (const reason of ["send_failed", "exited"] as const) {
      const mismatched = timelineOf({ ...snap, session: { ...base, queue_paused: { reason, input_id: "old" } } }, ctx);
      expect(mismatched.transcript.turns.map((t) => t.unsent?.canRetry)).toEqual([false, false]);
    }
    for (const inputId of ["failed", undefined]) {
      const mismatched = timelineOf({ ...snap, session: { ...base, queue_paused: { reason: "delivery_unknown", input_id: inputId } } }, ctx);
      expect(mismatched.transcript.turns.map((t) => t.unsent?.canRetry)).toEqual([false, false]);
    }
    const closed = timelineOf({ ...snap, inputs: snap.inputs.map((p) => ({ ...p, retryable: false })) }, ctx);
    expect(closed.transcript.turns.map((t) => t.key)).toEqual(["input:old"]);
    expect(closed.pendingInputs).toEqual([]);
    const notEditable = timelineOf(snap, { ...ctx, inputActions: { failed: { rev: 3, error: "input_not_editable" } } });
    expect(notEditable.transcript.turns[1]?.unsent?.canRetry).toBe(false);
  });

  test("projects sending and initial startup prompts into the conversation instead of the composer queue", () => {
    const ctx = { hubId: "hub-1", deviceName: () => "Mac" };
    const snap = SessionSnapshotSchema.parse({
      session: { ...base, state: { presence: "live", activity: "idle", since: AT, fresh: true } },
      cursor: { epoch: 1, seq: 1 },
      has_more_before: false,
      turns: [],
      items: [],
      interactions: [],
      inputs: [{ id: "inp-send", rev: 1, kind: "prompt", parts: [{ type: "text", text: "hello" }], state: "sending", created_at: AT, updated_at: AT }],
    });
    const sending = timelineOf(snap, ctx);
    expect(sending.pendingInputs).toEqual([]);
    expect(sending.transcript.turns.map((t) => ({ text: t.text, sending: t.sending }))).toEqual([{ text: "hello", sending: true }]);

    const unknown = timelineOf({ ...snap, inputs: snap.inputs.map((p) => ({ ...p, state: "unknown" })) }, ctx);
    expect(unknown.pendingInputs).toEqual([]);
    expect(unknown.transcript.turns.at(-1)).toMatchObject({ key: "input:inp-send", text: "hello", unsent: { id: "inp-send", code: "delivery_unknown" } });
    const queued = { ...snap, inputs: snap.inputs.map((p) => ({ ...p, state: "queued" as const, position: 1 })) };
    expect(timelineOf(queued, ctx).pendingInputs.map((p) => p.id)).toEqual(["inp-send"]);
    for (const action of [{ first: true }, { rev: 1, retrying: true }]) {
      const waiting = timelineOf(queued, { ...ctx, inputActions: { "inp-send": action } });
      expect(waiting.pendingInputs).toEqual([]);
      expect(waiting.transcript.turns.map((t) => t.text)).toEqual(["hello"]);
    }
    const starting = timelineOf(
      {
        ...snap,
        session: { ...base, state: { presence: "starting", activity: "idle", since: AT, fresh: true } },
        inputs: [{ id: "inp-boot", rev: 1, kind: "prompt", parts: [{ type: "text", text: "boot" }], state: "queued", position: 1, created_at: AT, updated_at: AT }],
      },
      ctx,
    );
    expect(starting.pendingInputs).toEqual([]);
    expect(starting.transcript.turns.map((t) => ({ text: t.text, sending: t.sending }))).toEqual([{ text: "boot", sending: true }]);

    const blocked = { ...base.state, activity: "working" as const, startup_blocked: true };
    const blockedView = timelineOf(
      {
        ...snap,
        session: { ...base, state: blocked },
        inputs: snap.inputs.map((p) => ({ ...p, state: "queued", position: 1 })),
      },
      ctx,
    );
    expect(phaseOf(blocked)).toBe("asking");
    expect(blockedView.transcript.startupBlocked).toBe(true);
    expect(blockedView.transcript.working).toBeUndefined();
    expect(blockedView.transcript.turns[0]?.unsent).toBeUndefined();
    expect(blockedView.transcript.turns[0]?.text).toBe("hello");
    expect(sending.transcript.startupBlocked).toBeUndefined();

    const working = timelineOf(
      {
        ...snap,
        session: { ...base, state: { presence: "live", activity: "working", since: AT, fresh: true } },
        turns: [{ id: "t1", pos: 1, initiator: { kind: "user" }, status: "running", started_at: AT }],
        items: [
          {
            id: "u1",
            turn: "t1",
            pos: 1,
            rev: 1,
            actor: { kind: "user" },
            source: { decoder: "test", decoder_version: "1", channel: "native" },
            final: true,
            body: { type: "user_message", text: "hello", input_id: "inp-send", origin: "client" },
            fallback: "hello",
            created_at: AT,
            updated_at: AT,
          },
        ],
        inputs: [
          { id: "inp-send", rev: 2, kind: "prompt", parts: [{ type: "text", text: "hello" }], state: "sending", created_at: AT, updated_at: AT },
          { id: "inp-q", rev: 1, kind: "prompt", parts: [{ type: "text", text: "next" }], state: "queued", position: 1, created_at: AT, updated_at: AT },
        ],
      },
      ctx,
    );
    expect(working.transcript.turns.filter((t) => t.sending)).toEqual([]);
    expect(working.pendingInputs.map((i) => i.id)).toEqual(["inp-q"]);
  });

  test("a message written into the agent's queue stands there from the start", () => {
    const later = "2026-12-20T00:00:05.000Z";
    const input = { id: "next", rev: 1, kind: "prompt" as const, parts: [{ type: "text" as const, text: "next" }], state: "sending" as const, created_at: later, updated_at: later };
    const view = (inputs: readonly object[]) =>
      timelineOf(
        SessionSnapshotSchema.parse({
          session: { ...base, state: { presence: "live", activity: "working", since: AT, fresh: true } },
          cursor: { epoch: 1, seq: 1 },
          has_more_before: false,
          turns: [{ id: "t1", pos: 1, initiator: { kind: "user" }, status: "running", started_at: AT }],
          items: [],
          interactions: [],
          inputs,
        }),
        { hubId: "hub-1", deviceName: () => "Mac" },
      );
    const shown = (inputs: readonly object[]) => {
      const { transcript, pendingInputs } = view(inputs);
      return { sending: transcript.turns.filter((t) => t.sending).map((t) => t.text), queued: pendingInputs.map((i) => i.id) };
    };
    expect(shown([input, { ...input, id: "first", state: "queued", native: true, position: 1 }])).toEqual({ sending: [], queued: ["first", "next"] });
    // Taken out of the queue, or the one that began the running turn: on its way into the conversation.
    expect(shown([{ ...input, native: true }])).toEqual({ sending: ["next"], queued: [] });
    expect(shown([{ ...input, created_at: AT }])).toEqual({ sending: ["next"], queued: [] });
  });
});

describe("desktop window preferences", () => {
  test("appearance and language round-trip and unknown preferences follow the system", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    expect(readPreferences(storage)).toEqual({ appearance: "system", language: "system" });
    savePreferences(storage, { appearance: "light", language: "zh" });
    expect(readPreferences(storage)).toEqual({ appearance: "light", language: "zh" });
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveLanguage("system", "zh-CN")).toBe("zh");
    expect(resolveLanguage("system", "en-US")).toBe("en");
  });
});
