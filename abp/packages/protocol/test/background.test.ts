import { describe, expect, test } from "bun:test";

import {
  AbpErrorCode,
  BackgroundStateSchema,
  CAPABILITY_PARAMS,
  CommandSchema,
  errorCodeOf,
  InteractionSchema,
  ItemSchema,
  knownItemBody,
  MAX_ENDED_TASKS,
  METHODS,
  SessionStateSchema,
  TOOL_KINDS,
  TurnSchema,
} from "../src/index.js";

const at = "2026-12-01T12:00:00Z";
const state = { presence: "live", activity: "idle", since: at, fresh: true };
const source = { decoder: "example/terminal", decoder_version: "1", channel: "transcript" };
const shell = { id: "j", kind: "shell", label: "test" };
const ended = { ...shell, status: "failed", started_at: at, ended_at: at, duration_ms: 0, exit_code: 2, last_line: "failed", incomplete: true };

describe("session state without loaded history", () => {
  test("active and ended entries keep their native facts, including separate monitor and schedule details", () => {
    const tasks = [
      { id: "c", kind: "shell", status: "running", command: "test", description: "Run tests", tool_call: "item", parent: "inner", stoppable: true },
      { id: "m", kind: "monitor", events: 1, last_event_at: at, last_event_text: "changed", expires_at: at },
      { id: "s", kind: "schedule", mode: "once", next_fire_at: at, prompt: "check" },
      { id: "r", kind: "schedule", mode: "cron", cron: "*/5 * * * *", prompt: "repeat" },
      { id: "outer", kind: "subagent" },
    ];
    const subagents = [
      { id: "outer", name: "review", status: "running", type: "worker", started_at: at, last_activity_at: at, current_step: "read", depth: 1 },
      { id: "inner", name: "review", status: "completed", parent: "outer", depth: 2, ended_at: at, result: "done" },
    ];
    const snapshot = { ...state, background: { count: 4, tasks, ended: [ended], incomplete: true, unordered: true }, subagents };
    expect(SessionStateSchema.parse(snapshot)).toEqual(snapshot);
    expect(TOOL_KINDS).toContain("monitor");
    expect(TOOL_KINDS).toContain("schedule");
  });

  test("the end list is bounded and partial, minimal and unknown observations are readable", () => {
    const full = Array.from({ length: MAX_ENDED_TASKS }, (_, i) => ({ ...ended, id: String(i) }));
    expect(BackgroundStateSchema.safeParse({ ended: full }).success).toBe(true);
    expect(BackgroundStateSchema.safeParse({ ended: [...full, ended] }).success).toBe(false);
    expect(BackgroundStateSchema.safeParse({ ended: [shell] }).success).toBe(false);
    expect(BackgroundStateSchema.safeParse({ ended: [{ ...shell, status: "running" }] }).success).toBe(false);
    expect(BackgroundStateSchema.safeParse({ tasks: [ended] }).success).toBe(false);
    expect(BackgroundStateSchema.safeParse({ tasks: [{ ...shell, events: -1 }] }).success).toBe(false);
    expect(BackgroundStateSchema.safeParse({ unordered: "true" }).success).toBe(false);
    expect(SessionStateSchema.safeParse({ ...state, subagents: [{ id: "a", depth: 0 }] }).success).toBe(false);
    const tasks = [shell, { id: "other", kind: "_example.extra", status: "new_state" }];
    expect(BackgroundStateSchema.parse({ tasks })).toEqual({ tasks });
  });

  test("permission ownership is optional, and addresses the child by id even with duplicate names", () => {
    const permission = { id: "p", occurrence: "1", rev: 1, turn: "t", kind: "permission", title: "allow", prompt: "allow?", state: "pending", answerable: [], created_at: at, source };
    expect(InteractionSchema.parse(permission).subagent).toBeUndefined();
    const subagent = { id: "inner", name: "review" };
    expect(InteractionSchema.parse({ ...permission, subagent }).subagent).toEqual(subagent);
    const params = CAPABILITY_PARAMS["interaction.permission@1"];
    for (const subagent_source of ["hook", "screen_only"] as const) expect(params.parse({ subagent_source })).toEqual({ subagent_source });
    expect(params.parse({})).toEqual({});
  });
});

test("a wake links to a visible event, which also stands alone mid-turn", () => {
  const turn = { id: "turn", pos: 1, initiator: { kind: "system" }, started_at: at, status: "running" };
  const item = { turn: turn.id, id: "event", pos: 2, rev: 1, actor: { kind: "system" }, final: true, fallback: "updated", source, created_at: at };
  for (const ref of [
    { kind: "background", task: "j" },
    { kind: "monitor", task: "m" },
    { kind: "schedule", task: "s" },
    { kind: "subagent", agent: "a" },
  ]) {
    const wake = { ...ref, event: item.id };
    expect(TurnSchema.parse({ ...turn, wake }).wake).toEqual(wake);
    const body = { type: "background_event" as const, ...ref, text: item.fallback, ...(ref.kind === "monitor" && { seq: 1 }) };
    expect(knownItemBody(ItemSchema.parse({ ...item, body }).body)).toEqual(body);
    expect(ItemSchema.safeParse({ ...item, body, hidden: true }).success).toBe(false);
  }
  expect(TurnSchema.parse({ ...turn, initiator: { kind: "user" } }).wake).toBeUndefined();
});

test("writes have separate capability gates, exact targets and classified errors", () => {
  const message = METHODS["session/agent_message"];
  const stop = METHODS["session/background_stop"];
  expect(message).toMatchObject({ category: "prompt", capability: "session.agent_message@1" });
  expect(stop).toMatchObject({ category: "interrupt", capability: "session.background_stop@1" });
  for (const params of [{ agent: "", text: "x" }, { agent: "a", text: "" }, { text: "x" }]) expect(message.params.safeParse({ session: "s", ...params }).success).toBe(false);
  for (const target of [{ task: "t" }, { all: true }] as const) {
    const command = { method: "session/background_stop" as const, params: { session: "s", ...target, idempotency_key: "once" } };
    expect(CommandSchema.parse(command)).toEqual(command);
  }
  for (const target of [{}, { all: false }, { task: "" }, { all: "true" }, { task: "x", all: false }, { task: "x", all: true }, { task: "", all: true }]) {
    expect(stop.params.safeParse({ session: "s", ...target }).success).toBe(false);
  }
  expect(errorCodeOf("unknown_task")).toBe(AbpErrorCode.NotFound);
  expect(errorCodeOf("unknown_subagent")).toBe(AbpErrorCode.NotFound);
  expect(errorCodeOf("task_not_stoppable")).toBe(AbpErrorCode.PreconditionFailed);
});
