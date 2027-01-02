/**
 * Codex's terminal decoder: every record type of the recordings is in the
 * adapter's tables, decoding is deterministic, and the rules the recordings
 * rest on, on records built after them.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { decoderName, lastIndex, resolveProfile } from "@agent-bridge/adapter";
import { blankSession, decodeSnapshot } from "@agent-bridge/conformance";
import { type ItemBody, type RawRecord, RawRecordSchema, rawRecordText } from "@agent-bridge/protocol";

import { cellCalls, codex, codexDecoder, HOOK_EVENTS, ITEM_TYPES, LINE_TYPES, lineKey, parseApplyPatch } from "../src/index.js";

const FIXTURES = join(import.meta.dir, "..", "..", "..", "fixtures", "codex");
const VERSION = readdirSync(FIXTURES).sort().at(-1)!;
const scenarios = readdirSync(join(FIXTURES, VERSION), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const raw = (scenario: string): RawRecord[] =>
  readFileSync(join(FIXTURES, VERSION, scenario, "raw.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => RawRecordSchema.parse(JSON.parse(l)));

function decode(records: readonly RawRecord[]) {
  const profile = resolveProfile(codex, { form: "terminal", agent_version: VERSION });
  const decoder = codex.forms.terminal.decoder({ profile, name: decoderName(codex, "terminal") });
  return decodeSnapshot(decoder, blankSession("s", "terminal", { id: "codex", support: "supported" }), records);
}

// ------------------------------------------------------------------ records built after the recordings

const THREAD = "01a20000-0000-7000-8000-000000000001";
const FILE = `/path/to/user/.codex/sessions/2026/12/01/rollout-2026-12-01T04-00-00-${THREAD}.jsonl`;
const SEGMENT = `/path/to/user/.codex/sessions/2026/12/01/rollout-2026-12-01T04-01-00-${THREAD}_01a20000-0000-7000-8000-0000000000ff.jsonl`;

class Log {
  records: RawRecord[] = [];
  #ordinal = 0;
  constructor(readonly file = FILE) {}
  #ms = Date.UTC(2026, 11, 1, 4);
  #at(): string {
    this.#ms += 100;
    return new Date(this.#ms).toISOString();
  }
  line(type: string, payload: object, file = this.file, ordinal = this.#ordinal++): this {
    const at = this.#at();
    this.records.push({
      seq: this.records.length + 1,
      channel: "transcript",
      observed_at: at,
      data: { text: JSON.stringify({ timestamp: at, ordinal, type, payload }) },
      file: { path: file, offset: this.records.length * 100 },
    } as RawRecord);
    return this;
  }
  event(payload: object, file?: string): this {
    return this.line("event_msg", payload, file);
  }
  hook(event: string, payload: object = {}): this {
    this.records.push({
      seq: this.records.length + 1,
      channel: "hook",
      observed_at: this.#at(),
      label: event,
      data: { text: JSON.stringify({ session_id: THREAD, transcript_path: FILE, hook_event_name: event, ...payload }) },
    } as RawRecord);
    return this;
  }
  input(kind: string, data: object): this {
    this.records.push({ seq: this.records.length + 1, channel: "input", observed_at: this.#at(), label: kind, data: { text: JSON.stringify({ kind, ...data }) } } as RawRecord);
    return this;
  }
  /** A turn with a prompt and an answer. */
  turn(id: string, prompt: string, answer: string): this {
    return this.event({ type: "task_started", turn_id: id, turn_attribution: { turn_trigger: "user" } })
      .event({ type: "item_completed", turn_id: id, item: { type: "UserMessage", id: `u-${id}`, content: [{ type: "text", text: prompt }] } })
      .event({ type: "item_completed", turn_id: id, item: { type: "AgentMessage", id: `a-${id}`, content: [{ type: "Text", text: answer }], phase: "final_answer" } })
      .event({ type: "task_complete", turn_id: id });
  }
}

const meta = (log: Log) => log.line("session_meta", { id: THREAD, session_id: THREAD, cwd: "/path/to/repo", source: "cli" });

test("every record type in the recordings is in the adapter's tables", () => {
  const unknown = new Set<string>();
  for (const scenario of scenarios) {
    for (const record of raw(scenario)) {
      const text = rawRecordText(record);
      if (record.channel === "hook" && !(record.label! in HOOK_EVENTS)) unknown.add(`hook ${record.label}`);
      if (record.channel !== "transcript" || text === undefined) continue;
      if (record.label === "file_reset" || record.label === "imported" || record.label === "record_dropped" || record.label === "base_read") continue;
      const line = JSON.parse(text) as { type?: string; payload?: { type?: string; item?: { type?: string } } };
      const key = lineKey(line as never);
      if (!(key in LINE_TYPES)) unknown.add(`line ${key}`);
      if (line.payload?.type === "item_completed" && !(String(line.payload.item?.type) in ITEM_TYPES)) unknown.add(`item ${line.payload.item?.type}`);
    }
  }
  expect([...unknown]).toEqual([]);
});

test("decoding the same records twice gives the same timeline", () => {
  for (const scenario of scenarios) {
    const a = decode(raw(scenario));
    const b = decode(raw(scenario));
    expect(JSON.stringify(b.items)).toBe(JSON.stringify(a.items));
  }
});

test("a recorded async question survives the tool receipt that reuses its id", () => {
  const s = decode(raw("question"));
  const tool = s.items.find((i) => i.body.type === "tool_call" && i.body.name === "request_user_input_async")!;
  const items = s.items.filter((i) => i.turn === tool.turn);
  const messages = items.filter((i) => i.body.type === "agent_message");
  expect(messages).toHaveLength(1);
  expect(messages[0]!.id).not.toBe(tool.id);
  expect(messages[0]!.body).toEqual({
    type: "agent_message",
    delivery: "async",
    text: "Which color do you prefer?\n- Red\n- Blue",
    questions: [{ title: "Which color do you prefer?", options: ["Red", "Blue"] }],
  });
  expect(tool.body).toMatchObject({ status: "completed" });
  expect(items.some((i) => i.body.type === "interaction")).toBe(false);
});

test("async notices and several free-text questions leave a running turn open", () => {
  const log = meta(new Log()).event({ type: "task_started", turn_id: "t" });
  const deliver = (id: string, fields: object) => log.event({ type: "item_completed", turn_id: "t", item: { type: "AgentMessage", id, phase: "final_answer", delivery: "async", ...fields } });
  deliver("note", { content: [{ type: "Text", text: "Still working" }] });
  deliver("q", { questions: [{ title: "Where?" }, null, { title: "When?", options: ["Now", false, "Later"] }] });
  const s = decode(log.records);
  expect(s.turns[0]?.status).toBe("running");
  expect(s.interactions).toHaveLength(0);
  expect(s.items.map((i) => i.body)).toEqual([
    { type: "agent_message", delivery: "async", text: "Still working" },
    { type: "agent_message", delivery: "async", text: "Where?\n\nWhen?", questions: [{ title: "Where?" }, { title: "When?", options: ["Now", "Later"] }] },
  ]);
});

test("the nested calls of an exec cell, from its code", () => {
  expect(cellCalls('const r = await tools.exec_command({cmd:"echo tool-call-ok"});\ntext(r.output);\n')).toEqual([{ tool: "exec_command", cmd: "echo tool-call-ok" }]);
  expect(cellCalls(`const r = await tools.exec_command({"cmd":"printf 'hello\\\\n' > hello.txt","workdir":"/path/to/repo"});`)).toEqual([
    { tool: "exec_command", cmd: "printf 'hello\\n' > hello.txt", workdir: "/path/to/repo" },
  ]);
  expect(cellCalls('await tools.apply_patch("*** Begin Patch\\n*** Add File: a.txt\\n+hi\\n*** End Patch");')).toEqual([
    { tool: "apply_patch", patch: "*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch" },
  ]);
  expect(cellCalls("const p = `*** Begin Patch\n*** Add File: b.txt\n+ok\n*** End Patch`;\nawait tools.apply_patch(p);")).toEqual([
    { tool: "apply_patch", patch: "*** Begin Patch\n*** Add File: b.txt\n+ok\n*** End Patch" },
  ]);
  expect(cellCalls('const p = ["*** Begin Patch", "*** Delete File: c.txt", "*** End Patch"].join("\\n");\nawait tools.apply_patch(p);')).toEqual([
    { tool: "apply_patch", patch: "*** Begin Patch\n*** Delete File: c.txt\n*** End Patch" },
  ]);
  expect(cellCalls('await tools.apply_patch({input:"*** Begin Patch\\n*** Delete File: d.txt\\n*** End Patch"});')).toEqual([
    { tool: "apply_patch", patch: "*** Begin Patch\n*** Delete File: d.txt\n*** End Patch" },
  ]);
  expect(cellCalls("const r = await tools.mcp__form__ask_details({});")).toEqual([{ tool: "mcp__form__ask_details" }]);
  expect(cellCalls('const a = await tools.exec_command({cmd:"ls"}); const b = await tools.exec_command({cmd:"pwd"});').map((c) => c.cmd)).toEqual(["ls", "pwd"]);
  expect(cellCalls("text(ALL_TOOLS.map((t) => t.name));")).toEqual([]);
});

