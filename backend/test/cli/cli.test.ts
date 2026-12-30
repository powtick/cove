// Tests for the thin CLI layer (`backend/src/cli/`): catalog, parser, agent aliases, socket client, output & exit codes.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { isJsonObject } from "@agent-bridge/protocol";
import { CLI_OPS, type CliAction, type CliError, formatCliSuccess, parseCliArgs, renderHelpText, renderSkillDoc, runThinCli } from "../../src/cli/index.js";
import { formatCliError, formatCreateWait, formatSendWait, replyOfNewestTurn } from "../../src/cli/output.js";
import { CliSocketServer } from "../../src/node/cli-socket/server.js";
import { ControlRequestError } from "../../src/node/hub-link/control.js";
import { AGENT_FLOW, AGENT_FLOW_ONE_STEP, PEER_FLOW } from "../../src/ops/cli-commands.js";
import { ERROR_GUIDE } from "../../src/ops/cli-errors.js";
import { AGENT_ALIASES, OPS, resolveAgentAlias } from "../../src/ops/index.js";
import { createBunUnixTransport } from "../../src/platform/socket.js";
import { CLI_WAIT_DEFAULT_TIMEOUT_S } from "../../src/shared/constants.js";
import { cliSocketPath } from "../../src/shared/node-socket.js";
import { FakeClock, FakeScheduler } from "../node/helpers.js";
import { posixHost } from "../support/platform.js";

const tempDirs: string[] = [];
function makeShortTempDir(prefix: string): string {
  // Short path under /tmp so macOS 104-byte Unix domain socket paths never overflow.
  const dir = mkdtempSync(posixHost ? join("/tmp", prefix) : join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});
const resolveCwd = (path = ".") => posix.resolve("/repo/src", path);

describe("CLI catalog and agent aliases", () => {
  test("resolves agent aliases case-insensitively and passes through unknown ids", () => {
    expect(resolveAgentAlias("claude")).toBe("claude-code");
    expect(resolveAgentAlias("CLAUDE-CODE")).toBe("claude-code");
    expect(resolveAgentAlias("codex")).toBe("codex");
    expect(resolveAgentAlias("agy")).toBe("agy");
    expect(resolveAgentAlias("shell")).toBe("shell");
    expect(resolveAgentAlias("custom-agent")).toBe("custom-agent");
  });

  test("--skill derives every CLI-callable operation, agent alias, and exit code from ops/", () => {
    const doc = renderSkillDoc();
    const expectedOps = Object.entries(OPS)
      .filter(([, spec]) => spec.callers.includes("cli"))
      .map(([name]) => name);
    expect(CLI_OPS.map((o) => o.name).sort()).toEqual(expectedOps.sort());
    for (const op of expectedOps) {
      expect(doc).toContain(`\`${op}\``);
    }
    for (const entry of AGENT_ALIASES) {
      expect(doc).toContain(`\`${entry.id}\``);
      for (const alias of entry.aliases) expect(doc).toContain(`\`${alias}\``);
    }
    for (const code of [0, 1, 2, 3, 4, 5, 6, 7]) {
      expect(doc).toContain(`| \`${code}\` |`);
    }
    expect(doc).toContain("`cove send` uses it as the letter id");
    expect(doc).toContain("never inherits the caller's service");
    expect(doc).toContain("cove provider ls --agent <id>");
  });

  test("help and skill print the documented session command syntax", () => {
    const reference = readFileSync(new URL("../../../docs/architecture/agent-comms.md", import.meta.url), "utf8");
    const block = reference.slice(reference.indexOf("```sh\n"), reference.indexOf("\n```\n"));
    const commands = block
      .split("\n")
      .filter((line) => /^cove (?:create|rename|ls|read|send --cancel|wait|interrupt|close|resume|worktree ls|worktree create|worktree rm|repo move|repo remove|repo branches)\b/.test(line));
    expect(commands).toHaveLength(15);
    const help = renderHelpText().split("\n");
    const skill = renderSkillDoc();
    for (const usage of commands) {
      expect(help).toContain(`  ${usage}`);
      expect(skill).toContain(`\`${usage}\``);
    }
  });

  test("help, skill and agent-comms.md give the same agent flow", () => {
    const reference = readFileSync(new URL("../../../docs/architecture/agent-comms.md", import.meta.url), "utf8");
    const skill = renderSkillDoc();
    const help = renderHelpText();
    for (const lines of [PEER_FLOW, AGENT_FLOW, [AGENT_FLOW_ONE_STEP]]) {
      const block = ["```sh", ...lines, "```"].join("\n");
      expect(reference).toContain(block);
      expect(skill).toContain(block);
      expect(help).toContain(lines.join("\n"));
    }
  });
});

