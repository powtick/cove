import { describe, expect, test } from "bun:test";
import { isAgentDefinition, resolveProfile } from "@agent-bridge/adapter";
import { World } from "@agent-bridge/conformance";
import type { Session } from "@agent-bridge/protocol";

import { claudeCode, hooks, identify, mergeLaunchSettings, projectsDir, TESTED_VERSIONS } from "../src/index.js";

const endpoint = { url: "http://localhost:7777/hooks", token: "t0k3n" };
const sessionId = "0f8fad5b-d9cb-469f-a165-70867728950e";

test("global command hooks preserve user settings and replace both command and HTTP markers", () => {
  const target = hooks.targets({ facts: { home: "/tmp/agent" } })[0]!;
  expect(target).toMatchObject({ scope: "user", path: "/tmp/agent/.claude/settings.json" });
  const user = { model: "opus", hooks: { Stop: [{ hooks: [{ type: "command", command: "notify" }] }] } };
  const old = { ...user, hooks: { ...user.hooks, Old: [{ hooks: [{ type: "http", headers: { "X-ABP-Agent": "claude-code" } }] }] } };
  const plan = hooks.install(JSON.stringify(old), endpoint, target);
  if (!plan.ok) throw new Error(plan.error);
  expect(plan.value.after).not.toContain("t0k3n");
  expect(plan.value.after).not.toContain('"Old"');
  expect(hooks.install(plan.value.after, endpoint, target)).toMatchObject({ ok: true, value: { changed: false } });
  const removed = hooks.uninstall(plan.value.after, target);
  if (!removed.ok) throw new Error(removed.error);
  expect(JSON.parse(removed.value.after)).toEqual(user);
});

describe("launch", () => {
  test("terminal launch spec: a new session takes the ABP id as its own; resume and fork name the native one", () => {
    const fresh = claudeCode.forms.terminal.launch!({ abp_session: sessionId, mode: "new", hooks: endpoint, config: { model: "opus" }, cwd: "/path/to/repo" });
    if (!fresh.ok) throw new Error(fresh.error);
    expect(fresh.value.args).toEqual(["--session-id", sessionId, "--model", "opus"]);
    expect(fresh.value.env.ABP_SESSION_ID).toBe(sessionId);
    const fork = claudeCode.forms.terminal.launch!({ abp_session: sessionId, mode: "fork", native_session: "n1" });
    expect(fork.ok && fork.value.args).toEqual(["--resume", "n1", "--fork-session"]);
    const bypass = claudeCode.forms.terminal.launch!({ abp_session: sessionId, mode: "new", config: { mode: "bypassPermissions" } });
    expect(bypass.ok && bypass.value.args).toEqual(["--session-id", sessionId, "--allow-dangerously-skip-permissions", "--permission-mode", "bypassPermissions"]);
    const manual = claudeCode.forms.terminal.launch!({ abp_session: sessionId, mode: "resume", native_session: "n1", config: { mode: "default" } });
    expect(manual.ok && manual.value.args).toEqual(["--resume", "n1", "--permission-mode", "default"]);
  });

  test("adopting an external session resumes it with its reported permission mode", async () => {
    const world = new World({ adapters: [claudeCode], config: { lifecycle: { agents: [{ id: claudeCode.id, version: TESTED_VERSIONS[0]! }] } } });
    const session = await world.open({ id: sessionId, agent: claudeCode.id, external: true });
    await world.hook(claudeCode.id, { hook_event_name: "SessionStart", session_id: session, permission_mode: "acceptEdits" }, session);
    await world.bridge.closeSession(session, "exited");
    await world.settle();
    const client = await world.connect("phone");
    await client.call("session/adopt", { session, idempotency_key: "adopt" });
    expect(world.launches[0]?.request.config).toEqual({ mode: "acceptEdits" });
  });

  test("a mode reported during resume takes precedence over the requested mode", async () => {
    const version = TESTED_VERSIONS[0]!;
    const mode = { id: "mode", category: "mode", label: "Permissions", value: "default", value_source: "launch", settable: true };
    const world = new World({
      adapters: [claudeCode],
      config: { lifecycle: { agents: [{ id: claudeCode.id, version, config: [mode] }] } },
      launch: (session) => {
        // Deliver the hook before the launcher returns its result.
        void world.hookLater(claudeCode.id, { hook_event_name: "SessionStart", session_id: session, source: "resume", permission_mode: "acceptEdits" }, session);
        return { ok: true, terminal: { writable: true, cols: 80, rows: 24 } };
      },
    });
    const session = await world.open({ id: sessionId, agent: claudeCode.id, agent_version: version, native_id: sessionId });
    await world.bridge.closeSession(session, "exited");
    await world.settle();
    const client = await world.connect("phone");
    const resumed = (await client.call("session/resume", { session, idempotency_key: "resume", config: { mode: "plan" } })) as { session: Session };
    expect(world.launches[0]?.request.config).toEqual({ mode: "plan" });
    expect(resumed.session.config?.filter((option) => option.id === "mode")).toMatchObject([{ value: "acceptEdits", value_source: "reported" }]);
  });

  test.each([{ launch: ["--session-id", sessionId] }, { launch: ["--resume", sessionId] }, { launch: ["--resume", sessionId, "--fork-session"] }])(
    "registers the staged directory in settings for $launch",
    ({ launch }) => {
      const stagedDirectory = "/staged/child";
      const permissions = { deny: ["Read(./private)"], additionalDirectories: ["/provided"] };
      const args = [...launch, "--settings", JSON.stringify({ permissions })];
      const result = mergeLaunchSettings(args, undefined, { stagedDirectory });
      expect(result.ok && result.value.args).toEqual([...launch, "--settings", JSON.stringify({ permissions: { ...permissions, additionalDirectories: ["/provided", stagedDirectory] } })]);
      const file = mergeLaunchSettings([...launch, "--settings", "/provided.json"], undefined, { stagedDirectory });
      expect(file.ok && file.value.args).toEqual([...launch, "--settings", "/provided.json", "--add-dir", stagedDirectory]);
    },
  );

  test("combines only the settings supplied by the product", () => {
    const opts = { file: "/run/s1.json" };
    const supplied = { env: { SHARED: "product" }, model: "sonnet" };
    const merged = mergeLaunchSettings(['--settings={"env":{"BASE":"1","SHARED":"base"}}', "--verbose"], supplied, opts);
    expect(merged).toEqual({ ok: true, value: { args: ["--settings", opts.file, "--verbose"], settings: { model: "sonnet", env: { BASE: "1", SHARED: "product" } } } });
    const file = claudeCode.forms.terminal.launch!({ abp_session: sessionId, mode: "new", hooks: endpoint, args: ["--settings", "/etc/claude.json"] });
    expect(file.ok && file.value.args).toEqual(["--session-id", sessionId, "--settings", "/etc/claude.json"]);
    expect(mergeLaunchSettings(["--settings"]).ok).toBe(false);
    expect(mergeLaunchSettings(["--settings", "/other.json"], supplied).ok).toBe(false);
    expect(mergeLaunchSettings(["--settings", "{bad"], supplied).ok).toBe(false);
  });
});

