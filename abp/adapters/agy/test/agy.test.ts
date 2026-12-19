import { expect, test } from "bun:test";
import { isAgentDefinition, resolveProfile } from "@agent-bridge/adapter";
import { utf8Encode } from "@agent-bridge/protocol";

import { agy, commands, history, hooks, isAbpHook, REQUIRED_HOOKS, splitModel, transcriptPath } from "../src/index.js";

const [user, workspace] = hooks.targets({ facts: { home: "/path/to/user", cwd: "/path/to/repo" } });

test("hooks go into the global hooks file or a workspace one, as ABP's own hook set of forwarding commands", () => {
  expect(user).toEqual({ scope: "user", path: "/path/to/user/.gemini/config/hooks.json", format: "json" });
  expect(workspace).toEqual({ scope: "workspace", path: "/path/to/repo/.agents/hooks.json", format: "json" });
  const mine = '{"other-tool":{"Stop":[{"type":"command","command":"notify-send done","timeout":5}]}}';
  const plan = hooks.install(mine, { url: "http://localhost:7777/hooks", token: "t" }, user!);
  if (!plan.ok) throw new Error(plan.error);
  expect(plan.value.changed).toBe(true);
  expect(plan.value.after).not.toContain("7777");
  expect(plan.value.after).not.toContain('"http"');
  const parsed = JSON.parse(plan.value.after);
  expect(parsed["other-tool"]).toEqual(JSON.parse(mine)["other-tool"]);
  // Tool events take a matcher; the other events are flat lists of handlers.
  expect(parsed.abp.PreToolUse[0].matcher).toBe("*");
  expect(isAbpHook(parsed.abp.PreToolUse[0].hooks[0])).toBe(true);
  expect(isAbpHook(parsed.abp.Stop[0])).toBe(true);
  // Only PreToolUse decides: it prints a reply body; the others print nothing ever.
  expect(parsed.abp.PreToolUse[0].hooks[0].command).toContain("2>/dev/null");
  expect(parsed.abp.Stop[0].command).toContain(">/dev/null 2>&1");
  const again = hooks.install(plan.value.after, { url: "http://localhost:9999/hooks", token: "u" }, user!);
  expect(again.ok && again.value.changed).toBe(false);
  const removed = hooks.uninstall(plan.value.after, user!);
  expect(removed.ok && JSON.parse(removed.value.after)).toEqual(JSON.parse(mine));
});

test("payloads are camelCase and name the conversation and its complete record file", () => {
  const path = transcriptPath("/path/to/user", "c1");
  expect(path).toBe("/path/to/user/.gemini/antigravity-cli/brain/c1/.system_generated/logs/transcript_full.jsonl");
  expect(hooks.identify({ hookEventName: "PreToolUse", conversationId: "c1", transcriptPath: path, cwd: "/path/to/repo", lastUserInput: "hi" })).toEqual({
    event: "PreToolUse",
    native_id: "c1",
    transcript_path: path,
    cwd: "/path/to/repo",
    role: "main",
  });
  expect(hooks.identify({ hook_event_name: "Stop" })).toBeUndefined();
  const source = agy.forms.terminal!.sources.transcript!;
  const ctx = { home: "/path/to/user", env: {} } as never;
  expect(source.accepts!(path, ctx)).toBe(true);
  expect(source.accepts!(path.replace("transcript_full", "transcript"), ctx)).toBe(false);
});

test("a turn in another conversation switches the session (`/clear`, `/fork`, `/resume`); a sub-agent's hooks never do", () => {
  // `/clear`: the session start of the new conversation.
  expect(hooks.identify({ hookEventName: "SessionStart", conversationId: "c2", lastUserInput: "hi" })?.switch).toBe(true);
  // `/fork` and `/resume` bring no session start: the first model call of the turn names the new conversation.
  expect(hooks.identify({ hookEventName: "PreInvocation", conversationId: "c3", invocationNum: 0, lastUserInput: "hi" })?.switch).toBe(true);
  expect(hooks.identify({ hookEventName: "PreInvocation", conversationId: "c3", invocationNum: 1, lastUserInput: "hi" })?.switch).toBeUndefined();
  expect(hooks.identify({ hookEventName: "PreToolUse", conversationId: "c3", lastUserInput: "hi" })?.switch).toBeUndefined();
  // A sub-agent has no user input of its own: its session start is not the session's.
  const sub = hooks.identify({ hookEventName: "SessionStart", conversationId: "s1", lastUserInput: "" });
  expect([sub?.role, sub?.switch]).toEqual(["subagent", undefined]);
});