describe("CLI argument parser", () => {
  let seq = 0;
  const nextId = () => `req-${++seq}`;

  test("parses session create with agent alias, worktree place, config, and first_input", () => {
    seq = 0;
    const action = parseCliArgs(
      [
        "create",
        "fix",
        "flaky",
        "test",
        "--on",
        "dev-1",
        "--agent",
        "claude",
        "--new-worktree",
        "--worktree",
        "flaky",
        "--new-branch",
        "fix/flaky",
        "--base",
        "main",
        "--mode",
        "bypass",
        "--model",
        "opus",
        "--json",
      ],
      { resolveCwd, generateRequestId: nextId },
    );
    expect(action).toEqual({
      kind: "call",
      op: "session/create",
      params: {
        request_id: "req-1",
        device: "dev-1",
        agent: "claude-code",
        place: { cwd: "/repo/src", new_worktree: { name: "flaky", branch: { new: "fix/flaky", base: "main" } } },
        config: { mode: "bypass", model: "opus" },
        first_input: { input_id: "req-1", parts: [{ type: "text", text: "fix flaky test" }] },
      },
      meta: { json: true },
    });
  });

  test("parses ls, resume, send, read, answer, interrupt, close, worktree, repo, device, domain, backup, hub upgrade, audit, doctor", () => {
    seq = 0;
    expect(parseCliArgs(["ls", "--all", "--device", "d1", "--limit", "10"], { resolveCwd, generateRequestId: nextId })).toEqual({
      kind: "call",
      op: "session/list",
      params: { include_archived: true, device: "d1", limit: 10 },
      meta: { json: false },
    });
    expect(parseCliArgs(["resume", "s1", "--location", "new_branch", "--service", "none", "--request-id", "r9"], { resolveCwd, generateRequestId: nextId })).toEqual({
      kind: "call",
      op: "session/resume",
      params: { request_id: "r9", session: "s1", location: "new_branch", service: null },
      meta: { json: false },
    });
    expect(parseCliArgs(["send", "s1", "hello", "world"], { resolveCwd, generateRequestId: nextId })).toEqual({
      kind: "call",
      op: "session/prompt",
      params: { session: "s1", input_id: "s1:req-1", parts: [{ type: "text", text: "hello world" }] },
      meta: { json: false },
    });
    expect(parseCliArgs(["send", "s1", "steer", "--now", "--request-id", "in-6"], { resolveCwd, generateRequestId: nextId })).toEqual({
      kind: "send",
      call: {
        op: "session/prompt",
        params: { session: "s1", input_id: "s1:in-6", parts: [{ type: "text", text: "steer" }] },
      },
      session: "s1",
      now: true,
      meta: { json: false },
    });
    expect(parseCliArgs(["read", "s1", "--turns", "3", "--screen"], { resolveCwd, generateRequestId: nextId })).toEqual({
      kind: "call",
      op: "session/read",
      params: { session: "s1", turns: 3, screen: true },
      meta: { json: false },
    });
    expect(parseCliArgs(["read", "s1"], { resolveCwd, generateRequestId: nextId })).toEqual({ kind: "call", op: "session/read", params: { session: "s1", latest: true }, meta: { json: false } });
    expect(parseCliArgs(["answer", "s1", "ir-1:occ-2", "allow", "--persist"], { resolveCwd, generateRequestId: nextId })).toEqual({
      kind: "call",
      op: "interaction/respond",
      params: { session: "s1", interaction: "ir-1", occurrence: "occ-2", option: "allow", allow_persist: true, idempotency_key: "req-2" },
      meta: { json: false },
    });
    expect(parseCliArgs(["close", "s1"], { resolveCwd, generateRequestId: nextId })).toEqual({
      kind: "close",
      calls: [{ op: "session/close", session: "s1", params: { session: "s1", mode: "terminate", idempotency_key: "req-3" } }],
      meta: { json: false },
    });
    expect(parseCliArgs(["interrupt", "s1"], { resolveCwd, generateRequestId: nextId })).toEqual({
      kind: "call",
      op: "session/interrupt",
      params: { session: "s1", idempotency_key: "req-4" },
      meta: { json: false },
    });
    expect(parseCliArgs(["worktree", "rm", "wt-1", "--force"], { resolveCwd, generateRequestId: nextId })).toEqual({
      kind: "call",
      op: "worktree/remove",
      params: { worktree: "wt-1", cwd: "/repo/src", force: true },
      meta: { json: false },
    });
    expect(parseCliArgs(["repo", "add", "--device", "d1", "/srv/repo"], { resolveCwd, generateRequestId: nextId })).toEqual({
      kind: "call",
      op: "repo/add",
      params: { device: "d1", path: "/srv/repo" },
      meta: { json: false },
    });
    expect(parseCliArgs(["hub", "upgrade", "1.2.3"], { resolveCwd, generateRequestId: nextId })).toEqual({
      kind: "call",
      op: "update/start",
      params: { request_id: "req-5", version: "1.2.3" },
      meta: { json: false },
    });
    expect(parseCliArgs(["doctor", "--fix"], { resolveCwd, generateRequestId: nextId })).toMatchObject({ op: "doctor/run", params: { fix: true } });
    expect(parseCliArgs(["doctor", "--device", "d1"], { resolveCwd, generateRequestId: nextId })).toEqual({
      kind: "call",
      op: "doctor/run",
      params: { device: "d1" },
      meta: { json: false },
    });
  });

  test("cove call supports any CLI op (stripping _cove/ and injecting request_id) and rejects client-only ops", () => {
    seq = 0;
    expect(parseCliArgs(["call", "_cove/backup/run", "{}"], { resolveCwd, generateRequestId: nextId })).toEqual({
      kind: "call",
      op: "backup/run",
      params: { request_id: "req-1" },
      meta: { json: false },
    });
    expect(parseCliArgs(["call", "device/rename", '{"device":"d1","name":"new","version":1}'], { resolveCwd, generateRequestId: nextId })).toMatchObject({ kind: "call", op: "device/rename" });
    const clientOnly = parseCliArgs(["call", "device/rename", "{}"], { resolveCwd, generateRequestId: nextId });
    expect(clientOnly.kind).toBe("error");
    if (clientOnly.kind === "error") expect(clientOnly.exitCode).toBe(2);
    expect(parseCliArgs(["call", "session/subscribe", '{"session":"s1"}'], { resolveCwd, generateRequestId: nextId }).kind).toBe("error");

    const badParams = parseCliArgs(["ls", "--limit", "0"], { resolveCwd, generateRequestId: nextId });
    expect(badParams.kind).toBe("error");
  });
});