describe("routing", () => {
  test("hook payloads name the session and its record file; a start after clearing is a switch", () => {
    expect(identify({ hook_event_name: "Stop", session_id: sessionId, transcript_path: "/path/to/user/.claude/projects/-p/x.jsonl", cwd: "/path/to/repo" })).toEqual({
      event: "Stop",
      native_id: sessionId,
      transcript_path: "/path/to/user/.claude/projects/-p/x.jsonl",
      cwd: "/path/to/repo",
    });
    expect(identify({ hook_event_name: "SessionStart", session_id: sessionId, source: "clear" })?.switch).toBe(true);
    expect(identify({ hook_event_name: "PreToolUse", session_id: sessionId, agent_id: "a1" })?.role).toBe("subagent");
    expect(identify({ session_id: sessionId })).toBeUndefined();
  });

  test("sub-agent watch directories and belongs follow the main file's path syntax", () => {
    const transcript = claudeCode.forms.terminal.sources.transcript!;
    const ctx = { home: "/path/to/user", env: {}, now_ms: 0 };
    expect(transcript.watch!("/path/to/user/.claude/projects/p/s.jsonl", ctx)).toEqual(["/path/to/user/.claude/projects/p/s/subagents"]);
    expect(transcript.belongs!("/path/to/user/.claude/projects/p/s.jsonl", "/path/to/user/.claude/projects/p/s/subagents/a.jsonl")).toBe(true);
    expect(transcript.belongs!("/path/to/user/.claude/projects/p/s.jsonl", "/path/to/user/.claude/projects/p/other/subagents/a.jsonl")).toBe(false);
    expect(transcript.watch!("C:\\Users\\Me\\.claude\\projects\\p\\s.jsonl", ctx)).toEqual(["C:\\Users\\Me\\.claude\\projects\\p\\s\\subagents"]);
    expect(transcript.watch!("C:/Users/Me/.claude/projects/p/s.jsonl", ctx)).toEqual(["C:\\Users\\Me\\.claude\\projects\\p\\s\\subagents"]);
    expect(transcript.belongs!("C:\\Users\\Me\\.claude\\projects\\p\\s.jsonl", "C:\\Users\\Me\\.claude\\projects\\p\\s\\subagents\\a.jsonl")).toBe(true);
    expect(transcript.belongs!("C:\\Users\\Me\\.claude\\projects\\p\\s.jsonl", "c:/users/me/.claude/projects/p/S/subagents/a.jsonl")).toBe(true);
    expect(transcript.belongs!("C:\\Users\\Me\\.claude\\projects\\p\\s.jsonl", "C:\\Users\\Me\\.claude\\projects\\p\\other\\subagents\\a.jsonl")).toBe(false);
  });

  test("only record files under the projects directory are accepted", () => {
    const transcript = claudeCode.forms.terminal.sources.transcript!;
    const ctx = { home: "/path/to/user", env: {} };
    expect(projectsDir("/path/to/user")).toBe("/path/to/user/.claude/projects");
    expect(transcript.accepts!("/path/to/user/.claude/projects/p/s.jsonl", ctx)).toBe(true);
    expect(transcript.accepts!("/path/to/user/.claude/projects/p/s.json", ctx)).toBe(false);
    expect(transcript.accepts!("/path/to/user/cfg/projects/p/s.jsonl", { home: "/path/to/user", env: { facts: { claude_config_dir: "/path/to/user/cfg" } } })).toBe(true);
  });
});

