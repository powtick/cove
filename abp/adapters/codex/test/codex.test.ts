import { expect, test } from "bun:test";
import { isAgentDefinition, resolveProfile } from "@agent-bridge/adapter";

import { utf8Encode } from "@agent-bridge/protocol";

import { codex, commands, history, hooks, isAbpHook, REQUIRED_HOOKS } from "../src/index.js";

const startup = ["--no-daemon", "-c", "check_for_update_on_startup=false", "-c", "model_reasoning_summary=detailed"];
const target = hooks.targets({ facts: { home: "/path/to/user", codex_home: "/path/to/user/.codex-dev" } })[0]!;

test("hooks go into the user's hooks.json, need trust once, and are forwarding commands without the endpoint", () => {
  expect(target).toEqual({ scope: "user", path: "/path/to/user/.codex-dev/hooks.json", format: "json", needs_trust: true });
  const user = '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"notify-send done"}]}]}}';
  const plan = hooks.install(user, { url: "http://localhost:7777/hooks", token: "t" }, target);
  if (!plan.ok) throw new Error(plan.error);
  expect(plan.value.changed).toBe(true);
  expect(plan.value.after).not.toContain("7777");
  expect(plan.value.after).not.toContain('"http"');
  const parsed = JSON.parse(plan.value.after);
  expect(parsed.hooks.Stop[0].hooks[0].command).toBe("notify-send done");
  expect(isAbpHook(parsed.hooks.Stop[1].hooks[0])).toBe(true);
  // Installing again changes nothing (the commands are byte for byte the same), even with another endpoint.
  const again = hooks.install(plan.value.after, { url: "http://localhost:9999/hooks", token: "u" }, target);
  expect(again.ok && again.value.changed).toBe(false);
  const removed = hooks.uninstall(plan.value.after, target);
  expect(removed.ok && JSON.parse(removed.value.after)).toEqual(JSON.parse(user));
});

test("payloads name the session and the record file; sub-agent hooks are told apart", () => {
  expect(hooks.identify({ hook_event_name: "Stop", session_id: "n1", transcript_path: "/path/to/user/.codex/sessions/2026/01/01/r.jsonl" })).toEqual({
    event: "Stop",
    native_id: "n1",
    transcript_path: "/path/to/user/.codex/sessions/2026/01/01/r.jsonl",
  });
  expect(hooks.identify({ hook_event_name: "SubagentStart", session_id: "n1" })?.role).toBe("subagent");
});

test("launches always without the shared daemon; resume and fork name the native session", () => {
  const terminal = codex.forms.terminal!;
  const fresh = terminal.launch!({ abp_session: "s", mode: "new", config: { model: "m1" } });
  expect(fresh.ok && fresh.value.args).toEqual([...startup, "-m", "m1"]);
  expect(fresh.ok && fresh.value.env.ABP_SESSION_ID).toBe("s");
  const resume = terminal.launch!({ abp_session: "s", mode: "resume", native_session: "n1" });
  expect(resume.ok && resume.value.args).toEqual(["resume", "n1", ...startup]);
  const fork = terminal.launch!({ abp_session: "s", mode: "fork", native_session: "n1" });
  expect(fork.ok && fork.value.args).toEqual(["fork", "n1", ...startup]);
  expect(terminal.sources.osc?.answerProbe).toBe(false);
});