describe("CLI syntax from agent-comms.md", () => {
  const parse = (args: readonly string[]) => {
    let seq = 0;
    return parseCliArgs(args, { resolveCwd, generateRequestId: () => `r${++seq}` });
  };
  const meta = { json: false };
  const prompt = (inputId: string, text: string, wait = false) => ({
    op: "session/prompt",
    params: { ...(wait && { report_wait: true }), session: "s1", input_id: inputId, parts: [{ type: "text", text }] },
  });
  const cases: readonly { readonly name: string; readonly args: readonly string[]; readonly action: CliAction }[] = [
    { name: "create defaults", args: ["create"], action: { kind: "call", op: "session/create", params: { request_id: "r1", place: { cwd: "/repo/src" } }, meta } },
    {
      name: "create relative cwd",
      args: ["create", "--cwd", "../docs", "--agent", "claude"],
      action: { kind: "call", op: "session/create", params: { request_id: "r1", agent: "claude-code", place: { cwd: "/repo/docs" } }, meta },
    },
    {
      name: "create in a worktree by name",
      args: ["create", "--worktree", "fix-a"],
      action: { kind: "call", op: "session/create", params: { request_id: "r1", place: { cwd: "/repo/src", worktree: "fix-a" } }, meta },
    },
    {
      name: "create in a worktree of another directory's project",
      args: ["create", "--cwd", "../other", "--worktree", "fix-a"],
      action: { kind: "call", op: "session/create", params: { request_id: "r1", place: { cwd: "/repo/other", worktree: "fix-a" } }, meta },
    },
    {
      name: "create in a new worktree with the defaults",
      args: ["create", "--new-worktree"],
      action: { kind: "call", op: "session/create", params: { request_id: "r1", place: { cwd: "/repo/src", new_worktree: {} } }, meta },
    },
    {
      name: "create in a new worktree on an existing branch",
      args: ["create", "--new-worktree", "--worktree", "fix-a", "--branch", "origin/fix-a"],
      action: { kind: "call", op: "session/create", params: { request_id: "r1", place: { cwd: "/repo/src", new_worktree: { name: "fix-a", branch: { existing: "origin/fix-a" } } } }, meta },
    },
    {
      name: "worktree remove by name on the chosen device",
      args: ["worktree", "remove", "topic", "--on", "mini", "--cwd", "../other"],
      action: { kind: "call", op: "worktree/remove", params: { worktree: "topic", device: "mini", cwd: "/repo/other" }, meta },
    },
    {
      name: "worktree create with the defaults",
      args: ["worktree", "create"],
      action: { kind: "call", op: "worktree/create", params: { request_id: "r1", cwd: "/repo/src" }, meta },
    },
    {
      name: "worktree create on an existing branch",
      args: ["worktree", "create", "--name", "fix-a", "--branch", "origin/fix-a", "--request-id", "k"],
      action: { kind: "call", op: "worktree/create", params: { request_id: "k", cwd: "/repo/src", name: "fix-a", branch: { existing: "origin/fix-a" } }, meta },
    },
    {
      name: "worktree create on a new branch from a base elsewhere",
      args: ["worktree", "create", "--new-branch", "feat/x", "--base", "main", "--cwd", "../other", "--on", "mini"],
      action: { kind: "call", op: "worktree/create", params: { request_id: "r1", cwd: "/repo/other", device: "mini", branch: { new: "feat/x", base: "main" } }, meta },
    },
    {
      name: "worktree create from a base",
      args: ["worktree", "create", "--base", "v1"],
      action: { kind: "call", op: "worktree/create", params: { request_id: "r1", cwd: "/repo/src", branch: { base: "v1" } }, meta },
    },
    ...["a", "-code_9", "code-9_agent", "a".repeat(32)].map((name) => ({
      name: `create with name ${name}`,
      args: ["create", "--name", name],
      action: { kind: "call" as const, op: "session/create", params: { request_id: "r1", name, place: { cwd: "/repo/src" } }, meta },
    })),
    { name: "move a project", args: ["repo", "move", "second", "--before", "first"], action: { kind: "call", op: "repo/move", params: { workspace: "second", before: "first" }, meta } },
    { name: "unregister a project", args: ["repo", "remove", "ws"], action: { kind: "call", op: "repo/remove", params: { workspace: "ws" }, meta } },
    { name: "repo branches here", args: ["repo", "branches"], action: { kind: "call", op: "repo/branches", params: { cwd: "/repo/src" }, meta } },
    {
      name: "repo branches elsewhere",
      args: ["repo", "branches", "--query", "fix", "--cwd", "../other", "--on", "mini", "--limit", "2", "--after", "l:a"],
      action: { kind: "call", op: "repo/branches", params: { cwd: "/repo/other", device: "mini", query: "fix", limit: 2, after: "l:a" }, meta },
    },
    {
      name: "retry resume with a first input",
      args: ["resume", "s1", "continue", "--request-id", "same"],
      action: { kind: "call", op: "session/resume", params: { session: "s1", request_id: "same", first_input: { input_id: "same", parts: [{ type: "text", text: "continue" }] } }, meta },
    },
    { name: "ls by caller", args: ["ls", "--by", "me"], action: { kind: "call", op: "session/list", params: { by: "me" }, meta } },
    { name: "ls by session", args: ["ls", "--by", "s1", "--limit", "1"], action: { kind: "call", op: "session/list", params: { by: "s1", limit: 1 }, meta } },
    { name: "ls --all", args: ["ls", "--all"], action: { kind: "call", op: "session/list", params: { include_archived: true }, meta } },
    { name: "read --turns --screen", args: ["read", "s1", "--turns", "3", "--screen"], action: { kind: "call", op: "session/read", params: { session: "s1", turns: 3, screen: true }, meta } },
    { name: "send", args: ["send", "s1", "hello"], action: { kind: "call", ...prompt("s1:r1", "hello"), meta } },
    ...["", "--force is risky", "--json", "--", "--node-dir"].flatMap((text) => [
      { name: `query text ${JSON.stringify(text)}`, args: ["ls", "--query", text], action: { kind: "call" as const, op: "session/list", params: { query: text }, meta } },
      {
        name: `answer reason ${JSON.stringify(text)}`,
        args: ["answer", "s1", "r:o", "--reason", text],
        action: { kind: "call" as const, op: "interaction/respond", params: { session: "s1", interaction: "r", occurrence: "o", reason: text, idempotency_key: "r1" }, meta },
      },
      { name: `send text ${JSON.stringify(text)}`, args: ["send", "s1", "--", text], action: { kind: "call" as const, ...prompt("s1:r1", text), meta } },
    ]),
    { name: "quoted flag-like body", args: ["send", "s1", "--force is risky"], action: { kind: "call", ...prompt("s1:r1", "--force is risky"), meta } },
    { name: "send --now", args: ["send", "s1", "hello", "--now"], action: { kind: "send", call: prompt("s1:r1", "hello"), session: "s1", now: true, meta } },
    {
      name: "send --wait",
      args: ["send", "s1", "hello", "--wait"],
      action: { kind: "send", call: prompt("s1:r1", "hello", true), session: "s1", now: false, wait: { timeoutSeconds: CLI_WAIT_DEFAULT_TIMEOUT_S }, meta },
    },
    {
      name: "send --now --wait",
      args: ["send", "s1", "hello", "--now", "--wait"],
      action: { kind: "send", call: prompt("s1:r1", "hello", true), session: "s1", now: true, wait: { timeoutSeconds: CLI_WAIT_DEFAULT_TIMEOUT_S }, meta },
    },
    { name: "send --request-id", args: ["send", "s1", "hello", "--request-id", "u1"], action: { kind: "call", ...prompt("s1:u1", "hello"), meta } },
    {
      name: "send --cancel",
      args: ["send", "--cancel", "s1:r9"],
      action: { kind: "call", op: "input/cancel", params: { session: "s1", input_id: "s1:r9" }, meta },
    },
    { name: "wait --any --timeout", args: ["wait", "s1", "s2", "--any", "--timeout", "30"], action: { kind: "wait", sessions: ["s1", "s2"], any: true, timeoutSeconds: 30, meta } },
    { name: "interrupt", args: ["interrupt", "s1"], action: { kind: "call", op: "session/interrupt", params: { session: "s1", idempotency_key: "r1" }, meta } },
    { name: "rename", args: ["rename", "s1", "New", "title"], action: { kind: "call", op: "session/set_meta", params: { session: "s1", title: "New title", idempotency_key: "r1" }, meta } },
    {
      name: "close one",
      args: ["close", "s1"],
      action: { kind: "close", calls: [{ op: "session/close", session: "s1", params: { session: "s1", mode: "terminate", idempotency_key: "r1" } }], meta },
    },
    {
      name: "close several",
      args: ["close", "s1", "s2"],
      action: {
        kind: "close",
        calls: [
          { op: "session/close", session: "s1", params: { session: "s1", mode: "terminate", idempotency_key: "r1" } },
          { op: "session/close", session: "s2", params: { session: "s2", mode: "terminate", idempotency_key: "r2" } },
        ],
        meta,
      },
    },
    { name: "resume", args: ["resume", "s1"], action: { kind: "call", op: "session/resume", params: { request_id: "r1", session: "s1" }, meta } },
    {
      name: "create --wait",
      args: ["create", "fix", "it", "--on", "d1", "--agent", "claude", "--wait"],
      action: {
        kind: "create",
        call: {
          op: "session/create",
          params: {
            request_id: "r1",
            report_wait: true,
            device: "d1",
            agent: "claude-code",
            place: { cwd: "/repo/src" },
            first_input: { input_id: "r1", parts: [{ type: "text", text: "fix it" }] },
          },
        },
        wait: { timeoutSeconds: CLI_WAIT_DEFAULT_TIMEOUT_S },
        meta,
      },
    },
  ];
  for (const entry of cases) test(entry.name, () => expect(parse(entry.args)).toEqual(entry.action));

  const errors: readonly { readonly name: string; readonly args: readonly string[]; readonly message: string }[] = [
    ...["--device", "--workspace", "--subdir"].map((flag) => ({ name: `unknown create option ${flag}`, args: ["create", flag, "x"], message: `unknown flag: ${flag}` })),
    ...["--branch", "--new-branch", "--base"].map((flag) => ({ name: `create ${flag} without --new-worktree`, args: ["create", flag, "x"], message: "need --new-worktree" })),
    { name: "an existing branch and a base", args: ["create", "--new-worktree", "--branch", "a", "--base", "main"], message: "--branch checks out an existing branch" },
    { name: "worktree create on an existing branch and a new one", args: ["worktree", "create", "--branch", "a", "--new-branch", "b"], message: "--branch checks out an existing branch" },
    ...["Fix", "a/b", "-a", "a".repeat(65)].map((name) => ({ name: `worktree name ${name}`, args: ["worktree", "create", `--name=${name}`], message: "worktree/create" })),
    { name: "worktree create takes no positionals", args: ["worktree", "create", "fix-a"], message: "usage: cove worktree create" },
    { name: "repo remove requires a workspace", args: ["repo", "remove"], message: "usage: cove repo remove" },
    { name: "repo remove takes just one workspace", args: ["repo", "remove", "one", "two"], message: "usage: cove repo remove" },
    { name: "repo remove has no override", args: ["repo", "remove", "ws", "--force"], message: "unknown flag: --force" },
    { name: "cwd without value", args: ["create", "--cwd", "--wait"], message: "requires a value" },
    { name: "empty cwd", args: ["create", "--cwd="], message: "requires a value" },
    { name: "missing worktree name", args: ["create", "--worktree"], message: "requires a value" },
    { name: "missing reason", args: ["answer", "s1", "r:o", "--reason"], message: "requires a value" },
    { name: "missing query", args: ["ls", "--query"], message: "requires a value" },
    { name: "missing send body", args: ["send", "s1"], message: "requires message text" },
    ...["A", "a/b", "two words", "名字", "a".repeat(33)].map((name) => ({ name: `invalid session name ${name}`, args: ["create", "--name", name], message: "session/create" })),
    { name: "missing name", args: ["create", "--name"], message: "requires a value" },
    { name: "empty name", args: ["create", "--name="], message: "requires a value" },
    { name: "missing creator", args: ["ls", "--by"], message: "requires a value" },
    { name: "empty creator", args: ["ls", "--by="], message: "requires a value" },
    { name: "close several with --request-id", args: ["close", "s1", "s2", "--request-id", "r"], message: "--request-id is for closing one session" },
    { name: "create --wait without a task", args: ["create", "--on", "d1", "--agent", "claude", "--wait"], message: "create --wait needs the task text" },
    { name: "cancel without a session in the id", args: ["send", "--cancel", "in-5"], message: "send --cancel needs the incoming id" },
    { name: "cancel with text", args: ["send", "--cancel", "s1:in-5", "extra"], message: "usage: cove send --cancel" },
    { name: "cancel with --now", args: ["send", "--cancel", "s1:in-5", "--now"], message: "usage: cove send --cancel" },
    { name: "cancel with --request-id", args: ["send", "--cancel", "s1:in-5", "--request-id", "r"], message: "usage: cove send --cancel" },
    { name: "cancel with a session", args: ["send", "s1", "--cancel", "s1:in-5"], message: "usage: cove send --cancel" },
    { name: "--input-id is gone", args: ["send", "s1", "hello", "--input-id", "u1"], message: "unknown flag: --input-id" },
  ];
  for (const entry of errors) {
    test(`rejects ${entry.name}`, () => {
      const action = parse(entry.args);
      expect(action.kind).toBe("error");
      if (action.kind === "error") expect(action.message).toContain(entry.message);
    });
  }
});