describe("turns and items", () => {
  test("progress, redacted reasoning, summary and final answer retain distinct bodies and host links", () => {
    const log = meta(new Log()).event({ type: "task_started", turn_id: "t1" });
    const item = (data: object) => log.event({ type: "item_completed", turn_id: "t1", item: data });
    item({ type: "AgentMessage", id: "a", phase: "commentary", content: [{ type: "Text", text: "checking" }] });
    item({ type: "Reasoning", id: "r", summary_text: [], raw_content: ["not displayed"] });
    item({ type: "Reasoning", id: "s", summary_text: ["first", "second"] });
    const literal = "\n`[code](sandbox:/a)` [web](https://example.org/sandbox:/b) [remote](sandbox://host/c)\n~~~\n[x](sandbox:/x)\n~~~";
    item({ type: "AgentMessage", id: "b", phase: "final_answer", content: [{ type: "Text", text: `[notes](sandbox:/tmp/a%20b#L5)\n[x]: sandbox:/tmp/c${literal}` }] });
    expect(decode(log.records).items.map((i) => i.body)).toEqual([
      { type: "agent_message", phase: "commentary", text: "checking" },
      { type: "reasoning", summary: true, redacted: true },
      { type: "reasoning", summary: true, text: "first\n\nsecond" },
      { type: "agent_message", phase: "final", text: `[notes](file:///tmp/a%20b#L5)\n[x]: file:///tmp/c${literal}` },
    ]);
  });
  test("a turn: the user message, the answer; a second user message in a running turn joined it", () => {
    const log = meta(new Log())
      .input("prompt", { input_id: "first", text: "run it" })
      .input("steer", { input_id: "second", text: "also this" })
      .event({ type: "task_started", turn_id: "t1", turn_attribution: { turn_trigger: "user" } })
      .event({ type: "item_completed", turn_id: "t1", item: { type: "UserMessage", id: "u1", content: [{ type: "text", text: "run it" }] } })
      .event({ type: "item_completed", turn_id: "t1", item: { type: "UserMessage", id: "u2", content: [{ type: "text", text: "also this" }] } })
      .event({ type: "item_completed", turn_id: "t1", item: { type: "AgentMessage", id: "a1", content: [{ type: "Text", text: "done" }], phase: "final_answer" } })
      .event({ type: "task_complete", turn_id: "t1", duration_ms: 1200 });
    const s = decode(log.records);
    expect(s.turns.map((t) => [t.id, t.status, t.duration_ms])).toEqual([["t1", "completed", 1200]]);
    expect(s.turns[0]?.input).toBe("first");
    expect(s.items.slice(0, 2)).toMatchObject([{ body: { origin: "client", input_id: "first" } }, { body: { origin: "client", input_id: "second" } }]);
    expect(s.items.map((i) => [i.body.type, (i.body as { delivery?: string }).delivery ?? (i.body as { phase?: string }).phase])).toEqual([
      ["user_message", "prompt"],
      ["user_message", "steer"],
      ["agent_message", "final"],
    ]);
  });

  test("an exec cell is one call: its command and output from the nested call, failed when the command failed", () => {
    const log = meta(new Log())
      .event({ type: "task_started", turn_id: "t1" })
      .line("response_item", {
        type: "custom_tool_call",
        name: "exec",
        call_id: "c1",
        input: 'await tools.exec_command({cmd:"cat missing.txt"});',
        internal_chat_message_metadata_passthrough: { turn_id: "t1" },
      })
      .hook("PreToolUse", { turn_id: "t1", tool_name: "Bash", tool_input: { command: "cat missing.txt" }, tool_use_id: "exec-1" })
      .hook("PostToolUse", { turn_id: "t1", tool_name: "Bash", tool_input: { command: "cat missing.txt" }, tool_response: "no such file\n", tool_use_id: "exec-1" })
      .event({
        type: "item_completed",
        turn_id: "t1",
        item: {
          type: "CommandExecution",
          id: "exec-1",
          command: ["/bin/sh", "-lc", "cat missing.txt"],
          cwd: "file:///path/to/repo",
          status: "failed",
          aggregated_output: "no such file\n",
          exit_code: 1,
          duration: { secs: 0, nanos: 5_000_000 },
        },
      })
      .line("response_item", {
        type: "custom_tool_call_output",
        call_id: "c1",
        output: [
          { type: "input_text", text: "Script completed\nWall time 0.1 seconds\nOutput:\n" },
          { type: "input_text", text: "no such file\n" },
        ],
      });
    const tool = decode(log.records).items.find((i) => i.id === "c1")!.body as Record<string, unknown>;
    expect([tool.kind, tool.title, tool.status, tool.error, (tool.output as { text: string }).text]).toEqual(["execute", "Run cat missing.txt", "failed", "exit code 1", "no such file"]);
    expect(tool.content).toEqual([{ type: "command", command: "cat missing.txt", exit_code: 1, output: { text: "no such file", bytes: 12 }, cwd: { path: "." } }]);
  });

  test("a command that goes on after its cell ended runs in the background until its result", () => {
    const log = meta(new Log())
      .event({ type: "task_started", turn_id: "t1" })
      .line("response_item", { type: "custom_tool_call", name: "exec", call_id: "c1", input: 'await tools.exec_command({cmd:"sleep 40", yield_time_ms:1000});' })
      .hook("PreToolUse", { turn_id: "t1", tool_name: "Bash", tool_input: { command: "sleep 40" }, tool_use_id: "exec-1" })
      .line("response_item", { type: "custom_tool_call_output", call_id: "c1", output: [{ type: "input_text", text: "Script completed\nWall time 1.0 seconds\nOutput:\n" }] })
      .event({ type: "task_complete", turn_id: "t1" });
    const during = decode(log.records);
    expect([during.session.state.background?.count, (during.items.find((i) => i.id === "c1")!.body as { background?: boolean }).background]).toEqual([1, true]);
    log.event({
      type: "item_completed",
      turn_id: "t1",
      item: { type: "CommandExecution", id: "exec-1", command: ["/bin/sh", "-lc", "sleep 40"], status: "completed", aggregated_output: "", exit_code: 0 },
    });
    expect(decode(log.records).session.state.background).toMatchObject({ count: 0, tasks: [], ended: [{ id: "exec-1", command: "sleep 40", tool_call: "c1", status: "completed", exit_code: 0 }] });
  });

  test("a sub-agent's file: its copy of the parent's history is left out, its own lines hang under the call that spawned it", () => {
    const sub = "01a20000-0000-7000-8000-0000000000aa";
    const subFile = `/path/to/user/.codex/sessions/2026/12/01/rollout-2026-12-01T04-00-30-${sub}.jsonl`;
    const log = meta(new Log())
      .event({ type: "task_started", turn_id: "t1" })
      .line("response_item", { type: "function_call", name: "spawn_agent", call_id: "spawn-1", arguments: '{"task_name":"echo"}' })
      .event({ type: "item_completed", turn_id: "t1", item: { type: "SubAgentActivity", id: "spawn-1", kind: "started", agent_thread_id: sub, agent_path: "/root/echo" } });
    const sublines: [string, object][] = [
      ["session_meta", { id: sub, session_id: THREAD, subagent_history_start_ordinal: 2 }],
      ["event_msg", { type: "item_completed", item: { type: "AgentMessage", id: "copied", content: [{ type: "Text", text: "the parent's" }] } }],
      ["event_msg", { type: "item_completed", item: { type: "AgentMessage", id: "own", content: [{ type: "Text", text: "from-subagent" }] } }],
    ];
    sublines.forEach(([type, payload], ordinal) => {
      log.records.push({
        seq: log.records.length + 1,
        channel: "transcript",
        observed_at: "2026-12-01T04:00:31.000Z",
        label: `subagent:${sub}`,
        data: { text: JSON.stringify({ timestamp: "2026-12-01T04:00:31.000Z", ordinal, type, payload }) },
        file: { path: subFile, offset: ordinal * 100 },
      } as RawRecord);
    });
    const items = decode(log.records).items;
    expect(items.find((i) => i.id === "copied")).toBeUndefined();
    const own = items.find((i) => i.id === "own")!;
    expect([own.parent, own.actor]).toEqual(["spawn-1", { kind: "subagent", id: sub, name: "echo" }]);
  });
});