test("the tested version offers what its recordings show; others are bridged read-only", () => {
  expect(isAgentDefinition(codex)).toBe(true);
  const facts = { form: "terminal" as const, terminal_readable: true, terminal_writable: true, transcript: true, screen: true, installed_hooks: REQUIRED_HOOKS.map((h) => h.event) };
  const tested = resolveProfile(codex, { ...facts, agent_version: "0.167.0" });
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
  expect(resolveProfile(codex, { ...facts, facts: { todo_tool: "seen" } }).capabilities["session.todos@1"]).toBeDefined();
  for (const missing of ["interaction.form@1", "interaction.edit_input@1", "stream.delta@1"])
    expect(tested.withheld.find((w) => w.capability === missing)?.reasons).toEqual(["not_supported_by_agent"]);
  const asyncQuestions = resolveProfile(codex, { ...facts, agent_version: "0.177.3" });
  expect(asyncQuestions.status).toBe("supported");
  expect(asyncQuestions.withheld.find((w) => w.capability === "interaction.question@1")?.reasons).toEqual(["untested_version"]);
  expect(asyncQuestions.capabilities["session.prompt@1"]).toBeDefined();
  // Answers are keys on screen: without the screen, no answers.
  const blind = resolveProfile(codex, { ...facts, screen: false, agent_version: "0.167.0" });
  expect(blind.withheld.find((w) => w.capability === "interaction.permission@1")?.reasons).toEqual(["no_screen"]);
  const untested = resolveProfile(codex, { ...facts, agent_version: "0.166.0" });
  expect(untested.status).toBe("untested");
  expect(untested.withheld.find((w) => w.capability === "terminal.input@1")?.reasons).toEqual(["untested_version"]);
  expect(Object.hasOwn(untested.capabilities, "terminal.view@1")).toBe(true);
});

test("a hook names a sub-agent's or a review's record file with the main session's id: it is the sub-agent's", () => {
  const main = "01a22fe5-f684-7152-b45b-60600e414826";
  const sub = "01a22fe6-0e42-7012-8f92-f54a46c0da93";
  const file = (thread: string, segment = "") => `/path/to/user/.codex/sessions/2026/12/01/rollout-2026-12-01T04-38-55-${thread}${segment}.jsonl`;
  expect(hooks.identify({ hook_event_name: "PreModelRequest", session_id: main, transcript_path: file(sub) })?.role).toBe("subagent");
  expect(hooks.identify({ hook_event_name: "Stop", session_id: main, transcript_path: file(main) })?.role).toBeUndefined();
  // A rewind's new segment is the same thread.
  expect(hooks.identify({ hook_event_name: "SessionStart", session_id: main, source: "resume", transcript_path: file(main, `_${sub}`) })).toEqual({
    event: "SessionStart",
    native_id: main,
    transcript_path: file(main, `_${sub}`),
    switch: true,
  });
});

test("launch settings: the model, the effort and a permission preset", () => {
  const terminal = codex.forms.terminal!;
  const resumed = terminal.launch!({ abp_session: "s", mode: "resume", native_session: "n1", config: { model: "gpt-6.1-sol", effort: "high", mode: "approve-for-me" } });
  expect(resumed.ok && resumed.value.args).toEqual([
    "resume",
    "n1",
    ...startup,
    "-m",
    "gpt-6.1-sol",
    "-c",
    "model_reasoning_effort=high",
    "-a",
    "on-request",
    "-s",
    "workspace-write",
    "-c",
    "approvals_reviewer=auto_review",
  ]);
  const custom = terminal.launch!({ abp_session: "s", mode: "new", config: { mode: "never/workspace-write" } });
  expect(custom.ok && custom.value.args).toEqual([...startup, "-a", "never", "-s", "workspace-write"]);
});