describe("cove read output", () => {
  const tty = { json: false, isTTY: true };

  test("the default read prints the last reply, and several turns keep what was asked", () => {
    expect(formatCliSuccess("session/read", { session: "s1", turns: [{ id: "t1", user: ["fix it"], replies: ["fixed"] }] }, tty)).toBe("fixed\n");
    expect(
      formatCliSuccess(
        "session/read",
        {
          session: "s1",
          turns: [
            { id: "t1", user: ["first ask"], replies: ["first reply"] },
            { id: "t2", user: ["second ask"], replies: ["second reply"] },
          ],
        },
        tty,
      ),
    ).toBe("> first ask\nfirst reply\n\n> second ask\nsecond reply\n");
  });

  test("--screen prints the visible screen, then the reply", () => {
    expect(formatCliSuccess("session/read", { session: "s1", turns: [{ id: "t1", user: [], replies: ["done"] }], screen: { cols: 80, rows: 2, lines: ["$ make", "ok"] } }, tty)).toBe(
      "$ make\nok\ndone\n",
    );
  });
});

describe("worktree and branch tables", () => {
  const tty = { json: false, isTTY: true };
  const lines = (text: string) =>
    text
      .trimEnd()
      .split("\n")
      .map((line) => line.split(/\s+/).filter((cell) => cell !== ""));

  test("worktree ls prints a row per worktree under its project", () => {
    const repo = { id: "ws1", device: "d1", kind: "git", name: "cove", path: "/src/cove" };
    const trees = [
      { id: "wt1", name: "cove", path: "/src/cove", branch: "main", main: true, live_sessions: 0 },
      { id: "wt2", name: "quiet-otter", path: "/w/cove/quiet-otter", branch: "fix/login", main: false, live_sessions: 1 },
    ];
    const plain = { id: "ws2", device: "d1", kind: "dir", name: "notes", path: "/notes", worktrees: [] };
    expect(lines(formatCliSuccess("worktree/list", { items: [{ ...repo, worktrees: trees }, plain], cursor: "c" }, tty))).toEqual([
      ["WORKSPACE", "PROJECT", "WORKTREE", "BRANCH", "PATH"],
      ["ws1", "cove", "cove", "main", "/src/cove"],
      ["ws1", "cove", "quiet-otter", "fix/login", "/w/cove/quiet-otter"],
      ["ws2", "notes", "/notes"],
    ]);
  });

  test("repo branches prints each branch with its remote and worktree", () => {
    const items = [
      { name: "main", worktree: "wt1" },
      { name: "origin/dev", remote: "origin" },
    ];
    expect(lines(formatCliSuccess("repo/branches", { items }, tty))).toEqual([
      ["BRANCH", "REMOTE", "WORKTREE"],
      ["main", "wt1"],
      ["origin/dev", "origin"],
    ]);
  });
});