describe("background commands in exec cells", () => {
  const failed = "Script failed\nWall time 0.1 seconds\nOutput:\n";
  const completed = "Script completed\nWall time 0.1 seconds\nOutput:\n";
  const rejected = 'Script error:\nexec_command failed: CreateProcess { message: "Rejected(\\"`/bin/zsh -lc \'echo denied\'` rejected: blocked by policy\\")" }';
  const cell = (...commands: string[]) => {
    const calls = commands.map((cmd) => `tools.exec_command(${JSON.stringify({ cmd, yield_time_ms: 100 })})`);
    const input = calls.length === 1 ? `await ${calls[0]}` : `await Promise.all([${calls.join(", ")}])`;
    const log = meta(new Log()).event({ type: "task_started", turn_id: "t1" }).line("response_item", { type: "custom_tool_call", name: "exec", call_id: "c1", input });
    for (const [i, command] of commands.entries()) log.hook("PreToolUse", { turn_id: "t1", tool_name: "Bash", tool_input: { command }, tool_use_id: `exec-${i + 1}` });
    return log;
  };
  const finish = (log: Log, blocks: string[], via = "exec") => {
    const output = blocks.map((text) => ({ type: "input_text", text }));
    if (via === "wait") {
      log
        .line("response_item", { type: "custom_tool_call_output", call_id: "c1", output: [{ type: "input_text", text: "Script running with cell ID 1\nWall time 0.1 seconds\nOutput:\n" }] })
        .line("response_item", { type: "function_call", name: "wait", call_id: "w1", arguments: '{"cell_id":"1"}' })
        .line("response_item", { type: "function_call_output", call_id: "w1", output });
    } else log.line("response_item", { type: "custom_tool_call_output", call_id: "c1", output });
    log.event({ type: "task_complete", turn_id: "t1" });
    return decode(log.records);
  };
  const completeCommand = (log: Log, id: string, command: string, exitCode = 0, output = "done") =>
    log.event({
      type: "item_completed",
      turn_id: "t1",
      item: { type: "CommandExecution", id, command: ["/bin/sh", "-lc", command], status: exitCode ? "failed" : "completed", aggregated_output: output, exit_code: exitCode },
    });

  test.each(["exec", "wait"])("a launch rejected at %s leaves a failed call and no background task on replay", (via) => {
    const log = cell("echo denied");
    const snap = finish(log, [failed, rejected], via);
    expect(snap.items).toMatchObject([{ id: "c1", final: true, body: { status: "failed", error: rejected, content: [{ command: "echo denied" }] } }]);
    expect(snap.items[0]!.body).not.toHaveProperty("background");
    expect(snap.session.state.background).toBeUndefined();
    expect(decode(log.turn("t2", "next", "ok").records).session.state.background).toBeUndefined();
  });

  test.each(["exec", "wait"])("a parallel rejection at %s keeps the other command until its late result", (via) => {
    const log = cell("echo denied", "cat gate");
    const snap = finish(log, [failed, '{"session_id":123}\n', rejected], via);
    expect(snap.session.state.background).toMatchObject({ count: 1, tasks: [{ id: "exec-2", command: "cat gate", status: "running" }] });
    expect(snap.items[0]!.body).toMatchObject({ status: "failed", background: true });
    const done = decode(completeCommand(log, "exec-2", "cat gate").records);
    expect(done.session.state.background).toMatchObject({ count: 0, tasks: [], ended: [{ id: "exec-2", status: "completed", last_line: "done" }] });
    expect(done.items[0]!.body).toMatchObject({ status: "failed", error: expect.stringContaining(rejected) });
  });

  test("a late nonzero exit belongs to the running sibling and preserves the launch error", () => {
    const log = cell("cat gate", "echo denied");
    const error = rejected.replaceAll("`", "");
    expect(finish(log, [failed, error]).session.state.background?.tasks).toMatchObject([{ id: "exec-1" }]);
    const done = decode(completeCommand(log, "exec-1", "cat gate", 2).records);
    expect(done.session.state.background?.ended).toMatchObject([{ id: "exec-1", status: "failed", exit_code: 2 }]);
    expect(done.items[0]!.body).toMatchObject({ status: "failed", error });
  });

  test("a rejection without a unique matching launch keeps potentially live commands", () => {
    for (const commands of [["echo denied", "echo denied"], ["echo", "cat gate"], ["cat gate"]]) {
      const snap = finish(cell(...commands), [failed, rejected]);
      expect(snap.session.state.background?.tasks?.map((t) => t.command)).toEqual(commands);
    }
  });

  test("a rejection without a readable command identifies only a sole pending launch", () => {
    const brief = 'Script error:\nexec_command failed: CreateProcess { message: "Rejected(...)" }';
    expect(finish(cell("ls"), [failed, rejected.replace("'echo denied'", "ls")]).session.state.background).toBeUndefined();
    expect(finish(cell("echo denied"), [failed, brief]).session.state.background).toBeUndefined();
    expect(finish(cell("cat gate", "echo denied"), [failed, brief]).session.state.background?.count).toBe(2);
    const partial = cell("cat gate", "echo denied");
    partial.records.pop(); // No PreToolUse for the second call in a partial rollout.
    expect(finish(partial, [failed, brief]).session.state.background?.tasks).toMatchObject([{ id: "exec-1" }]);
  });

  test("a missing hook for a computed command keeps the matching live command until its result", () => {
    const input = 'const build = () => "echo denied"; await Promise.all([tools.exec_command({cmd:"echo denied"}), tools.exec_command({cmd:build()})])';
    const log = meta(new Log())
      .event({ type: "task_started", turn_id: "t1" })
      .line("response_item", { type: "custom_tool_call", name: "exec", call_id: "c1", input })
      .hook("PreToolUse", { turn_id: "t1", tool_name: "Bash", tool_input: { command: "echo denied" }, tool_use_id: "exec-1" });
    expect(finish(log, [failed, rejected]).session.state.background?.tasks).toMatchObject([{ id: "exec-1", status: "running" }]);
    const done = decode(completeCommand(log, "exec-1", "echo denied").records);
    expect(done.session.state.background).toMatchObject({ count: 0, ended: [{ id: "exec-1", status: "completed" }] });
    expect(done.items[0]!.body).toMatchObject({ status: "failed", error: rejected });
  });

  test("extra hooks from another command cannot cover a missing duplicate launch", () => {
    const input = 'for (let i = 0; i < 2; i++) await tools.exec_command({cmd:"pwd"}); await Promise.all([tools.exec_command({cmd:"echo denied"}), tools.exec_command({cmd:"echo denied"})])';
    const log = meta(new Log()).event({ type: "task_started", turn_id: "t1" }).line("response_item", { type: "custom_tool_call", name: "exec", call_id: "c1", input });
    for (const id of ["exec-1", "exec-2"]) {
      log.hook("PreToolUse", { turn_id: "t1", tool_name: "Bash", tool_input: { command: "pwd" }, tool_use_id: id });
      completeCommand(log, id, "pwd");
    }
    log.hook("PreToolUse", { turn_id: "t1", tool_name: "Bash", tool_input: { command: "echo denied" }, tool_use_id: "exec-3" });
    expect(finish(log, [failed, rejected]).session.state.background?.tasks).toMatchObject([{ id: "exec-3", status: "running" }]);
  });

  test("a nested shell argument in the rejected command cannot identify its sibling", () => {
    const command = "sh -c 'cat gate' && echo done";
    const nested = rejected.replace("'echo denied'", `"${command}"`);
    const snap = finish(cell("cat gate", command), [failed, nested]);
    expect(snap.session.state.background?.tasks?.map((t) => t.id)).toContain("exec-1");
  });

  test("printed rejection text, script exceptions and other tool errors leave yielded work alone", () => {
    for (const blocks of [
      [completed, rejected],
      ["Script failed", rejected],
      [failed + rejected],
      [failed, rejected, "Script error:\nTypeError: bad input"],
      [failed, `stdout\n${rejected}`],
      [failed, "Script error:\nexec_command failed: timed out"],
      [failed, 'Script error:\nexec_command failed: CreateProcess { message: "other failure" }'],
      [failed, "Script error:\napply_patch verification failed: missing file"],
    ]) {
      const snap = finish(cell("echo denied"), blocks);
      expect(snap.session.state.background).toMatchObject({ count: 1, tasks: [{ id: "exec-1", status: "running" }] });
    }
  });

  test("a successful wait keeps both commands until their own results, even in reverse order", () => {
    const log = cell("cat a", "cat b");
    const snap = finish(log, [completed], "wait");
    expect(snap.session.state.background?.tasks?.map((t) => t.id)).toEqual(["exec-1", "exec-2"]);
    expect(decode(completeCommand(log, "exec-2", "cat b").records).session.state.background).toMatchObject({ count: 1, tasks: [{ id: "exec-1" }] });
    expect(decode(completeCommand(log, "exec-1", "cat a").records).session.state.background?.count).toBe(0);
  });

  test("a sibling's nonzero exit and output do not hide a yielded command or lose the failure when it finishes", () => {
    const log = cell("cat gate", "cat missing");
    completeCommand(log, "exec-2", "cat missing", 1, rejected);
    const snap = finish(log, [completed, rejected]);
    expect(snap.session.state.background).toMatchObject({ count: 1, tasks: [{ id: "exec-1", status: "running" }] });
    expect(snap.items[0]!.body).toMatchObject({ status: "failed", error: "exit code 1" });
    expect(decode(completeCommand(log, "exec-1", "cat gate").records).items[0]!.body).toMatchObject({ status: "failed", error: "exit code 1" });
  });
});

