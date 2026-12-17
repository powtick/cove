import { describe, expect, test } from "bun:test";
import type { Turn as AbpTurn, Item, SessionSnapshot } from "@agent-bridge/protocol";
import type { CoveSession } from "@cove/backend/ops";
import { SessionWork } from "@design/fixtures/background.js";
import backgroundSamples from "@design/fixtures/background.json";
import type { SampleWork } from "../src/renderer/src/background/state";
import { backgroundTranscript, thread } from "../src/renderer/src/background/transcript";
import type { Turn } from "../src/renderer/src/conversation";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { SessionFeed } from "../src/renderer/src/data/feed";
import { startHubData } from "../src/renderer/src/data/hub";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { summaryTailError } from "../src/renderer/src/data/timeline-error";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const IDLE = "0190a8f0-0000-7000-8000-000000000204";
const QUOTA_MESSAGE = "You've hit your limit · resets 5pm (UTC)";
const SOURCE = { decoder: "claude-code", decoder_version: "1.3.9", channel: "transcript" } as const;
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
      state: {
        ...snap.session.state,
        presence: "live",
        activity: "idle",
        startup_blocked: undefined,
        error: undefined,
        background: undefined,
        subagents: undefined,
      },
    },
    interactions: [],
    inputs: [],
    turns: [],
    items: [],
  };
}

function userItem(id: string, turn: string, pos: number, text: string, at: string, extra?: Partial<Item>): Item {
  return {
    id,
    turn,
    pos,
    rev: 1,
    actor: { kind: "user" },
    created_at: at,
    final: true,
    fallback: text,
    body: { type: "user_message", text, origin: "client" },
    source: SOURCE,
    ...extra,
  };
}

function errorItem(id: string, turn: string, pos: number, name: string, message: string, at: string, extra?: Partial<Item>): Item {
  return {
    id,
    turn,
    pos,
    rev: 1,
    actor: { kind: "system" },
    created_at: at,
    final: true,
    fallback: message,
    body: { type: "error", name, message },
    source: SOURCE,
    ...extra,
  };
}

function agentItem(id: string, turn: string, pos: number, text: string, at: string): Item {
  return {
    id,
    turn,
    pos,
    rev: 1,
    actor: { kind: "agent" },
    created_at: at,
    final: true,
    fallback: text,
    body: { type: "agent_message", text, phase: "final" },
    source: SOURCE,
  };
}

function turnOf(id: string, pos: number, status: AbpTurn["status"], at: string, error?: AbpTurn["error"]): AbpTurn {
  return {
    id,
    pos,
    initiator: { kind: "user" },
    status,
    started_at: at,
    ...(status === "running" ? {} : { ended_at: at }),
    ...(error ? { error } : {}),
  };
}

function inlineErrors(turns: readonly Turn[]) {
  return turns.flatMap((turn) => (turn.reply ?? []).flatMap((b) => ("error" in b ? [b.error] : [])));
}