describe("cove wait output", () => {
  const tty = { json: false, isTTY: true };
  const item = { session: "s1", state: "idle", turn: "completed", pending_interactions: 0, pending_inputs: 0, settled: true };
  const timedOut = { session: "s1", state: "working", turn: "running", pending_interactions: 0, pending_inputs: 0, settled: false };

  test("only the newest turn's reply counts", () => {
    expect(replyOfNewestTurn({ turns: [{ replies: ["old reply"] }, { replies: [] }] })).toBeUndefined();
    expect(replyOfNewestTurn({ turns: [{ replies: ["old reply"] }, { replies: ["new reply"] }] })).toBe("new reply");
    expect(replyOfNewestTurn({})).toBeUndefined();
  });

  test("send/create --wait print the letter or session id, the state, the turn and a timeout", () => {
    expect(formatSendWait({ input_id: "s1:u1", state: "queued" }, { ...timedOut, state: "queued" }, true, tty)).toBe("s1:u1 queued running (still running)\n");
    expect(formatCreateWait({ session: { id: "s9" } }, { ...item, reply: "created" }, false, tty)).toBe("s9 idle completed\ncreated\n");
    const sent = JSON.parse(formatSendWait({ input_id: "s1:u1", state: "sending" }, item, false, { json: true, isTTY: false }));
    expect(sent).toMatchObject({ input: { input_id: "s1:u1" }, wait: { turn: "completed" }, timed_out: false });
    expect(sent.wait).not.toHaveProperty("reply");
  });
});