test("history: the date directories are listed, a thread's first file is its session; segments, sub-agents and reviews are not", () => {
  const root = "/path/to/user/.codex/sessions";
  const thread = "01a22fda-0570-7ef2-bbf9-41d301ad8442";
  expect(history.roots({ home: "/path/to/user", env: { facts: {} } } as never)).toEqual([root]);
  expect(history.classify(`${root}/2026`)).toBe("directory");
  expect(history.classify(`${root}/2026/12/01`)).toBe("directory");
  expect(history.classify(`${root}/2026/12/01/rollout-2026-12-01T04-25-47-${thread}.jsonl`)).toBe("session");
  expect(history.classify(`${root}/2026/12/01/rollout-2026-12-01T04-25-47-${thread}_${thread}.jsonl`)).toBe("other");
  const line = (o: object) => `${JSON.stringify(o)}\n`;
  const head = utf8Encode(
    line({ timestamp: "2026-12-01T04:25:47.281Z", ordinal: 0, type: "session_meta", payload: { id: thread, timestamp: "2026-12-01T04:25:47.132Z", cwd: "/path/to/repo", source: "cli" } }) +
      line({
        timestamp: "2026-12-01T04:25:53.302Z",
        ordinal: 12,
        type: "event_msg",
        payload: { type: "item_completed", item: { type: "UserMessage", id: "u", content: [{ type: "text", text: "Reply with exactly one word: pong" }] } },
      }),
  );
  const tail = utf8Encode(line({ timestamp: "2026-12-01T04:25:54.665Z", ordinal: 17, type: "event_msg", payload: { type: "task_complete" } }));
  expect(history.summarize(head, tail)).toEqual({
    native_id: thread,
    cwd: "/path/to/repo",
    title: "Reply with exactly one word: pong",
    created_at: "2026-12-01T04:25:47.132Z",
    last_activity_at: "2026-12-01T04:25:54.665Z",
    resumable: true,
  });
  const subagent = utf8Encode(line({ timestamp: "x", type: "session_meta", payload: { id: thread, source: { subagent: { thread_spawn: {} } } } }));
  expect(history.summarize(subagent, tail)).toBeUndefined();
});

test("commands: the built-in ones of 0.167; pickers are interactive", () => {
  const list = commands.builtin("0.167.0");
  expect(list.find((c) => c.name === "compact")).toEqual({ name: "compact", description: "Summarize the conversation to prevent hitting the context limit", source: "builtin" });
  expect(list.find((c) => c.name === "model")?.interactive).toBe(true);
  expect(list.find((c) => c.name === "review")?.interactive).toBe(true);
});

test("watched directories: the session's own and today's local date one; only segments of the same thread belong", () => {
  const source = codex.forms.terminal!.sources.transcript!;
  const thread = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
  const main = `/path/to/user/.codex/sessions/2026/11/30/rollout-2026-11-30T23-50-00-${thread}.jsonl`;
  // 23:30 UTC on the 30th is already the 1st at UTC+8.
  const now_ms = Date.UTC(2026, 10, 30, 23, 30);
  const env = (facts?: Record<string, string>) => ({ home: "/path/to/user", env: { facts: facts ?? {} }, now_ms }) as never;
  expect(source.watch!(main, env({ utc_offset_minutes: "480" }))).toEqual(["/path/to/user/.codex/sessions/2026/11/30", "/path/to/user/.codex/sessions/2026/12/01"]);
  expect(source.watch!(main, env())[1]).toBe("/path/to/user/.codex/sessions/2026/11/30");
  expect(source.belongs!(main, `/path/to/user/.codex/sessions/2026/12/01/rollout-2026-12-01T00-10-00-${thread}_0190a1b2-0000-7000-8000-000000000001.jsonl`)).toBe(true);
  expect(source.belongs!(main, "/path/to/user/.codex/sessions/2026/12/01/rollout-2026-12-01T00-10-00-0190a1b2-c3d4-7e5f-8a9b-ffffffffffff.jsonl")).toBe(false);
});

test("a product relay replaces marked entries and refuses an invalid third-party hook", () => {
  const relay = { command: "/opt/atrium hook codex", ownsCommand: (text: string) => text.endsWith(" hook codex"), groupName: "atrium" };
  const before = {
    hooks: {
      Stop: [
        {
          hooks: [
            { type: "command", command: "/old/atrium hook codex" },
            { type: "command", command: "notify" },
          ],
        },
      ],
    },
  };
  const plan = hooks.install(JSON.stringify(before), relay, target);
  if (!plan.ok) throw new Error(plan.error);
  expect(plan.value.after).not.toContain("/old/");
  expect(plan.value.after).toContain("notify");
  const compact = JSON.stringify(JSON.parse(plan.value.after));
  expect(hooks.install(compact, relay, target)).toMatchObject({ ok: true, value: { changed: false, after: compact } });
  expect(hooks.uninstall(compact, target, relay)).toMatchObject({ ok: true, value: { after: expect.not.stringContaining("atrium") } });
  expect(hooks.install('{"hooks":{"Stop":[{"hooks":[{"type":"http","url":"https://example.test"}]}]}}', relay, target).ok).toBe(false);
});