test("launches resume by conversation; a fork resumes the original (the bridge types /fork); model and effort make one model id", () => {
  const terminal = agy.forms.terminal!;
  const fresh = terminal.launch!({ abp_session: "s", mode: "new", config: { model: "gemini-4-carbon", effort: "low", mode: "plan" } });
  expect(fresh.ok && fresh.value.args).toEqual(["--model", "gemini-4-carbon-low", "--mode", "plan"]);
  expect(fresh.ok && fresh.value.env.ABP_SESSION_ID).toBe("s");
  // A full model id as it is; another effort replaces its last part.
  const full = terminal.launch!({ abp_session: "s", mode: "new", config: { model: "gemini-4-neon-low" } });
  expect(full).toMatchObject({ value: { args: ["--model", "gemini-4-neon-low"] } });
  const effort = terminal.launch!({ abp_session: "s", mode: "resume", native_session: "c1", config: { model: "gemini-4-neon-low", effort: "medium" } });
  expect(effort.ok && effort.value.args).toEqual(["--conversation", "c1", "--model", "gemini-4-neon-medium"]);
  const resume = terminal.launch!({ abp_session: "s", mode: "resume", native_session: "c1" });
  expect(resume.ok && resume.value.args).toEqual(["--conversation", "c1"]);
  const fork = terminal.launch!({ abp_session: "s", mode: "fork", native_session: "c1" });
  expect(fork.ok && fork.value.args).toEqual(["--conversation", "c1"]);
  // There is no flag for the default mode; bypass uses --dangerously-skip-permissions.
  const mode = terminal.launch!({ abp_session: "s", mode: "new", config: { mode: "default" } });
  expect(mode.ok && mode.value.args).toEqual([]);
  const bypass = terminal.launch!({ abp_session: "s", mode: "new", config: { mode: "bypass", model: "gemini-4-neon", effort: "xhigh" } });
  expect(bypass.ok && bypass.value.args).toEqual(["--model", "gemini-4-neon-xhigh", "--dangerously-skip-permissions"]);
  expect(terminal.sources.osc?.answerProbe).toBe(true);
  expect(splitModel("claude-opus-5-5-high")).toEqual({ family: "claude-opus-5-5", effort: "high" });
});

test("the tested version offers what its recordings show; others are bridged read-only", () => {
  expect(isAgentDefinition(agy)).toBe(true);
  const facts = { form: "terminal" as const, terminal_readable: true, terminal_writable: true, transcript: true, screen: true, installed_hooks: REQUIRED_HOOKS.map((h) => h.event) };
  const tested = resolveProfile(agy, { ...facts, agent_version: "1.5.21" });
  expect(tested.status).toBe("supported");
  expect(Object.keys(tested.capabilities).sort()).toEqual([
    "history.fold@1",
    "input.attachments@1",
    "input.mentions@1",
    "interaction.dialog@1",
    "interaction.permission@1",
    "interaction.plan_approval@1",
    "interaction.question@1",
    "interaction.release@1",
    "item.full_content@1",
    "session.actions@1",
    "session.adopt@1",
    "session.commands@1",
    "session.config@1",
    "session.fork@1",
    "session.interrupt@1",
    "session.meta@1",
    "session.prompt@1",
    "session.queue@1",
    "session.queue_edit@1",
    "session.rewind@1",
    "session.status@1",
    "session.steering@1",
    "sync.filter@1",
    "terminal.input@1",
    "terminal.view@1",
  ]);
  expect(tested.withheld.find((w) => w.capability === "session.todos@1")?.reasons).toEqual(["condition_failed"]);
  expect(resolveProfile(agy, { ...facts, facts: { todo_tool: "seen" } }).capabilities["session.todos@1"]).toBeDefined();
  for (const missing of ["interaction.form@1", "interaction.edit_input@1", "stream.delta@1"])
    expect(tested.withheld.find((w) => w.capability === missing)?.reasons).toEqual(["not_supported_by_agent"]);
  const untested = resolveProfile(agy, { ...facts, agent_version: "1.5.20" });
  expect(untested.status).toBe("untested");
  expect(Object.hasOwn(untested.capabilities, "terminal.view@1")).toBe(true);
  expect(Object.hasOwn(untested.capabilities, "terminal.input@1")).toBe(false);
});

