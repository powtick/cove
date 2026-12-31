// What an agent is told as its session begins (docs/architecture/agent-comms.md).
import { expect, test } from "bun:test";
import { forwardHook } from "../../src/cli/hook.js";
import { SESSION_HINT, sessionHint } from "../../src/cli/session-hint.js";
import { TopicHints } from "../../src/node/topics/hint.js";
import { readHookEnvironment } from "../../src/shared/env.js";

const session = { session: "s1", socketPath: "/tmp/fixture/cli.sock" };
const terminal = readHookEnvironment({ HC_TERMINAL_ID: "t1", COVE_NODE_DIR: "/tmp/fixture" }, "linux");

async function answer(agent: string, event: object, { env = session, status = 200 }: { env?: ReturnType<typeof readHookEnvironment>; status?: number } = {}): Promise<unknown> {
  const written: string[] = [];
  await forwardHook(agent, env, {
    read: async () => JSON.stringify(event),
    relay: async () => {
      if (status === 0) throw new Error("ECONNREFUSED");
      return { status, body: "" };
    },
    write: (body) => {
      written.push(body);
    },
  });
  expect(written.length).toBeLessThanOrEqual(1);
  return written[0] === undefined ? undefined : JSON.parse(written[0]);
}

const start = (source?: string) => ({ hook_event_name: "SessionStart", session_id: "a", ...(source && { source }) });
const added = { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: SESSION_HINT } };

test("Claude Code and Codex read it when a session begins, is cleared or compacted, not when one goes on", async () => {
  for (const agent of ["claude-code", "codex"]) {
    for (const source of agent === "codex" ? ["startup", "clear"] : ["startup", "clear", "compact"]) expect([agent, source, await answer(agent, start(source))]).toEqual([agent, source, added]);
    for (const source of ["resume", "fork", undefined]) expect([agent, source, await answer(agent, start(source))]).toEqual([agent, source, undefined]);
  }
});

test("agy takes it as a step, with nothing else in the answer", async () => {
  expect(await answer("agy", { hookEventName: "SessionStart", conversationId: "a" })).toEqual({ injectSteps: [{ systemMessage: { systemMessage: SESSION_HINT } }] });
  expect(await answer("agy", { hookEventName: "SessionStart", conversationId: "a", source: "resume" })).toBeUndefined();
});

test("no other event, an agent that is not a session of Cove, or a node that does not answer: nothing", async () => {
  expect(await answer("claude-code", { hook_event_name: "UserPromptSubmit", session_id: "a", source: "startup" })).toBeUndefined();
  expect(await answer("agy", { hookEventName: "PreInvocation", invocationNum: 0 })).toBeUndefined();
  expect(terminal).toMatchObject({ terminal: "t1" });
  expect(await answer("claude-code", start("startup"), { env: terminal })).toBeUndefined();
  for (const status of [0, 401, 500]) expect(await answer("codex", start("startup"), { status })).toBeUndefined();
});

test("main context is native extra context at start, clear, compact and promotion, never a subagent prompt", () => {
  for (const agent of ["claude-code", "codex"]) {
    for (const source of agent === "codex" ? ["startup", "clear"] : ["startup", "clear", "compact"])
      expect(sessionHint(agent, "SessionStart", JSON.stringify(start(source)), "main")).toContain(`${SESSION_HINT} main`);
    expect(JSON.parse(sessionHint(agent, "UserPromptSubmit", "{}", "main") ?? "null")).toEqual({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "main" } });
  }
  expect(sessionHint("agy", "PreInvocation", '{"role":"subagent"}', "main")).toBeUndefined();
  expect(JSON.parse(sessionHint("agy", "PreInvocation", "{}", "main") ?? "null")).toEqual({ injectSteps: [{ systemMessage: { systemMessage: "main" } }] });
});

test("only changed topic facts are injected on subsequent turns", async () => {
  let hint = "";
  const hints = new TopicHints({ requestCliCall: async () => (hint ? { hint } : {}) });
  expect(await hints.forHook("s", "UserPromptSubmit", "{}")).toBeUndefined();
  hint = "Read the home.";
  expect(await hints.forHook("s", "UserPromptSubmit", "{}")).toBe(hint);
  expect(await hints.forHook("s", "UserPromptSubmit", "{}")).toBeUndefined();
  expect(await hints.forHook("s", "SessionStart", '{"source":"compact"}')).toBe(hint);
  expect(await hints.forHook("other", "PreInvocation", '{"invocationNum":1}')).toBeUndefined();
  expect(await hints.forHook("other", "PreInvocation", '{"invocationNum":0}')).toBe(hint);
});

test("Codex refreshes topic context on the prompt after PostCompact", async () => {
  const hints = new TopicHints({ requestCliCall: async () => ({ hint: "main" }) });
  const emit = (event: string) => hints.forHook("s", event, JSON.stringify({ hook_event_name: event, session_id: "a" }));
  expect(await emit("UserPromptSubmit")).toBe("main");
  expect(await emit("PreCompact")).toBeUndefined();
  expect(await emit("PostCompact")).toBeUndefined();
  expect(await emit("UserPromptSubmit")).toBe("main");
  expect(await emit("UserPromptSubmit")).toBeUndefined();
});