test("validates the native file as a whole and preserves valid third-party handlers", () => {
  const delivery = { command: "/opt/atrium hook codex", groupName: "atrium", ownsCommand: (text: string) => text === "/opt/atrium hook codex" };
  const contents = (h: object) => JSON.stringify({ description: "my hooks", hooks: { Stop: [{ matcher: null, hooks: [h] }], future: "untouched" } });
  for (const handler of [
    { type: "command", command: "notify", timeout: null, statusMessage: null, command_windows: null, async: false },
    { type: "prompt", prompt: "user policy", command: "echo X-ABP-Agent: codex" },
    { type: "agent" },
    { type: "mcp_tool", server: "scanner", tool: "scan", input: { files: ["a"] } },
  ]) {
    const raw = contents(handler);
    const plan = hooks.install(raw, delivery, target);
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.value.after).toContain(JSON.stringify(handler));
    expect(hooks.install(plan.value.after, delivery, target)).toMatchObject({ ok: true, value: { changed: false } });
  }
  for (const raw of [
    '{"Stop":[]}',
    '{"description":42}',
    contents({ type: "command", command: "x", additionalContextLimit: -1 }),
    contents({ type: "command", command: "x", async: null }),
    contents({ type: "command", command: "x", onFailure: "retry" }),
    contents({ type: "mcp_tool", server: "s" }),
    contents({ type: "mcp_tool", server: "s", tool: "t", input: { file: null } }),
  ])
    expect(hooks.install(raw, delivery, target).ok).toBe(false);
});

test("validates native field occurrences and integer spelling without rounding user values", () => {
  const delivery = { command: "/opt/atrium hook codex", groupName: "atrium", ownsCommand: (text: string) => text === "/opt/atrium hook codex" };
  const entry = (fields: string) => `{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"notify",${fields}}]}]}}`;
  for (const raw of [
    '{"hooks":{},"hooks":{}}',
    '{"hooks":{"Stop":[],"Stop":[]}}',
    '{"hooks":{"Stop":[{"hooks":[],"hooks":[]}]}}',
    entry('"async":false,"async":true'),
    entry('"timeout":5.0'),
    entry('"additionalContextLimit":2e3'),
    entry('"timeout":9223372036854775808'),
    entry('"additionalContextLimit":18446744073709551616'),
  ]) {
    expect(hooks.install(raw, delivery, target).ok).toBe(false);
    expect(hooks.uninstall(raw, target, delivery).ok).toBe(false);
  }
  for (const fields of ['"timeout":-0', '"timeout":9223372036854775807', '"additionalContextLimit":18446744073709551615', '"custom":3,"custom":4']) {
    const raw = entry(fields);
    const plan = hooks.install(raw, delivery, target);
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.value.after).toContain(fields);
    expect(hooks.install(plan.value.after, delivery, target)).toMatchObject({ ok: true, value: { changed: false } });
  }
});

test("the native trust plan signs only exact managed command groups", () => {
  const cmd = { type: "command", command: "relay", timeout: 5 };
  const input = { hooks: { Stop: [{ hooks: [{ ...cmd, command: "foreign" }] }, { matcher: "*", hooks: [cmd] }, { hooks: [{ ...cmd, async: true }] }, { hooks: [cmd] }] } };
  const plan = hooks.tomlTrust!(
    "/home/example/hooks.json",
    input,
    (c) => c === "relay",
    (identity) => {
      expect(identity).toBe('{"event_name":"stop","hooks":[{"async":false,"command":"relay","timeout":5,"type":"command"}]}');
      return "computed";
    },
  );
  expect(plan).toEqual({ path: "/home/example/config.toml", entries: [{ table: ["hooks", "state", "/home/example/hooks.json:stop:3:0"], field: "trusted_hash", value: "sha256:computed" }] });
});