test("the tested version offers what its recordings show; others are bridged read-only", () => {
  expect(isAgentDefinition(claudeCode)).toBe(true);
  const facts = {
    form: "terminal" as const,
    terminal_readable: true,
    terminal_writable: true,
    transcript: true,
    screen: true,
    installed_hooks: ["SessionStart", "UserPromptSubmit", "PermissionRequest", "Stop"],
  };
  const tested = resolveProfile(claudeCode, { ...facts, agent_version: "2.1.322", hold_hooks: true });
  expect(tested.status).toBe("supported");
  expect(Object.keys(tested.capabilities).sort()).toEqual([
    "history.fold@1",
    "input.attachments@1",
    "input.mentions@1",
    "interaction.dialog@1",
    "interaction.edit_input@1",
    "interaction.form@1",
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
  // The to-do list only once the records show a to-do tool; streamed text is not declared (its hook's ids match nothing).
  expect(tested.withheld.find((w) => w.capability === "session.todos@1")?.reasons).toEqual(["condition_failed"]);
  expect(tested.withheld.find((w) => w.capability === "stream.delta@1")?.reasons).toEqual(["not_supported_by_agent"]);
  expect(Object.keys(resolveProfile(claudeCode, { ...facts, agent_version: "2.1.322", facts: { todo_tool: "seen" } }).capabilities)).toContain("session.todos@1");
  // With the hook disabled, only edited approvals lose their answer route.
  const unheld = resolveProfile(claudeCode, { ...facts, agent_version: "2.1.322", hold_hooks: false });
  expect(Object.keys(unheld.capabilities)).toContain("interaction.permission@1");
  expect(Object.keys(unheld.capabilities)).toContain("interaction.question@1");
  expect(unheld.withheld.find((w) => w.capability === "interaction.edit_input@1")?.reasons).toEqual(["hold_disabled"]);
  const noScreen = { ...facts, agent_version: "2.1.353", screen: false };
  expect(Object.keys(resolveProfile(claudeCode, { ...noScreen, hold_hooks: true }).capabilities)).toContain("interaction.question@1");
  expect(Object.keys(resolveProfile(claudeCode, { ...noScreen, hold_hooks: false }).capabilities)).not.toContain("interaction.question@1");
  const untested = resolveProfile(claudeCode, { ...facts, agent_version: "2.1.5" });
  expect(untested.status).toBe("untested");
  expect(untested.withheld.find((w) => w.capability === "terminal.input@1")?.reasons).toEqual(["untested_version"]);
  expect(untested.withheld.find((w) => w.capability === "session.prompt@1")?.reasons).toEqual(["untested_version"]);
  expect(claudeCode.forms.terminal.terminal?.answer.kitty_keyboard).toBe("never");
});