describe("session error cards sit inside their turn and dedupe the tail fallback (states.md §1)", () => {
  test("failed turn with the same state.error renders inline and hides the tail card", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    const snap: SessionSnapshot = {
      ...base,
      session: { ...base.session, state: { ...base.session.state, activity: "idle", error: { name: "usage_limit", message: QUOTA_MESSAGE } } },
      turns: [turnOf("t-1", 1, "failed", ts, { name: "usage_limit", message: QUOTA_MESSAGE })],
      items: [userItem("u-1", "t-1", 1, "check status", ts), errorItem("err-1", "t-1", 2, "usage_limit", QUOTA_MESSAGE, ts)],
    };

    const { transcript } = timelineOf(snap, ctx);
    expect(inlineErrors(transcript.turns)).toEqual([{ code: "usage_limit", detail: [QUOTA_MESSAGE] }]);
    expect(transcript.error).toBeUndefined();
  });

  test("inline error items keep their timeline order among reply blocks and stay outside steps", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    const snap: SessionSnapshot = {
      ...base,
      turns: [turnOf("t-1", 1, "completed", ts)],
      items: [
        userItem("u-1", "t-1", 1, "check", ts),
        {
          id: "tool-1",
          turn: "t-1",
          pos: 2,
          rev: 1,
          actor: { kind: "tool" },
          created_at: ts,
          final: true,
          fallback: "Read a.ts",
          body: { type: "tool_call", call_id: "c1", name: "Read", title: "Read a.ts", kind: "read", status: "completed", input: { file_path: "a.ts" } },
          source: SOURCE,
        },
        agentItem("a-1", "t-1", 3, "First part.", ts),
        errorItem("err-1", "t-1", 4, "api_error", "transient 502", ts),
        agentItem("a-2", "t-1", 5, "Recovered.", ts),
      ],
    };

    const turn = timelineOf(snap, ctx).transcript.turns[0];
    expect(turn?.steps?.map((s) => s.tool)).toEqual(["read"]);
    expect(turn?.reply).toEqual([{ md: "First part." }, { error: { code: "api_error", detail: ["transient 502"] } }, { md: "Recovered." }]);
  });

  test("running turn with state.error shows the tail card", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    const snap: SessionSnapshot = {
      ...base,
      session: { ...base.session, state: { ...base.session.state, activity: "working", error: { name: "api_error", message: QUOTA_MESSAGE } } },
      turns: [turnOf("t-1", 1, "running", ts)],
      items: [userItem("u-1", "t-1", 1, "check status", ts)],
    };

    const { transcript } = timelineOf(snap, ctx);
    expect(inlineErrors(transcript.turns)).toEqual([]);
    expect(transcript.error).toEqual({ code: "api_error", detail: [QUOTA_MESSAGE] });
  });

  test("retry after state.error clears keeps the earlier turn's error card and hides the tail card", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    const snap: SessionSnapshot = {
      ...base,
      session: { ...base.session, state: { ...base.session.state, activity: "working", error: undefined } },
      turns: [turnOf("t-1", 1, "failed", ts, { name: "usage_limit", message: QUOTA_MESSAGE }), turnOf("t-2", 2, "running", ts)],
      items: [userItem("u-1", "t-1", 1, "first try", ts), errorItem("err-1", "t-1", 2, "usage_limit", QUOTA_MESSAGE, ts), userItem("u-2", "t-2", 3, "retry", ts)],
    };

    const { transcript } = timelineOf(snap, ctx);
    expect(transcript.error).toBeUndefined();
    expect(transcript.turns).toHaveLength(2);
    expect(inlineErrors(transcript.turns.slice(0, 1))).toEqual([{ code: "usage_limit", detail: [QUOTA_MESSAGE] }]);
    expect(inlineErrors(transcript.turns.slice(1))).toEqual([]);
  });

  test("running turn with matching inline error hides the tail card (single running turn and running retry)", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    const singleRunning: SessionSnapshot = {
      ...base,
      session: { ...base.session, state: { ...base.session.state, activity: "working", error: { name: "usage_limit", message: QUOTA_MESSAGE } } },
      turns: [turnOf("t-1", 1, "running", ts)],
      items: [userItem("u-1", "t-1", 1, "check status", ts), errorItem("err-1", "t-1", 2, "usage_limit", QUOTA_MESSAGE, ts)],
    };
    const single = timelineOf(singleRunning, ctx).transcript;
    expect(inlineErrors(single.turns)).toEqual([{ code: "usage_limit", detail: [QUOTA_MESSAGE] }]);
    expect(single.error).toBeUndefined();

    const retryRunning: SessionSnapshot = {
      ...singleRunning,
      turns: [turnOf("t-1", 1, "failed", ts, { name: "api_error", message: "earlier error" }), turnOf("t-2", 2, "running", ts)],
      items: [
        userItem("u-1", "t-1", 1, "first", ts),
        errorItem("err-1", "t-1", 2, "api_error", "earlier error", ts),
        userItem("u-2", "t-2", 3, "retry", ts),
        errorItem("err-2", "t-2", 4, "usage_limit", QUOTA_MESSAGE, ts),
      ],
    };
    const retry = timelineOf(retryRunning, ctx).transcript;
    expect(inlineErrors(retry.turns.slice(1))).toEqual([{ code: "usage_limit", detail: [QUOTA_MESSAGE] }]);
    expect(retry.error).toBeUndefined();
  });

  test("completed turn with the same inline error hides the tail card", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    const snap: SessionSnapshot = {
      ...base,
      session: { ...base.session, state: { ...base.session.state, activity: "idle", error: { name: "usage_limit", message: QUOTA_MESSAGE } } },
      turns: [turnOf("t-1", 1, "completed", ts)],
      items: [userItem("u-1", "t-1", 1, "check status", ts), errorItem("err-1", "t-1", 2, "usage_limit", QUOTA_MESSAGE, ts)],
    };
    const { transcript } = timelineOf(snap, ctx);
    expect(inlineErrors(transcript.turns)).toEqual([{ code: "usage_limit", detail: [QUOTA_MESSAGE] }]);
    expect(transcript.error).toBeUndefined();
  });

  test("retry starting before state.error clears still hides the tail card whenever any loaded turn shows the same error", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    const snap: SessionSnapshot = {
      ...base,
      session: { ...base.session, state: { ...base.session.state, activity: "idle", error: { name: "usage_limit", message: QUOTA_MESSAGE } } },
      turns: [turnOf("t-1", 1, "failed", ts, { name: "usage_limit", message: QUOTA_MESSAGE }), turnOf("t-2", 2, "running", ts)],
      items: [userItem("u-1", "t-1", 1, "first try", ts), errorItem("err-1", "t-1", 2, "usage_limit", QUOTA_MESSAGE, ts), userItem("u-2", "t-2", 3, "retry", ts)],
    };

    const intermediate = timelineOf(snap, ctx).transcript;
    expect(inlineErrors(intermediate.turns)).toEqual([{ code: "usage_limit", detail: [QUOTA_MESSAGE] }]);
    expect(intermediate.error).toBeUndefined();

    // Even before the retry turn's first item arrives, turn_started alone does not re-show the tail card.
    const beforeItem = timelineOf({ ...snap, items: snap.items.slice(0, 2) }, ctx).transcript;
    expect(beforeItem.error).toBeUndefined();

    // Even if the running retry turn has a different error item, the earlier loaded turn still shows state.error -> no tail card.
    const withRunningError = timelineOf({ ...snap, items: [...snap.items, errorItem("err-2", "t-2", 4, "api_error", "transient 502", ts)] }, ctx).transcript;
    expect(withRunningError.error).toBeUndefined();

    // If no loaded turn shows state.error, keep the tail card.
    const withDifferentPrevious = timelineOf({ ...snap, items: [snap.items[0]!, errorItem("err-1", "t-1", 2, "api_error", "earlier error", ts), snap.items[2]!] }, ctx).transcript;
    expect(withDifferentPrevious.error).toEqual({ code: "usage_limit", detail: [QUOTA_MESSAGE] });
  });

  test("state.error without loaded turns shows the tail card", async () => {
    const base = await baseSnapshot();
    const snap: SessionSnapshot = {
      ...base,
      session: { ...base.session, state: { ...base.session.state, activity: "idle", error: { name: "usage_limit", message: QUOTA_MESSAGE } } },
      turns: [],
      items: [],
    };

    const { transcript } = timelineOf(snap, ctx);
    expect(transcript.turns).toEqual([]);
    expect(transcript.error).toEqual({ code: "usage_limit", detail: [QUOTA_MESSAGE] });
  });

  test("failed turn without a matching inline error keeps the tail card", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    const exitMessage = "the agent exited";
    const snap: SessionSnapshot = {
      ...base,
      session: { ...base.session, state: { ...base.session.state, activity: "idle", error: { name: "agent_exited", message: exitMessage } } },
      turns: [turnOf("t-1", 1, "failed", ts, { name: "agent_exited", message: exitMessage })],
      items: [userItem("u-1", "t-1", 1, "run", ts)],
    };

    const noInline = timelineOf(snap, ctx).transcript;
    expect(inlineErrors(noInline.turns)).toEqual([]);
    expect(noInline.error).toEqual({ code: "agent_exited", detail: [exitMessage] });

    const differentInline = timelineOf({ ...snap, items: [...snap.items, errorItem("err-1", "t-1", 2, "api_error", "transient 502", ts)] }, ctx).transcript;
    expect(inlineErrors(differentInline.turns)).toEqual([{ code: "api_error", detail: ["transient 502"] }]);
    expect(differentInline.error).toEqual({ code: "agent_exited", detail: [exitMessage] });
  });

  test("an earlier failed turn showing the same error hides the tail card even after a later completed turn", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    const repeatedMessage = "The API request failed.";
    const snap: SessionSnapshot = {
      ...base,
      session: { ...base.session, state: { ...base.session.state, activity: "idle", error: { name: "api_error", message: repeatedMessage } } },
      turns: [turnOf("t-1", 1, "failed", ts, { name: "api_error", message: repeatedMessage }), turnOf("t-2", 2, "completed", ts)],
      items: [userItem("u-1", "t-1", 1, "first", ts), errorItem("err-1", "t-1", 2, "api_error", repeatedMessage, ts), userItem("u-2", "t-2", 3, "second", ts)],
    };

    const { transcript } = timelineOf(snap, ctx);
    expect(inlineErrors(transcript.turns.slice(0, 1))).toEqual([{ code: "api_error", detail: [repeatedMessage] }]);
    expect(transcript.error).toBeUndefined();
  });

  test("pending local prompt while the last failed turn shows the same error still hides the tail card", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    const snap: SessionSnapshot = {
      ...base,
      session: { ...base.session, state: { ...base.session.state, activity: "idle", error: { name: "usage_limit", message: QUOTA_MESSAGE } } },
      turns: [turnOf("t-1", 1, "failed", ts, { name: "usage_limit", message: QUOTA_MESSAGE })],
      items: [userItem("u-1", "t-1", 1, "first", ts), errorItem("err-1", "t-1", 2, "usage_limit", QUOTA_MESSAGE, ts)],
      inputs: [{ id: "inp-retry", kind: "prompt", state: "sending", parts: [{ type: "text", text: "try again" }], rev: 1, created_at: ts, updated_at: ts }],
    };

    const { transcript } = timelineOf(snap, ctx);
    expect(transcript.turns).toHaveLength(2);
    expect(transcript.turns[1]?.sending).toBe(true);
    expect(inlineErrors(transcript.turns.slice(0, 1))).toEqual([{ code: "usage_limit", detail: [QUOTA_MESSAGE] }]);
    expect(transcript.error).toBeUndefined();
  });

  test("waiting or archived sessions hide the tail card while archived turns keep inline error cards", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    const waitingSnap: SessionSnapshot = {
      ...base,
      session: { ...base.session, state: { ...base.session.state, activity: "waiting", error: { name: "usage_limit", message: QUOTA_MESSAGE } } },
      turns: [],
      items: [],
    };
    expect(timelineOf(waitingSnap, ctx).transcript.error).toBeUndefined();

    const archivedSnap: SessionSnapshot = {
      ...base,
      session: { ...base.session, archived_at: ts, state: { ...base.session.state, activity: "idle", error: { name: "usage_limit", message: QUOTA_MESSAGE } } },
      turns: [turnOf("t-1", 1, "failed", ts, { name: "usage_limit", message: QUOTA_MESSAGE })],
      items: [userItem("u-1", "t-1", 1, "first", ts), errorItem("err-1", "t-1", 2, "usage_limit", QUOTA_MESSAGE, ts)],
    };
    const archived = timelineOf(archivedSnap, ctx).transcript;
    expect(archived.error).toBeUndefined();
    expect(inlineErrors(archived.turns)).toEqual([{ code: "usage_limit", detail: [QUOTA_MESSAGE] }]);
  });

  test("hidden or subagent error items do not suppress the main session tail error", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    const hiddenSnap: SessionSnapshot = {
      ...base,
      session: { ...base.session, state: { ...base.session.state, activity: "idle", error: { name: "usage_limit", message: QUOTA_MESSAGE } } },
      turns: [turnOf("t-1", 1, "failed", ts)],
      items: [userItem("u-1", "t-1", 1, "first", ts), errorItem("err-1", "t-1", 2, "usage_limit", QUOTA_MESSAGE, ts, { hidden: true })],
    };
    expect(timelineOf(hiddenSnap, ctx).transcript.error).toEqual({ code: "usage_limit", detail: [QUOTA_MESSAGE] });

    const subagentSnap: SessionSnapshot = {
      ...hiddenSnap,
      items: [userItem("u-1", "t-1", 1, "first", ts), errorItem("err-1", "t-1", 2, "usage_limit", QUOTA_MESSAGE, ts, { parent: "call-1", actor: { kind: "subagent", id: "sub-1" } })],
    };
    expect(timelineOf(subagentSnap, ctx).transcript.error).toEqual({ code: "usage_limit", detail: [QUOTA_MESSAGE] });
  });

  test("backgroundTranscript and subagent thread project inline error items and dedupe the tail fallback", () => {
    const data = structuredClone(backgroundSamples.claude) as Record<string, unknown>;
    const ts = "2026-12-05T10:25:00Z";
    const work = new SessionWork(data, "Agent") as SampleWork;
    const agent = work.byId.get("done");
    if (!agent?.launch) throw new Error("missing sample agent");

    // 1. Subagent thread renders its own inline error item in place.
    const subError = errorItem("sub-err-1", agent.launch.turn, 999, "api_error", "subagent failed", ts, { parent: agent.launch.id, actor: { kind: "subagent", id: agent.id } });
    work.items = [...work.items, subError];
    expect(inlineErrors(thread(work, agent))).toEqual([{ code: "api_error", detail: ["subagent failed"] }]);

    // 2. Main background transcript: failed turn with matching state.error hides tail card.
    work.interactions = [];
    work.state = { ...work.state, activity: "idle", error: { name: "usage_limit", message: QUOTA_MESSAGE } };
    work.sample.turns = [turnOf("t-bg-1", 1, "failed", ts, { name: "usage_limit", message: QUOTA_MESSAGE })];
    work.items = [userItem("u-bg-1", "t-bg-1", 1, "try", ts), errorItem("e-bg-1", "t-bg-1", 2, "usage_limit", QUOTA_MESSAGE, ts)];
    const failed = backgroundTranscript(work);
    expect(inlineErrors(failed.turns)).toEqual([{ code: "usage_limit", detail: [QUOTA_MESSAGE] }]);
    expect(failed.error).toBeUndefined();

    // 3. Summary-only / no turns: tail fallback appears.
    work.sample.turns = [];
    work.items = [];
    const fallback = backgroundTranscript(work);
    expect(fallback.turns).toEqual([]);
    expect(fallback.error).toEqual({ code: "usage_limit", detail: [QUOTA_MESSAGE] });
  });

  test("summaryTailError shows the fallback tail error before subscribe and hides it when waiting or archived", async () => {
    const wire = new MockWire();
    const runtime = startHubData({ bridge: new MockBridge(wire, domainInfo()), clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
    await runtime.refresh();
    await wire.settle();
    const row = runtime.store.getState().domains[HUB_ID]?.data.sessions["0190a8f0-0000-7000-8000-000000000206"];
    if (!row) throw new Error("missing seeded error session");
    const baseRow: CoveSession = {
      ...row,
      archived_at: undefined,
      background: undefined,
      summary: {
        ...row.summary,
        pending_interactions: 0,
        state: { ...row.summary.state, activity: "idle", startup_blocked: undefined, error: { name: "usage_limit", message: QUOTA_MESSAGE } },
      },
    };
    expect(summaryTailError(baseRow)).toEqual({ code: "usage_limit", detail: [QUOTA_MESSAGE] });
    expect(summaryTailError({ ...baseRow, summary: { ...baseRow.summary, state: { ...baseRow.summary.state, activity: "waiting" } } })).toBeUndefined();
    expect(summaryTailError({ ...baseRow, summary: { ...baseRow.summary, pending_interactions: 1 } })).toBeUndefined();
    expect(summaryTailError({ ...baseRow, background: { count: 1, status: "waiting" } })).toBeUndefined();
    expect(summaryTailError({ ...baseRow, archived_at: baseRow.opened_at })).toBeUndefined();
  });

  test("empty error message still projects code in details and dedupes by error name", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    const summaryOnly: SessionSnapshot = {
      ...base,
      session: { ...base.session, state: { ...base.session.state, activity: "idle", error: { name: "launch_failed", message: "" } } },
    };
    expect(timelineOf(summaryOnly, ctx).transcript.error).toEqual({ code: "launch_failed", detail: [] });

    const matched: SessionSnapshot = {
      ...summaryOnly,
      turns: [turnOf("t-1", 1, "failed", ts)],
      items: [userItem("u-1", "t-1", 1, "start", ts), errorItem("err-1", "t-1", 2, "launch_failed", "", ts)],
    };
    expect(inlineErrors(timelineOf(matched, ctx).transcript.turns)).toEqual([{ code: "launch_failed", detail: [] }]);
    expect(timelineOf(matched, ctx).transcript.error).toBeUndefined();
  });

  test("SessionFeed shows summary fallback before subscribe, inline card after subscribe, and keeps the history card after retry", async () => {
    const errorSession = "0190a8f0-0000-7000-8000-000000000206";
    const wire = new MockWire();
    const runtime = startHubData({ bridge: new MockBridge(wire, domainInfo()), clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
    const feed = new SessionFeed(runtime);
    runtime.onEngine((hubId, output) => feed.onEngine(hubId, output));
    await runtime.refresh();
    await wire.settle();

    // Before subscribe, only the session summary is known -> fallback tail error card.
    const summaryRow = runtime.store.getState().domains[HUB_ID]?.data.sessions[errorSession];
    expect(summaryTailError(summaryRow)).toEqual({ code: "auth", detail: ["Sign-in expired on Mac mini"] });

    // After subscribe, the failed turn carries the inline error card and the tail card hides.
    feed.open(HUB_ID, errorSession);
    await wire.settle();
    const subscribed = feed.store.getState().snapshot;
    if (!subscribed) throw new Error("missing subscribed snapshot");
    const afterOpen = timelineOf(subscribed, ctx).transcript;
    expect(afterOpen.error).toBeUndefined();
    expect(inlineErrors(afterOpen.turns)).toEqual([{ code: "auth", detail: ["Sign-in expired on Mac mini"] }]);

    // After sending a retry prompt, the earlier failed turn keeps its inline error card and no tail card appears.
    const link = runtime.link(HUB_ID);
    if (!link) throw new Error("missing link");
    const sent = link.command({
      method: "session/prompt",
      params: { session: errorSession, input_id: "0190a8f0-0000-7000-8000-000000000901", parts: [{ type: "text", text: "retry after sign-in" }] },
    });
    await wire.settle();
    await sent;
    const retried = feed.store.getState().snapshot;
    if (!retried) throw new Error("missing retried snapshot");
    const afterRetry = timelineOf(retried, ctx).transcript;
    expect(afterRetry.turns).toHaveLength(2);
    expect(inlineErrors(afterRetry.turns.slice(0, 1))).toEqual([{ code: "auth", detail: ["Sign-in expired on Mac mini"] }]);
    expect(inlineErrors(afterRetry.turns.slice(1))).toEqual([]);
    expect(afterRetry.error).toBeUndefined();
  });

  test("slash command turns (/compact, /clear, /goal) keep their inline error card, hide the tail card, and preserve history after state.error clears", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    for (const [prompt, command] of [
      ["/compact", "compact"],
      ["/clear", "clear"],
      ["/goal test", "goal"],
    ] as const) {
      const failed: SessionSnapshot = {
        ...base,
        session: { ...base.session, state: { ...base.session.state, activity: "idle", error: { name: "usage_limit", message: QUOTA_MESSAGE } } },
        turns: [turnOf("t-1", 1, "failed", ts, { name: "usage_limit", message: QUOTA_MESSAGE })],
        items: [userItem("u-1", "t-1", 1, prompt, ts), errorItem("err-1", "t-1", 2, "usage_limit", QUOTA_MESSAGE, ts)],
      };
      const during = timelineOf(failed, ctx).transcript;
      expect(during.turns[0]?.command).toBe(command);
      expect(inlineErrors(during.turns)).toEqual([{ code: "usage_limit", detail: [QUOTA_MESSAGE] }]);
      expect(during.error).toBeUndefined();

      const afterNext: SessionSnapshot = {
        ...failed,
        session: { ...base.session, state: { ...base.session.state, activity: "working", error: undefined } },
        turns: [...failed.turns, turnOf("t-2", 2, "running", ts)],
        items: [...failed.items, userItem("u-2", "t-2", 3, "follow up", ts)],
      };
      const history = timelineOf(afterNext, ctx).transcript;
      expect(history.turns).toHaveLength(2);
      expect(history.turns[0]?.command).toBe(command);
      expect(inlineErrors(history.turns.slice(0, 1))).toEqual([{ code: "usage_limit", detail: [QUOTA_MESSAGE] }]);
      expect(inlineErrors(history.turns.slice(1))).toEqual([]);
      expect(history.error).toBeUndefined();
    }
  });

  test("terminal failed turn without inline error item or matching tail card exposes turnFailed outside the fold (even without error text)", async () => {
    const base = await baseSnapshot();
    const ts = base.session.created_at;
    const snap: SessionSnapshot = {
      ...base,
      session: { ...base.session, state: { ...base.session.state, activity: "idle", error: undefined } },
      turns: [turnOf("t-1", 1, "failed", ts), turnOf("t-2", 2, "failed", ts, { name: "provider_error", message: "Upstream returned 503" })],
      items: [userItem("u-1", "t-1", 1, "first", ts), userItem("u-2", "t-2", 2, "second", ts)],
    };
    const { transcript } = timelineOf(snap, ctx);
    expect(transcript.error).toBeUndefined();
    expect(transcript.turns[0]?.turnFailed).toEqual({ code: "", detail: [] });
    expect(transcript.turns[1]?.turnFailed).toEqual({ code: "provider_error", detail: ["Upstream returned 503"] });
  });
});