describe("rewinds", () => {
  test("a new segment that keeps a prefix of the thread: the turns from its end on are gone", () => {
    const log = meta(new Log()).turn("t1", "one", "one").turn("t2", "two", "two");
    const end = (JSON.parse(rawRecordText(log.records.find((r) => rawRecordText(r)?.includes('"turn_id":"t2"'))!)!) as { ordinal: number }).ordinal;
    log.line("session_meta", { id: THREAD, session_id: THREAD, history_base: { thread_id: THREAD, end_ordinal_exclusive: end } }, SEGMENT, end);
    const s = decode(log.records);
    expect(s.turns.map((t) => t.id)).toEqual(["t1"]);
  });

  test("a client's rewind the bridge carried out goes at once; the segment that follows changes nothing more", () => {
    const log = meta(new Log()).turn("t1", "one", "one").turn("t2", "two", "two").input("rewind", { action: "done", to: "t2" });
    expect(decode(log.records).turns.map((t) => t.id)).toEqual(["t1"]);
    log.line("session_meta", { id: THREAD, session_id: THREAD, history_base: { thread_id: THREAD, end_ordinal_exclusive: 5 } }, SEGMENT, 5);
    expect(decode(log.records).turns.map((t) => t.id)).toEqual(["t1"]);
  });
});

describe("a fork's history", () => {
  const PARENT = "01a20000-0000-7000-8000-0000000000aa";
  const PARENT_FILE = `/path/to/user/.codex/sessions/2026/12/01/rollout-2026-12-01T03-00-00-${PARENT}.jsonl`;
  /** The parent's file, two turns; and the fork's own first records (its file refers to the parent's up to `end`). */
  const forked = () => {
    const parent = new Log(PARENT_FILE);
    parent.line("session_meta", { id: PARENT, session_id: PARENT }).turn("p1", "one", "one").turn("p2", "two", "two");
    const end = parent.records.length;
    const fork = new Log();
    fork
      .hook("SessionStart", { source: "startup" })
      .line("session_meta", { id: THREAD, session_id: THREAD, forked_from_id: PARENT, history_base: { thread_id: PARENT, end_ordinal_exclusive: end } }, FILE, end);
    fork.turn("t3", "three", "three");
    return { parent, fork };
  };
  /** The bridge's reads of the parent's file for the fork, as it stores them. */
  const based = (fork: Log, parent: Log, read = true): RawRecord[] => {
    const lines = parent.records.map((r) => ({ ...r, label: `base:${PARENT}` }));
    const done = { channel: "transcript", observed_at: parent.records.at(-1)!.observed_at, label: "base_read", data: { text: JSON.stringify({ native_id: PARENT, files: [PARENT_FILE] }) } };
    return [...fork.records, ...lines, ...(read ? [done] : [])].map((r, i) => ({ ...r, seq: i + 1 }) as RawRecord);
  };

  test("the parent's turns before the fork point come first; the fork's own records wait for them", () => {
    const { parent, fork } = forked();
    const s = decode(based(fork, parent));
    expect(s.turns.map((t) => [t.id, t.status])).toEqual([
      ["p1", "completed"],
      ["p2", "completed"],
      ["t3", "completed"],
    ]);
    expect(s.items.filter((i) => i.body.type === "user_message").map((i) => (i.body as { text: string }).text)).toEqual(["one", "two", "three"]);
  });

  test("a parent's lines after the fork point are not the fork's", () => {
    const { parent, fork } = forked();
    parent.turn("p3", "later", "later");
    expect(decode(based(fork, parent)).turns.map((t) => t.id)).toEqual(["p1", "p2", "t3"]);
  });

  test("without the history (no such session, nothing read), the fork's own records go on after the wait", () => {
    const { fork } = forked();
    expect(decode(fork.records).turns.map((t) => t.id)).toEqual(["t3"]);
  });
});

describe("interactions", () => {
  const asked = () =>
    meta(new Log())
      .event({ type: "task_started", turn_id: "t1" })
      .line("response_item", { type: "custom_tool_call", name: "exec", call_id: "c1", input: 'await tools.exec_command({cmd:"touch a.txt"});' })
      .hook("PreToolUse", { turn_id: "t1", tool_name: "Bash", tool_input: { command: "touch a.txt" }, tool_use_id: "exec-1" })
      .hook("PermissionRequest", { turn_id: "t1", tool_name: "Bash", tool_input: { command: "touch a.txt", description: "May I?" } });

  test("an approval is announced by its hook (the record has none); allowed when the command ran", () => {
    const shown = decode(asked().records).interactions[0]!;
    expect([shown.kind, shown.state, shown.tool_call, shown.subject?.summary, shown.subject?.reason]).toEqual(["permission", "pending", "c1", "touch a.txt", "May I?"]);
    const ran = decode(asked().hook("PostToolUse", { turn_id: "t1", tool_name: "Bash", tool_use_id: "exec-1", tool_response: "" }).records).interactions[0]!;
    expect([ran.state, ran.resolution?.outcome, ran.resolution?.by.route]).toEqual(["resolved", "allowed", "terminal"]);
  });

  test("Esc on the approval at the terminal says no; a client's interrupt cancels it with the turn", () => {
    const esc = decode(asked().hook("Interrupt", { turn_id: "t1" }).event({ type: "turn_aborted", turn_id: "t1", reason: "interrupted" }).records);
    expect([esc.interactions[0]!.resolution?.outcome, esc.turns[0]!.status]).toEqual(["denied", "interrupted"]);
    const client = decode(asked().input("interrupt", { action: "keys" }).hook("Interrupt", { turn_id: "t1" }).event({ type: "turn_aborted", turn_id: "t1", reason: "interrupted" }).records);
    expect(client.interactions[0]).toMatchObject({ state: "cancelled", resolution: { outcome: "cancelled", cancel_reason: "interrupted" } });
  });

  test("nested questions use the actual answer even when the hook precedes its cell and the screen still highlights Cat", () => {
    const input = { questions: [{ id: "pet", question: "Which pet?", options: [{ label: "Cat" }, { label: "Dog" }] }] };
    for (const early of [false, true]) {
      const log = meta(new Log())
        .event({ type: "task_started", turn_id: "t1" })
        .line("response_item", { type: "custom_tool_call", name: "exec", call_id: "previous", input: "text(ALL_TOOLS)" })
        .line("response_item", { type: "custom_tool_call_output", call_id: "previous", output: "Script completed" });
      const hook = { turn_id: "t1", tool_name: "request_user_input", tool_use_id: "exec-pet", tool_input: input };
      if (early) log.hook("PreToolUse", hook);
      log.line("response_item", { type: "custom_tool_call", name: "exec", call_id: "cell", input: "await tools.message_user__request_user_input(args)" });
      if (!early) log.hook("PreToolUse", hook);
      const dialog = {
        kind: "question",
        rule: "question@2",
        selected: "cat",
        options: [
          { id: "cat", label: "Cat" },
          { id: "dog", label: "Dog" },
        ],
      };
      log.records.push({ seq: log.records.length + 1, channel: "screen", data: { text: JSON.stringify({ dialog }) } } as RawRecord);
      const pending = decode(log.records).interactions;
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ tool_call: "cell", kind: "question", state: "pending", questions: [{ id: "pet", text: "Which pet?" }] });
      log.hook("PostToolUse", { ...hook, tool_response: JSON.stringify({ answers: { pet: { answers: ["Dog"] } } }) });
      log.line("response_item", { type: "custom_tool_call_output", call_id: "cell", output: "Script completed" });
      const result = decode(log.records);
      expect(result.interactions[0]?.resolution).toMatchObject({ outcome: "answered", answers: [{ question: "pet", options: ["dog"] }] });
      expect(result.items.find((i) => i.id === "cell")?.body).toMatchObject({ kind: "question", interaction: pending[0]!.id, status: "completed" });
      expect(result.items.find((i) => i.id === "previous")?.body).not.toHaveProperty("interaction");
    }
  });

  test("a question's answers: an option by its label, free text as the note of the last option", () => {
    const args = {
      questions: [
        { id: "color", question: "Which color?", options: [{ label: "Red" }, { label: "Blue" }] },
        { id: "pet", question: "Which pet?", options: [{ label: "Cat" }] },
      ],
    };
    const log = meta(new Log())
      .event({ type: "task_started", turn_id: "t1" })
      .line("response_item", { type: "function_call", name: "request_user_input", call_id: "q1", arguments: JSON.stringify(args) })
      .line("response_item", {
        type: "function_call_output",
        call_id: "q1",
        output: JSON.stringify({ answers: { color: { answers: ["Blue"] }, pet: { answers: ["None of the above", "user_note: a parrot"] } } }),
      });
    const q = decode(log.records).interactions[0]!;
    expect(q.questions?.map((x) => [x.id, x.mode, x.allow_other])).toEqual([
      ["color", "single", true],
      ["pet", "single", true],
    ]);
    expect(q.resolution?.answers).toEqual([
      { question: "color", options: ["blue"] },
      { question: "pet", text: "a parrot" },
    ]);
  });
});