describe("cove read defaults", () => {
  test("asks for the last reply in every output mode and whole turns with --turns", async () => {
    const dir = makeShortTempDir("cv-read-");
    const transport = createBunUnixTransport();
    const calls: { op: string; params: unknown }[] = [];
    const server = new CliSocketServer({
      socketPath: cliSocketPath(dir),
      transport,
      control: {
        async requestCliCall(req) {
          calls.push({ op: req.op, params: req.params });
          return { session: "s1", turns: [{ id: "t1", user: ["question"], replies: ["answer"] }] };
        },
      },
    });
    await server.start();
    try {
      await runThinCli(["read", "s1"], { nodeDir: dir, isTTY: true }, { transport, writeOut: () => undefined });
      expect(calls[0]).toEqual({ op: "session/read", params: { session: "s1", latest: true } });

      await runThinCli(["read", "s1", "--screen"], { nodeDir: dir, isTTY: true }, { transport, writeOut: () => undefined });
      expect(calls[1]).toEqual({ op: "session/read", params: { session: "s1", screen: true, latest: true } });

      await runThinCli(["read", "s1", "--turns", "3"], { nodeDir: dir, isTTY: true }, { transport, writeOut: () => undefined });
      expect(calls[2]).toEqual({ op: "session/read", params: { session: "s1", turns: 3 } });

      await runThinCli(["read", "s1"], { nodeDir: dir, isTTY: false }, { transport, writeOut: () => undefined });
      expect(calls[3]).toEqual({ op: "session/read", params: { session: "s1", latest: true } });

      await runThinCli(["read", "s1", "--json"], { nodeDir: dir, isTTY: true }, { transport, writeOut: () => undefined });
      expect(calls[4]).toEqual({ op: "session/read", params: { session: "s1", latest: true } });

      for (const { isTTY, flags } of [
        { isTTY: true, flags: [] },
        { isTTY: false, flags: [] },
        { isTTY: true, flags: ["--json"] },
      ]) {
        const output: string[] = [];
        expect(await runThinCli(["read", "s1", "--turns", "1", ...flags], { nodeDir: dir, isTTY }, { transport, writeOut: (s) => output.push(s) })).toBe(0);
        expect(calls.at(-1)).toEqual({ op: "session/read", params: { session: "s1", turns: 1 } });
        if (isTTY && flags.length === 0) expect(output.join("")).toBe("> question\nanswer\n");
        else expect(JSON.parse(output.join("")).turns).toEqual([{ id: "t1", user: ["question"], replies: ["answer"] }]);
      }
    } finally {
      await server.stop();
    }
  });
});