test("history: a conversation is its brain directory's record file; the id is the directory's name; a sub-agent's is left out", () => {
  const dir = "/path/to/user/.gemini/antigravity-cli/brain";
  const id = "00000000-0000-4000-8000-000000000001";
  expect(history.roots({ home: "/path/to/user", env: {} } as never)).toEqual([dir]);
  expect(history.classify(`${dir}/${id}`)).toBe("directory");
  expect(history.classify(`${dir}/${id}/.system_generated`)).toBe("directory");
  expect(history.classify(`${dir}/${id}/.system_generated/logs`)).toBe("directory");
  expect(history.classify(`${dir}/${id}/.system_generated/logs/transcript_full.jsonl`)).toBe("session");
  expect(history.classify(`${dir}/${id}/.system_generated/logs/transcript.jsonl`)).toBe("other");
  expect(history.classify(`${dir}/${id}/scratch`)).toBe("other");
  const lines = [
    {
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: "2026-01-01T00:00:00Z",
      content: "<USER_REQUEST>\nList the files\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-01-01T00:00:00Z.\n</ADDITIONAL_METADATA>",
    },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-01-01T00:00:05Z", content: "None." },
  ];
  const file = utf8Encode(lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  expect(history.summarize(file, file, `${dir}/${id}/.system_generated/logs/transcript_full.jsonl`)).toEqual({
    native_id: id,
    title: "List the files",
    created_at: "2026-01-01T00:00:00Z",
    last_activity_at: "2026-01-01T00:00:05Z",
    resumable: true,
  });
  // Without the path the record does not name the conversation.
  expect(history.summarize(file, file)).toBeUndefined();
  const sub = utf8Encode(
    `${JSON.stringify({ step_index: 0, source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", created_at: "2026-01-01T00:00:00Z", content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-01-01T00:00:00Z sender=${id} priority=MESSAGE_PRIORITY_HIGH content=Run a command\n</SYSTEM_MESSAGE>` })}\n`,
  );
  expect(history.summarize(sub, sub, `${dir}/00000000-0000-4000-8000-000000000002/.system_generated/logs/transcript_full.jsonl`)).toBeUndefined();
});

test("the slash commands are agy's built-in ones; pickers and panels are interactive", () => {
  const list = commands.builtin("1.5.21");
  expect(list.length).toBe(44);
  expect(list.find((c) => c.name === "compact")).toEqual({ name: "compact", description: "Summarize the conversation to free context", source: "builtin" });
  expect(list.find((c) => c.name === "model")?.interactive).toBe(true);
  expect(list.find((c) => c.name === "automation")?.source).toBe("skill");
});

test("Windows paths keep native separators for hook targets, transcript paths and history", () => {
  const targets = hooks.targets({ facts: { home: "C:\\Users\\Me", cwd: "C:/Users/Me/Repo/" } });
  expect(targets).toEqual([
    { scope: "user", path: "C:\\Users\\Me\\.gemini\\config\\hooks.json", format: "json" },
    { scope: "workspace", path: "C:\\Users\\Me\\Repo\\.agents\\hooks.json", format: "json" },
  ]);
  const path = transcriptPath("C:\\Users\\Me", "c1");
  expect(path).toBe("C:\\Users\\Me\\.gemini\\antigravity-cli\\brain\\c1\\.system_generated\\logs\\transcript_full.jsonl");
  const source = agy.forms.terminal!.sources.transcript!;
  expect(source.accepts!(path, { home: "C:\\Users\\Me", env: {} } as never)).toBe(true);
  expect(source.accepts!("C:\\Users\\Me\\.gemini\\antigravity-cli\\brain\\c1\\.system_generated\\logs\\transcript.jsonl", { home: "C:\\Users\\Me", env: {} } as never)).toBe(false);
  expect(history.classify(path)).toBe("session");
  expect(history.classify("C:\\Users\\Me\\.gemini\\antigravity-cli\\brain\\c1")).toBe("directory");
  expect(history.classify("C:\\Users\\Me\\.gemini\\antigravity-cli\\brain\\c1\\.system_generated\\logs\\transcript.jsonl")).toBe("other");
});