describe("the plan menu answered at the terminal", () => {
  /** A plan, then its menu on screen, then the menu gone. */
  const menu = (selected: string) => {
    const options = [
      { id: "yes_implement_this_plan", label: "Yes, implement this plan", keys: ["enter"], kind: "allow_once" },
      { id: "yes_clear_context_and_implement", label: "Yes, clear context and implement", keys: ["down", "enter"], kind: "allow_once" },
      { id: "no_stay_in_plan_mode", label: "No, stay in Plan mode", keys: ["down", "down", "enter"], kind: "deny" },
    ];
    const log = meta(new Log())
      .event({ type: "task_started", turn_id: "t1" })
      .event({ type: "item_completed", turn_id: "t1", item: { type: "Plan", id: "p1", text: "# Plan" } })
      .event({ type: "task_complete", turn_id: "t1" });
    const screen = (state: object, at: string) =>
      log.records.push({ seq: log.records.length + 1, channel: "screen", observed_at: at, label: "plan_approval@1", data: { text: JSON.stringify(state) } } as RawRecord);
    screen({ dialog: { id: "d1", rule: "plan_approval@1", kind: "plan_approval", prompt: "Implement this plan?", options, selected } }, "2026-12-01T04:10:00.000Z");
    screen({ input: { ready: true, empty: true } }, "2026-12-01T04:10:01.000Z");
    return log;
  };

  test("Codex sends the plan itself: approved with the option that was selected", () => {
    const log = menu("yes_implement_this_plan").turn("t2", "Implement the plan.", "done");
    const s = decode(log.records);
    expect([s.interactions[0]!.resolution?.outcome, s.interactions[0]!.resolution?.option]).toEqual(["allowed", "yes_implement_this_plan"]);
    expect((s.items.find((i) => i.id === "p1")!.body as { status?: string }).status).toBe("approved");
  });

  test("nothing follows (Esc, or staying in plan mode): the plan stays a plan", () => {
    const s = decode(menu("yes_implement_this_plan").records);
    expect([s.interactions[0]!.resolution?.outcome, s.interactions[0]!.resolution?.option]).toEqual(["denied", "no_stay_in_plan_mode"]);
    expect((s.items.find((i) => i.id === "p1")!.body as { status?: string }).status).toBe("rejected");
  });
});

describe("feedback sent by a client's answer", () => {
  test("the message the bridge typed after staying in plan mode (`answered` with `text`) is the client's", () => {
    const users = decode(raw("plan-feedback"))
      .items.filter((i) => i.body.type === "user_message")
      .map((i) => [(i.body as { text: string }).text, (i.body as { origin: string }).origin]);
    expect(users).toEqual([
      ["Plan how to create a file named plan.txt containing the word planned. One step is enough; do not ask me questions.", "terminal"],
      ["Use the word revised instead.", "client"],
    ]);
  });
});

describe("reasoning choices", () => {
  function choices(model: string, version?: string, learned?: "banner" | "metadata") {
    const log = new Log();
    log.records.push({ seq: 1, channel: "screen", data: { text: JSON.stringify({ input: { ready: true, empty: true }, observed: { model, effort: "low" } }) } });
    if (learned === "metadata") log.line("session_meta", { id: THREAD, cli_version: "0.180.0" });
    if (learned === "banner")
      log.records.push({ seq: 2, channel: "screen", data: { text: JSON.stringify({ input: { ready: true, empty: true }, observed: { model, effort: "low", version: "0.180.0" } }) } });
    const decoder = codexDecoder(decoderName(codex, "terminal"), version);
    const snap = decodeSnapshot(decoder, blankSession("s", "terminal", { id: "codex", support: "supported" }), log.records);
    return snap.session.config?.find((c) => c.id === "effort")?.choices?.map((c) => c.value);
  }

  test("0.180 offers Ultra and Persistent only on models that list them", () => {
    const base = ["low", "medium", "high", "xhigh", "max"];
    expect(choices("gpt-6.3-astra", "0.179.0")).toEqual(base);
    expect(choices("gpt-6-luna", "0.180.0")).toEqual(base);
    expect(choices("gpt-6.1-sol", "0.180.0")).toEqual([...base, "ultra"]);
    expect(choices("gpt-6.3-astra", "0.180.0")).toEqual([...base, "ultra", "persistent"]);
    expect(choices("gpt-6.3-astra", undefined, "banner")).toEqual([...base, "ultra", "persistent"]);
    expect(choices("gpt-6.3-astra", undefined, "metadata")).toEqual([...base, "ultra", "persistent"]);
  });
});

describe("slash commands", () => {
  test("/clear: a turn with the command and a boundary; the native id changes", () => {
    const next = "01a20000-0000-7000-8000-000000000002";
    const log = meta(new Log()).turn("t1", "before", "before");
    log.records.push({
      seq: log.records.length + 1,
      channel: "hook",
      observed_at: "2026-12-01T04:05:00.000Z",
      label: "SessionStart",
      data: { text: JSON.stringify({ session_id: next, transcript_path: FILE.replace(THREAD, next), hook_event_name: "SessionStart", source: "clear" }) },
    } as RawRecord);
    const s = decode(log.records);
    expect(s.items.filter((i) => i.turn === s.turns.at(-1)!.id).map((i) => [i.body.type, (i.body as { text?: string; kind?: string }).text ?? (i.body as { kind?: string }).kind])).toEqual([
      ["user_message", "/clear"],
      ["boundary", "clear"],
    ]);
  });

  test("/compact and /goal: the command is the user message of the turn it runs (Codex records none)", () => {
    const log = meta(new Log())
      .event({ type: "task_started", turn_id: "t1" })
      .hook("PreCompact", { turn_id: "t1", trigger: "manual" })
      .line("compacted", { message: "", replacement_history: [] })
      .event({ type: "item_completed", turn_id: "t1", item: { type: "ContextCompaction", id: "k1" } })
      .event({ type: "task_complete", turn_id: "t1" })
      .line("response_item", {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: '<codex_internal_context source="user_goal">\nUser set the goal: "tests pass"\nUser set goal status: "active".\n</codex_internal_context>' }],
      })
      .event({ type: "task_started", turn_id: "t2", turn_attribution: { turn_trigger: "goal" } });
    const s = decode(log.records);
    expect(s.items.map((i) => [i.turn, i.body.type, (i.body as { text?: string }).text ?? (i.body as { trigger?: string }).trigger])).toEqual([
      ["t1", "user_message", "/compact"],
      ["t1", "compaction", "manual"],
      ["t2", "user_message", "/goal tests pass"],
    ]);
    expect(s.session.extras?.[0]).toMatchObject({ key: "goal", text: "tests pass", status: "active" });
  });

  test("0.179 offers no goal actions in a new chat; earlier versions offer both", () => {
    const log = meta(new Log()).event({ type: "task_started", turn_id: "t1" }).event({ type: "task_complete", turn_id: "t1" });
    const actionIds = (version: string) => {
      const profile = resolveProfile(codex, { form: "terminal", agent_version: version });
      const decoder = codex.forms.terminal.decoder({ profile, name: decoderName(codex, "terminal") });
      return decodeSnapshot(decoder, blankSession("s", "terminal", { id: "codex", support: "supported" }), log.records).session.actions?.map((action) => action.id) ?? [];
    };
    expect(actionIds("0.177.4")).toEqual(["set_goal", "clear_goal", "compact", "clear", "review"]);
    expect(actionIds("0.179.0")).toEqual(["compact", "clear", "review"]);
    expect(actionIds("0.180.0")).toEqual(["compact", "clear", "review"]);
  });

  test("a 0.179 version learned from the screen after construction withdraws the goal actions", () => {
    const decoder = codexDecoder(decoderName(codex, "terminal"));
    const screen: RawRecord = {
      seq: 1,
      channel: "screen",
      observed_at: "2026-12-01T04:00:00.000Z",
      data: { text: JSON.stringify({ input: { ready: true, empty: true }, observed: { version: "0.179.0" } }) },
    };
    const s = decodeSnapshot(decoder, blankSession("s", "terminal", { id: "codex", support: "supported" }), [screen]);
    expect(s.session.actions?.map((action) => action.id)).toEqual(["compact", "clear", "review"]);
  });
});