describe("runThinCli end-to-end over CliSocketServer", () => {
  test("checks the local session id, formats JSON vs TTY tables and maps exit codes", async () => {
    const dir = makeShortTempDir("cv-cli-");
    const transport = createBunUnixTransport();

    const calls: unknown[] = [];
    let nextError: CliError | undefined;
    const server = new CliSocketServer({
      sessionAgent: (id) => (id === "sess-42" ? "echo" : undefined),
      socketPath: cliSocketPath(dir),
      transport,
      control: {
        async requestCliCall(req) {
          calls.push(req);
          if (nextError) {
            const err = nextError;
            nextError = undefined;
            throw new ControlRequestError(err);
          }
          if (req.op === "device/list") {
            return {
              items: [{ id: "dev-1", name: "mac-studio", platform: "macos", online: true, is_hub: false }],
              cursor: { epoch: "e1", seq: 1 },
            };
          }
          return { ok: true, op: req.op };
        },
      },
    });
    await server.start();

    try {
      // 1. Piped JSON output with a running session id.
      let out = "";
      let err = "";
      const code1 = await runThinCli(["device", "ls"], { nodeDir: dir, sessionId: "sess-42", isTTY: false }, { transport, writeOut: (s) => (out += s), writeErr: (s) => (err += s) });
      expect(code1).toBe(0);
      expect(err).toBe("");
      expect(JSON.parse(out).items[0].name).toBe("mac-studio");
      expect(calls[0]).toEqual({ identity: { kind: "session", session: "sess-42" }, op: "device/list", params: {} });

      // 2. Interactive TTY table output as the device itself (no session id).
      out = "";
      const code2 = await runThinCli(["device", "ls"], { nodeDir: dir, isTTY: true }, { transport, writeOut: (s) => (out += s), writeErr: (s) => (err += s) });
      expect(code2).toBe(0);
      expect(out).toContain("DEVICE");
      expect(out).toContain("mac-studio");
      expect(calls[1]).toEqual({ identity: { kind: "device" }, op: "device/list", params: {} });

      // 3. Unknown session id -> exit code 4 (invalid_credentials).
      err = "";
      const code3 = await runThinCli(["device", "ls"], { nodeDir: dir, sessionId: "unknown-session", isTTY: false }, { transport, writeOut: () => undefined, writeErr: (s) => (err += s) });
      expect(code3).toBe(4);
      expect(JSON.parse(err).error.name).toBe("invalid_credentials");

      // 4. result_unknown -> exit code 6 with request_id hint on TTY.
      nextError = { name: "result_unknown", retryable: false, message: "node disconnected", request_id: "req-99" };
      err = "";
      const code4 = await runThinCli(["backup", "run", "--request-id", "req-99"], { nodeDir: dir, isTTY: true }, { transport, writeOut: () => undefined, writeErr: (s) => (err += s) });
      expect(code4).toBe(6);
      expect(err).toContain("cove request get req-99");
      expect(calls[2]).toEqual({ identity: { kind: "device" }, op: "backup/run", params: { request_id: "req-99" } });
      nextError = undefined;
      const native = "ANTHROPIC_AUTH_TOKEN=synthetic-stdin-only";
      expect(
        await runThinCli(
          ["provider", "add", "--name", "Gateway", "--agent", "claude", "--env", "-", "--request-id", "register"],
          { nodeDir: dir, isTTY: false },
          { transport, readStdin: async () => native, writeOut: () => undefined },
        ),
      ).toBe(0);
      expect(calls.at(-1)).toEqual({ identity: { kind: "device" }, op: "provider/create", params: { request_id: "register", name: "Gateway", agent: "claude-code", config_text: native } });
    } finally {
      await server.stop();
    }

    // 5. Missing cli.sock -> exit code 5 (host_unreachable).
    let err = "";
    const missingCode = await runThinCli(["device", "ls"], { nodeDir: join(dir, "missing"), isTTY: false }, { transport, writeOut: () => undefined, writeErr: (s) => (err += s) });
    expect(missingCode).toBe(5);
    expect(JSON.parse(err).error.name).toBe("host_unreachable");
  });
});

describe("cove create --wait", () => {
  test("waits for the first turn through the session list and prints the reply", async () => {
    const dir = makeShortTempDir("cv-create-");
    const transport = createBunUnixTransport();
    const now = "2030-01-07T08:00:00.000Z";
    const clock = new FakeClock(Date.parse(now));
    const session = {
      id: "s9",
      agent: { id: "echo", name: "Echo", support: "supported" },
      source: "terminal",
      state: { presence: "live", activity: "idle", since: now, fresh: true },
      capabilities: {},
      created_at: now,
      updated_at: now,
      last_activity_at: now,
    };
    const view = {
      summary: { ...session, pending_interactions: 0, pending_inputs: 0, read_only: false, last_turn: { status: "completed", prompt: "task", reply: "created reply", ended_at: now } },
      device: "d1",
      created_by: { kind: "device", device: "d1" },
      branch_gone: false,
      opened_at: now,
    };
    const server = new CliSocketServer({
      socketPath: cliSocketPath(dir),
      transport,
      control: {
        async requestCliCall(req) {
          if (req.op === "session/create") return { session };
          if (req.op === "session/list") return { items: [view] };
          if (req.op === "session/read") return { session: "s9", turns: [{ id: "t1", user: ["task"], replies: ["created reply"] }] };
          throw new Error(`unexpected ${req.op}`);
        },
      },
    });
    await server.start();
    let out = "";
    let err = "";
    try {
      const code = await runThinCli(
        ["create", "task", "--on", "d1", "--agent", "echo", "--wait"],
        { nodeDir: dir, isTTY: false },
        {
          transport,
          clock,
          scheduler: new FakeScheduler(clock),
          writeOut: (text) => (out += text),
          writeErr: (text) => (err += text),
        },
      );
      expect(code).toBe(0);
      expect(err).toBe("");
      expect(JSON.parse(out)).toMatchObject({
        session: { id: "s9" },
        wait: { session: "s9", state: "idle", turn: "completed", reply: "created reply" },
        timed_out: false,
      });
    } finally {
      await server.stop();
    }
  });
});