describe("apply_patch diffs", () => {
  test("a caught verification failure belongs to an unfinished patch even when the exec script succeeded", () => {
    const error = "apply_patch verification failed: Failed to read sample/opaque.bin: invalid utf-8 sequence";
    const patch = "*** Begin Patch\n*** Delete File: sample/opaque.bin\n*** End Patch";
    for (const done of [false, true]) {
      const hook = { turn_id: "t1", tool_name: "apply_patch", tool_use_id: "exec-1", tool_input: { command: patch } };
      const log = meta(new Log())
        .event({ type: "task_started", turn_id: "t1" })
        .line("response_item", { type: "custom_tool_call", name: "exec", call_id: "c1", input: "try { await tools.apply_patch(patch); } catch(e) { text(String(e)); }" })
        .hook("PreToolUse", hook);
      if (done) log.hook("PostToolUse", { ...hook, tool_response: "Success" });
      log.line("response_item", {
        type: "custom_tool_call_output",
        call_id: "c1",
        output: [
          { type: "input_text", text: "Script completed\nWall time 0.0 seconds\nOutput:\n" },
          { type: "input_text", text: error },
        ],
      });
      const body = decode(log.records).items.find((i) => i.id === "c1")!.body;
      expect(body).toMatchObject(done ? { status: "completed" } : { status: "failed", error, output: { text: error } });
    }
  });

  test("the recorded patch keeps one change per file in request order, with names, ranges, exact text and a separate failed binary attempt", () => {
    const records = raw("apply-patch");
    const tools = decode(records).items.filter((i) => i.body.type === "tool_call");
    expect(tools).toHaveLength(2);
    const [applied, binary] = tools;
    expect(applied!.body).toMatchObject({ kind: "edit", status: "completed" });
    const content = (applied!.body as { content: unknown[] }).content;
    expect(content).toEqual([
      {
        type: "diff",
        path: { path: "sample/edit.txt" },
        change: "modify",
        patch: { text: "--- a/sample/edit.txt\n+++ b/sample/edit.txt\n@@ -1,3 +1,3 @@\n first\n-before\n+after\n last\n", bytes: 88 },
      },
      {
        type: "diff",
        path: { path: "sample/new name.txt" },
        old_path: { path: "sample/old name.txt" },
        change: "move",
        patch: { text: "--- a/sample/old name.txt\n+++ b/sample/new name.txt\n@@ -1 +1 @@\n-old\n+new\n", bytes: 74 },
      },
      { type: "diff", path: { path: "sample/new.txt" }, change: "add", new_text: { text: "alpha\nbeta\n", bytes: 11 } },
      { type: "diff", path: { path: "sample/remove.txt" }, change: "delete", old_text: { text: "obsolete\n", bytes: 9 } },
    ]);
    const wanted = new Set(applied!.source.records);
    const replay = decode(records.filter((r) => wanted.has(r.seq))).items.find((i) => i.id === applied!.id)!;
    expect((replay.body as { content: unknown[] }).content).toEqual(content);
    expect(binary!.body).toMatchObject({ kind: "edit", status: "failed" });
    expect((binary!.body as { error: string }).error).toContain("invalid utf-8");
    expect((binary!.body as { content: unknown[] }).content).toEqual([{ type: "diff", path: { path: "sample/opaque.bin" }, change: "delete" }]);
  });

  test("a computed patch supplied in tool_input.command works on either side of the exec record, with separate fragments until ranges arrive", () => {
    const patch = "*** Begin Patch\n*** Update File: notes.txt\n@@ topic\n-first\n+one\n@@\n-last\n+two\n*** End Patch";
    for (const early of [false, true]) {
      const log = meta(new Log()).event({ type: "task_started", turn_id: "t1" });
      const hook = () => log.hook("PreToolUse", { turn_id: "t1", tool_name: "apply_patch", tool_use_id: "exec-1", tool_input: { command: patch } });
      if (early) hook();
      log.line("response_item", { type: "custom_tool_call", name: "exec", call_id: "c1", input: "await tools.apply_patch(buildPatch());" });
      if (!early) hook();
      const tool = () => decode(log.records).items.find((i) => i.id === "c1")!.body as { content: unknown[] };
      expect(tool().content).toEqual([
        { type: "diff", path: { path: "notes.txt" }, change: "modify", old_text: { text: "first", bytes: 5 }, new_text: { text: "one", bytes: 3 } },
        { type: "diff", path: { path: "notes.txt" }, change: "modify", old_text: { text: "last", bytes: 4 }, new_text: { text: "two", bytes: 3 } },
      ]);
      const hunks = "@@ -1 +1 @@\n-first\n+one\n@@ -90 +90 @@\n-last\n+two\n";
      log.event({ type: "item_completed", turn_id: "t1", item: { type: "FileChange", id: "exec-1", changes: { "/path/to/repo/notes.txt": { type: "update", unified_diff: hunks } } } });
      const text = `--- a/notes.txt\n+++ b/notes.txt\n${hunks}`;
      expect(tool().content).toEqual([{ type: "diff", path: { path: "notes.txt" }, change: "modify", patch: { text, bytes: text.length } }]);
    }
  });

  test("a caught FileChange failure is not a successful edit, and a binary marker is not a patch", () => {
    const log = meta(new Log())
      .event({ type: "task_started", turn_id: "t1" })
      .line("response_item", { type: "custom_tool_call", name: "exec", call_id: "c1", input: "await tools.apply_patch(buildPatch());" })
      .event({
        type: "item_completed",
        turn_id: "t1",
        item: {
          type: "FileChange",
          id: "exec-1",
          status: "failed",
          stderr: "Cannot write file",
          changes: { "/path/to/repo/a.bin": { type: "update", unified_diff: "Binary files a/a.bin and b/a.bin differ" } },
        },
      })
      .line("response_item", { type: "custom_tool_call_output", call_id: "c1", output: "Script completed\nOutput:\n" });
    const tool = decode(log.records).items.find((i) => i.id === "c1")!.body;
    expect(tool).toMatchObject({ kind: "edit", status: "failed", error: "Cannot write file" });
    expect((tool as { content: unknown[] }).content).toEqual([{ type: "diff", path: { path: "a.bin" }, change: "modify" }]);
  });

  test("parseApplyPatch reads add, modify (multi-hunk & blank context), move and delete entries", () => {
    const patch = [
      "*** Begin Patch",
      "*** Add File: src/new.ts",
      "+export const a = 1;",
      "+export const b = 2;",
      "*** Update File: src/app.ts",
      "@@ function greet()",
      " export function greet() {",
      "",
      '-  return "hi";',
      '+  return "hello";',
      " }",
      "@@",
      "-old",
      "+new",
      "*** End of File",
      "*** Update File: src/old.ts",
      "*** Move to: src/renamed.ts",
      "@@ -1,1 +1,1 @@",
      "-before",
      "+after",
      "*** Delete File: src/gone.ts",
      "*** End Patch",
    ].join("\r\n");

    expect(parseApplyPatch(patch)).toEqual([
      { path: "src/new.ts", change: "add", newText: "export const a = 1;\nexport const b = 2;" },
      {
        path: "src/app.ts",
        change: "modify",
        hunks: ["@@ @@ function greet()", " export function greet() {", " ", '-  return "hi";', '+  return "hello";', " }", "@@ @@", "-old", "+new"],
      },
      {
        path: "src/renamed.ts",
        oldPath: "src/old.ts",
        change: "move",
        hunks: ["@@ -1,1 +1,1 @@", "-before", "+after"],
      },
      { path: "src/gone.ts", change: "delete" },
    ]);
  });

  test("an exec cell calling tools.apply_patch emits diff blocks even without a FileChange item", () => {
    const patch = [
      "*** Begin Patch",
      "*** Add File: added.txt",
      "+hello",
      "+world",
      "*** Update File: /path/to/repo/src/main.ts",
      "@@ run()",
      " const x = 1;",
      "-const y = 2;",
      "+const y = 3;",
      "*** Update File: src/from.ts",
      "*** Move to: src/to.ts",
      "@@",
      "-a",
      "+b",
      "*** Delete File: old.txt",
      "*** End Patch",
    ].join("\n");
    const log = meta(new Log())
      .event({ type: "task_started", turn_id: "t1" })
      .line("response_item", {
        type: "custom_tool_call",
        name: "exec",
        call_id: "c1",
        input: `await tools.apply_patch(${JSON.stringify(patch)});`,
        internal_chat_message_metadata_passthrough: { turn_id: "t1" },
      })
      .line("response_item", {
        type: "custom_tool_call_output",
        call_id: "c1",
        output: [
          { type: "input_text", text: "Script completed\nWall time 0.1 seconds\nOutput:\n" },
          { type: "input_text", text: "Success.\n" },
        ],
      });
    const item = decode(log.records).items.find((i) => i.id === "c1")!;
    const tool = item.body as Record<string, unknown>;
    expect(tool.kind).toBe("edit");
    expect(tool.title).toBe("Edit added.txt, src/main.ts, src/to.ts, old.txt");
    expect(tool.locations).toEqual([{ path: { path: "added.txt" } }, { path: { path: "src/main.ts" } }, { path: { path: "src/to.ts" } }, { path: { path: "old.txt" } }]);
    expect(tool.content).toEqual([
      { type: "diff", path: { path: "added.txt" }, change: "add", new_text: { text: "hello\nworld", bytes: 11 } },
      {
        type: "diff",
        path: { path: "src/main.ts" },
        change: "modify",
        old_text: { text: "const x = 1;\nconst y = 2;", bytes: 25 },
        new_text: { text: "const x = 1;\nconst y = 3;", bytes: 25 },
      },
      {
        type: "diff",
        path: { path: "src/to.ts" },
        old_path: { path: "src/from.ts" },
        change: "move",
        old_text: { text: "a", bytes: 1 },
        new_text: { text: "b", bytes: 1 },
      },
      { type: "diff", path: { path: "old.txt" }, change: "delete" },
    ]);

    // Re-decoding only item.source.records (as `item/content` does) recovers the full diff content.
    const wanted = new Set(item.source.records ?? []);
    const redecoded = decode(log.records.filter((r) => wanted.has(r.seq))).items.find((i) => i.id === "c1")!;
    expect((redecoded.body as { content?: unknown[] }).content?.length).toBe(4);
  });

  test("FileChange replaces patch-derived diff when richer and deduplicates without degrading when empty", () => {
    const patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new\n*** Update File: b.txt\n@@\n-x\n+y\n*** End Patch";
    const log = meta(new Log())
      .event({ type: "task_started", turn_id: "t1" })
      .line("response_item", {
        type: "custom_tool_call",
        name: "exec",
        call_id: "c1",
        input: `await tools.apply_patch(${JSON.stringify(patch)});`,
        internal_chat_message_metadata_passthrough: { turn_id: "t1" },
      })
      .event({
        type: "item_completed",
        turn_id: "t1",
        item: {
          type: "FileChange",
          id: "exec-1",
          changes: {
            "/path/to/repo/a.txt": { type: "update", unified_diff: "--- a/a.txt\n+++ b/a.txt\n@@ -10,1 +10,1 @@\n-old\n+new\n" },
            "/path/to/repo/b.txt": { type: "update", unified_diff: "" },
          },
        },
      });
    const tool = decode(log.records).items.find((i) => i.id === "c1")!.body as Record<string, unknown>;
    expect(tool.locations).toEqual([{ path: { path: "a.txt" } }, { path: { path: "b.txt" } }]);
    expect(tool.content).toEqual([
      {
        type: "diff",
        path: { path: "a.txt" },
        change: "modify",
        patch: { text: "--- a/a.txt\n+++ b/a.txt\n@@ -10,1 +10,1 @@\n-old\n+new\n", bytes: 52 },
      },
      {
        type: "diff",
        path: { path: "b.txt" },
        change: "modify",
        old_text: { text: "x", bytes: 1 },
        new_text: { text: "y", bytes: 1 },
      },
    ]);
  });

  test("standalone custom_tool_call, function_call, array FileChange and PreToolUse hook all produce diffs", () => {
    const patch = "*** Begin Patch\n*** Update File: solo.ts\n@@\n-1\n+2\n*** End Patch";
    const movePatch = "*** Begin Patch\n*** Update File: solo.ts\n*** Move to: moved.ts\n@@\n-1\n+2\n*** End Patch";
    const hookPatch = "*** Begin Patch\n*** Add File: computed.txt\n+from-hook\n*** End Patch";
    const log = meta(new Log())
      .event({ type: "task_started", turn_id: "t1" })
      .line("response_item", { type: "custom_tool_call", name: "apply_patch", call_id: "direct-1", input: movePatch })
      .line("response_item", { type: "function_call", name: "apply_patch", call_id: "fn-1", arguments: JSON.stringify({ input: patch }) })
      .line("response_item", { type: "custom_tool_call", name: "exec", call_id: "cell-hook", input: "await tools.apply_patch(buildPatch());" })
      .hook("PreToolUse", { turn_id: "t1", tool_name: "apply_patch", tool_use_id: "exec-9", tool_input: { input: hookPatch } })
      .event({
        type: "item_completed",
        turn_id: "t1",
        item: {
          type: "FileChange",
          id: "direct-1",
          changes: [{ path: "/path/to/repo/solo.ts", kind: { type: "update", move_path: "/path/to/repo/moved.ts" }, diff: "--- a/solo.ts\n+++ b/moved.ts\n@@ -1,1 +1,1 @@\n-1\n+2\n" }],
        },
      });
    const items = decode(log.records).items;
    const direct = items.find((i) => i.id === "direct-1")!.body as Record<string, unknown>;
    expect([direct.kind, direct.title]).toEqual(["edit", "Edit moved.ts"]);
    expect(direct.content).toEqual([
      {
        type: "diff",
        path: { path: "moved.ts" },
        old_path: { path: "solo.ts" },
        change: "move",
        patch: { text: "--- a/solo.ts\n+++ b/moved.ts\n@@ -1,1 +1,1 @@\n-1\n+2\n", bytes: 51 },
      },
    ]);
    const fn = items.find((i) => i.id === "fn-1")!.body as Record<string, unknown>;
    expect([fn.kind, fn.title]).toEqual(["edit", "Edit solo.ts"]);
    expect(fn.content).toEqual([{ type: "diff", path: { path: "solo.ts" }, change: "modify", old_text: { text: "1", bytes: 1 }, new_text: { text: "2", bytes: 1 } }]);
    const hooked = items.find((i) => i.id === "cell-hook")!.body as Record<string, unknown>;
    expect([hooked.kind, hooked.title]).toEqual(["edit", "Edit computed.txt"]);
    expect(hooked.content).toEqual([{ type: "diff", path: { path: "computed.txt" }, change: "add", new_text: { text: "from-hook", bytes: 9 } }]);
  });
});

test("the command lifecycle has no wake and a signal exit alone cannot prove /stop", () => {
  const records = raw("background-stop-all");
  const snap = decode(records);
  expect(snap.turns).toHaveLength(1);
  expect(snap.session.state.background?.ended?.map((t) => t.status)).toEqual(["cancelled", "cancelled"]);
  const without = decode(records.filter((r) => r.channel !== "screen"));
  expect(without.session.state.background?.ended?.map((t) => t.status)).toEqual(["failed", "failed"]);
  const commands = decode(raw("background-multiple")).session.state.background!.ended!;
  expect(commands.map((t) => t.last_line).sort()).toEqual(["OUTPUT_ALPHA", "OUTPUT_BETA"]);
  expect(commands.every((t) => t.command && t.duration_ms && t.tool_call)).toBe(true);
});

test("the subagent recording attributes the shell command to a completed child", () => {
  const records = raw("subagent");
  expect(records.filter((r) => r.channel === "hook" && (r.label === "SubagentStart" || r.label === "SubagentStop")).map((r) => r.label)).toEqual(["SubagentStart", "SubagentStop"]);
  const snap = decode(records);
  expect(snap.session.state.subagents).toMatchObject([{ status: "completed" }]);
  const child = snap.session.state.subagents![0]!;
  const command = snap.items.find((i) => i.body.type === "tool_call" && i.body.kind === "execute");
  expect(command).toMatchObject({ actor: { kind: "subagent", id: child.id }, body: { status: "completed", content: [{ command: "echo from-subagent" }] } });
});

test("parent completion leaves the child permission open until the child is interrupted", () => {
  const records = raw("permission-subagent");
  const prefix = records.slice(
    0,
    records.findIndex((r) => r.label === "blocked"),
  );
  const card = decode(prefix).interactions[0]!;
  const last = prefix.at(-1)!;
  const end: RawRecord = {
    seq: last.seq + 1,
    observed_at: last.observed_at,
    channel: "transcript",
    data: { text: JSON.stringify({ type: "event_msg", payload: { type: "task_complete", turn_id: card.turn } }) },
  };
  const waiting = decode([...prefix, end]);
  expect(waiting.turns.at(-1)?.status).toBe("completed");
  expect(waiting.interactions).toMatchObject([{ id: card.id, state: "pending" }]);
  const abort = records.find((r) => r.seq > last.seq && r.label?.startsWith("subagent:") && rawRecordText(r)?.includes('"type":"turn_aborted"'))!;
  const stopped = decode([...prefix, end, abort]);
  expect(stopped.interactions).toMatchObject([{ id: card.id, state: "cancelled", resolution: { outcome: "cancelled" } }]);
});

test("an interrupted child ends its foreground call before the tool result arrives", () => {
  const records = raw("subagent-interrupt");
  const index = records.findIndex((r) => r.channel === "transcript" && rawRecordText(r)?.includes('"kind":"interrupted"') && rawRecordText(r)?.includes("SubAgentActivity"));
  expect(index).toBeGreaterThan(0);
  const child = JSON.parse(rawRecordText(records[index]!)!).payload.item.agent_thread_id;
  const call = (length: number) => decode(records.slice(0, length)).items.find((i) => i.actor.id === child && i.body.type === "tool_call");
  expect(call(index)).toMatchObject({ final: false, body: { status: "running" } });
  expect(call(index + 1)).toMatchObject({ final: true, body: { status: "cancelled" } });
  expect(call(records.length)).toMatchObject({ final: true, body: { status: "cancelled" } });
});