test("agent_unavailable has the same guidance and reasons on the terminal and in JSON", () => {
  const error = { name: "agent_unavailable", retryable: false, agent: "claude-code", device: "dev1", reasons: ["auth_required"] };
  const hint = ERROR_GUIDE.agent_unavailable[1];
  const tty = { json: false, isTTY: true };
  expect(formatCliError(error, tty)).toBe(`cove: agent_unavailable (claude-code, dev1, auth_required)\nhint: ${hint}\n`);
  expect(JSON.parse(formatCliError(error, { ...tty, json: true }))).toEqual({ error, hint });
  expect(formatCliError({ name: error.name, data: { reasons: ["not_installed"] } }, tty)).toContain("(not_installed)");
  expect(formatCliError({ name: "unknown_failure" }, tty)).toBe("cove: unknown_failure\n");
});

describe("cove close's report", () => {
  test("one session and several give the same {items} shape; a partial failure keeps the others and exits with the first error", async () => {
    const dir = makeShortTempDir("cv-close-");
    const transport = createBunUnixTransport();
    const server = new CliSocketServer({
      socketPath: cliSocketPath(dir),
      transport,
      control: {
        async requestCliCall(req) {
          if (req.op !== "session/close") throw new Error(`unexpected ${req.op}`);
          const session = isJsonObject(req.params) && typeof req.params.session === "string" ? req.params.session : undefined;
          if (session === "bad") throw new ControlRequestError({ name: "not_found", retryable: false, message: "no session bad" });
          return {};
        },
      },
    });
    await server.start();
    const run = async (args: readonly string[]) => {
      let out = "";
      const code = await runThinCli(args, { nodeDir: dir, isTTY: false }, { transport, writeOut: (text) => (out += text), writeErr: () => undefined });
      return { code, out: JSON.parse(out) };
    };
    try {
      expect(await run(["close", "s1"])).toEqual({ code: 0, out: { items: [{ session: "s1", ok: true }] } });
      expect(await run(["close", "s1", "bad", "s2"])).toEqual({
        code: 3,
        out: {
          items: [
            { session: "s1", ok: true },
            { session: "bad", ok: false, hint: ERROR_GUIDE.not_found[1], error: { name: "not_found", retryable: false, message: "no session bad" } },
            { session: "s2", ok: true },
          ],
        },
      });
    } finally {
      await server.stop();
    }
  });
});

describe("cove send --now in one request", () => {
  const run = async (steerError: CliError): Promise<{ code: number; out: string; err: string }> => {
    const dir = makeShortTempDir("cv-now-");
    const transport = createBunUnixTransport();
    const server = new CliSocketServer({
      socketPath: cliSocketPath(dir),
      transport,
      control: {
        async requestCliCall(req) {
          if (req.op === "session/prompt") {
            expect(req.params).toMatchObject({ when_busy: "steer" });
            return { input_id: "s1:u1", state: "queued", replayed: false, now_refused: { name: steerError.name, message: steerError.message ?? "" } };
          }
          if (req.op === "session/get") throw new ControlRequestError(steerError);
          throw new Error(`unexpected ${req.op}`);
        },
      },
    });
    await server.start();
    let out = "";
    let err = "";
    try {
      const code = await runThinCli(["send", "s1", "hello", "--now"], { nodeDir: dir, isTTY: false }, { transport, writeOut: (s) => (out += s), writeErr: (s) => (err += s) });
      return { code, out, err };
    } finally {
      await server.stop();
    }
  };

  test("reports the queued letter with the reason it was not steered in", async () => {
    const { code, out, err } = await run({ name: "not_idle", retryable: false, message: "the agent is not free" });
    expect(code).toBe(0);
    expect(err).toBe("");
    expect(JSON.parse(out)).toEqual({ input_id: "s1:u1", state: "queued", replayed: false, now_refused: { name: "not_idle", message: "the agent is not free" } });
  });

  test("explains why a group cannot be cancelled individually", () => {
    expect(formatCliError({ name: "input_not_editable" }, { json: false, isTTY: true })).toContain("whole queue");
  });
});

test("delegation reporting validates on and off, independently of waiting", () => {
  const parse = (...args: string[]) => parseCliArgs(args, { resolveCwd, generateRequestId: () => "id" });
  expect(parse("create", "task", "--report", "off")).toMatchObject({ params: { report: false } });
  expect(parse("send", "s", "task", "--report", "on", "--wait")).toMatchObject({ call: { params: { report: true, report_wait: true } } });
  expect(parse("send", "s", "task", "--report", "off")).toMatchObject({ params: { report: false } });
  expect(parse("send", "--cancel", "s:id", "--report", "on")).toMatchObject({ kind: "error" });
  expect(parse("create", "task", "--report", "yes")).toMatchObject({ kind: "error" });
  expect(renderSkillDoc()).toContain("--report on|off");
});