test.each([
  ["permission-subagent", "denied"],
  ["permission-subagent-allow", "allowed"],
])("a child hook preceding the cell links its eventual result in %s", (sc, outcome) => {
  const snap = decode(raw(sc));
  const child = snap.session.state.subagents![0]!;
  expect(child.name).toBe("perm_child");
  expect(snap.interactions).toMatchObject([{ subagent: { id: child.id }, resolution: { outcome } }]);
  expect(snap.items.find((i) => i.id === snap.interactions[0]!.tool_call)?.actor.id).toBe(child.id);
});

test("a follow-up reopens the same child only once its new turn starts", () => {
  const records = raw("subagent-message");
  const index = lastIndex(records, (r) => !!r.label?.startsWith("subagent:") && !!rawRecordText(r)?.includes('"type":"task_started"'));
  const first = decode(records.slice(0, index)).session.state.subagents![0]!;
  expect(first).toMatchObject({ status: "completed", result: "ONE-RESULT" });
  const active = decode(records.slice(0, index + 1)).session.state;
  expect(active.subagents).toMatchObject([{ id: first.id, status: "running" }]);
  expect(active.subagents![0]!.result).toBeUndefined();
  expect(active.background?.tasks).toMatchObject([{ id: first.id, status: "running" }]);
  const done = decode(records).session.state;
  expect(done.subagents).toMatchObject([{ id: first.id, status: "completed", result: "SECOND-ROUND" }]);
  expect(done.background?.ended).toMatchObject([{ id: first.id, ended_at: done.subagents![0]!.ended_at }]);
  expect(done.subagents![0]!.started_at! > first.ended_at!).toBe(true);
});

test.each([1, -1, 143])("identical terminals exit with code %i before or after the /stop acknowledgement", (code) => {
  const original = raw("background-identical");
  const ack = original.findIndex((r) => r.channel === "screen" && rawRecordText(r)?.includes("Stopping all background terminals."));
  const draft = original.findIndex((r) => r.channel === "screen" && rawRecordText(r)?.includes('"/stop"'));
  // Exercise both observed rollout timings independently of the recording host.
  const exitsAt = (frame: number) =>
    original.map((record) => {
      const text = rawRecordText(record);
      if (record.channel !== "transcript" || !text?.includes('"CommandExecution"')) return record;
      const event = JSON.parse(text);
      event.payload.item.exit_code = code;
      return { ...record, term_seq: frame, data: { text: JSON.stringify(event) } };
    });
  const records = exitsAt(original[ack]!.term_seq!);
  const before = decode(records.slice(0, draft)).session.state.background!.tasks!;
  expect(before.map((t) => t.command)).toEqual(["cat gate", "cat gate"]);
  expect(new Set(before.map((t) => t.id)).size).toBe(2);
  const statuses = (log: RawRecord[]) => decode(log).session.state.background!.ended!.map((t) => t.status);
  expect(statuses(original)).toEqual(["cancelled", "cancelled"]);
  const early = exitsAt(original[draft]!.term_seq!).map((r, i) => (i === ack ? { ...r, term_seq: original[draft]!.term_seq! + 1 } : r));
  expect(statuses(early)).toEqual(code === 143 ? ["cancelled", "cancelled"] : ["failed", "failed"]);
  expect(statuses(early.map((r, i) => (i === ack ? { ...r, term_seq: r.term_seq! + 1 } : r)))).toEqual(["failed", "failed"]);
  expect(statuses(early.filter((_, i) => i !== draft))).toEqual(["failed", "failed"]);
  expect(statuses(records.slice(0, ack))).toEqual(["failed", "failed"]);
  expect(statuses(records.filter((_, i) => i !== draft))).toEqual(["failed", "failed"]);
  expect(statuses(records.map((r, i) => (i === ack ? { ...r, term_seq: r.term_seq! + 1 } : r)))).toEqual(["failed", "failed"]);
  expect(statuses(records)).toEqual(["cancelled", "cancelled"]);
  const first = [...records.slice(0, draft + 1), records[ack]!, ...records.slice(draft + 1, ack), ...records.slice(ack + 1)].map((record, i) => ({ ...record, seq: i + 1 }));
  expect(statuses(first)).toEqual(["cancelled", "cancelled"]);
  // After acknowledgement a signal alone confirms cancellation. A generic exit still needs the draft.
  expect(statuses(first.filter((_, i) => i !== draft))).toEqual(code === 143 ? ["cancelled", "cancelled"] : ["failed", "failed"]);
  const error = records.find((r) => r.channel === "transcript" && rawRecordText(r)?.includes('"CommandExecution"'))!;
  const modified = { ...error, data: { text: rawRecordText(error)!.replace('"aggregated_output":""', '"aggregated_output":"bad input"') } };
  expect(statuses(records.map((r) => (r === error ? modified : r))).sort()).toEqual(code === 143 ? ["cancelled", "cancelled"] : ["cancelled", "failed"]);
});

test("terminate leaves both terminals active until native command completions", () => {
  const records = raw("background-terminate");
  const before = decode(records.slice(0, records.findIndex((r) => r.label === "SessionEnd") + 1)).session.state.background!;
  expect(before.count).toBe(2);
  const after = decode(records).session.state.background!;
  expect(after.tasks).toEqual([]);
  expect(after.ended!.map((t) => t.id).sort()).toEqual(before.tasks!.map((t) => t.id).sort());
  expect(after.ended!.map((t) => t.status)).toEqual(["cancelled", "cancelled"]);
  expect(after.ended!.map((t) => t.exit_code).sort()).toEqual([-1, -1]);
});

test("a successful native update_plan exposes its steps without starting plan approval", () => {
  const log = meta(new Log()).event({ type: "task_started", turn_id: "turn" });
  const step = { step: "Check", status: "in_progress" };
  const call = (id: string, plan: unknown) => log.line("response_item", { type: "function_call", name: "update_plan", call_id: id, arguments: JSON.stringify({ plan }) });
  const result = (id: string, output = "Plan updated") => log.line("response_item", { type: "function_call_output", call_id: id, output });
  call("first", [step]);
  expect(decode(log.records).session.todos).toBeUndefined();
  result("first");
  const first = decode(log.records).session.todos!;
  expect(first).toMatchObject({ turn: "turn", item: "first", entries: [{ text: "Check", status: "in_progress" }] });
  call("bad", []);
  result("bad", "Plan updates disabled in plan mode");
  call("broken", [{}]);
  result("broken");
  const snap = decode(log.records);
  expect(snap.session.todos).toEqual(first);
  expect(snap.items.find((i) => i.id === "first")?.body).toMatchObject({ kind: "todo", status: "completed", content: [{ type: "todo", entries: first.entries }] });
  expect(snap.items.find((i) => i.id === "bad")?.body).toMatchObject({ status: "failed" });
  expect(snap.interactions).toHaveLength(0);
  call("clear", []);
  result("clear");
  expect(decode(log.records).session.todos?.entries).toEqual([]);
});

test("a queue given back after an interrupt and sent as one message delivers each of its inputs", () => {
  const log = meta(new Log());
  const letters = {
    a: ["Look at this  /tmp/shot-a.png  </letter>", "Look at this  [Image #1]  </letter>"],
    b: ["No image", "No image"],
    c: ["Two\n/tmp/b.png /tmp/c.png", "Two\n[Image #2] [Image #3]"],
  };
  for (const [id, [text]] of Object.entries(letters)) {
    log.input("prompt", { input_id: id, text, ext: { _from: id } });
    log.input("delivery", { input_id: id, action: "native" });
  }
  for (const id of Object.keys(letters)) log.input("delivery", { input_id: id, action: "steering", inferred: true });
  const text = [...Object.values(letters).map(([, recorded]) => recorded), "and my own line"].join("\n");
  log.event({ type: "task_started", turn_id: "t1", turn_attribution: { turn_trigger: "user" } });
  const images = [1, 2, 3].map((n) => ({ type: "local_image", path: `/tmp/codex-clipboard-${n}.png` }));
  log.event({ type: "item_completed", turn_id: "t1", item: { type: "UserMessage", id: "u1", content: [...images, { type: "text", text }] } });
  const snapshot = decode(log.records);
  const seq = log.records.at(-1)!.seq;
  const messages = snapshot.items.flatMap(({ id, body, ext }) => {
    const message = body.type === "user_message" ? (body as Extract<ItemBody, { type: "user_message" }>) : undefined;
    return message ? [[id, message.input_id, message.origin, message.text, message.attachments?.map((a) => a.ref) ?? [], ext]] : [];
  });
  expect(messages).toEqual([
    ["u1", "a", "client", letters.a[1], [`raw:${seq}:0`], { _from: "a" }],
    ["u1-part-1", "b", "client", "No image", [], { _from: "b" }],
    ["u1-part-2", "c", "client", letters.c[1], [`raw:${seq}:1`, `raw:${seq}:2`], { _from: "c" }],
    ["u1-part-3", undefined, "terminal", "and my own line", [], undefined],
  ]);
  expect(snapshot.turns.map((t) => t.input)).toEqual(["a"]);
});
