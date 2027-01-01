import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { decoderName, recordObject, resolveProfile, runDecoder } from "@agent-bridge/adapter";
import { blankSession, decodeSnapshot, World } from "@agent-bridge/conformance";
import { base64Encode, type JsonObject, type RawRecord, RawRecordSchema, rawRecordText, utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";

import { ATTACHMENT_TYPES, claudeCode, commands, DONE_QUIET_MS, HOOK_EVENTS, history, LINE_TYPES, parseScreen, RECORD_WAIT_MS, SYSTEM_SUBTYPES } from "../src/index.js";

const FIXTURES = join(import.meta.dir, "..", "..", "..", "fixtures", "claude-code");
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
const screens = (scenario: string): ScreenSnapshot[] =>
  readFileSync(join(FIXTURES, VERSION, scenario, "bridge.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { type: string; snapshot?: ScreenSnapshot })
    .flatMap((i) => (i.type === "screen" && i.snapshot ? [i.snapshot] : []));

function terminalDecoder(version = VERSION) {
  const profile = resolveProfile(claudeCode, { form: "terminal", agent_version: version });
  return claudeCode.forms.terminal.decoder({ profile, name: decoderName(claudeCode, "terminal") });
}

function decode(records: readonly RawRecord[]) {
  return decodeSnapshot(terminalDecoder(), blankSession("s", "terminal", { id: "claude-code", support: "supported" }), records);
}

test("a four-line paste confirms the input from the transcript or the hook alone", () => {
  const records = raw("pasted-input");
  const text = recordObject(records[0]!).text;
  for (const source of ["transcript", "hook"]) {
    const snapshot = decode(records.filter((r) => r.channel === "input" || r.channel === source));
    const ext = { _app: { from: "phone" } };
    expect(snapshot.items).toMatchObject([{ body: { type: "user_message", origin: "client", input_id: "first", text }, fallback: text, source: { channel: source }, ext }]);
    expect(snapshot.turns).toMatchObject([{ input: "first", ext }]);
  }
});

test("a late transcript confirms the unwrapped hook message once", () => {
  const [input, hook, line] = raw("pasted-input");
  const observed_at = new Date(Date.parse(hook!.observed_at!) + RECORD_WAIT_MS + 1).toISOString();
  const text = recordObject(input!).text;
  const snapshot = decode([input!, hook!, { ...line!, observed_at }]);
  expect(snapshot.items).toMatchObject([{ body: { text }, fallback: text, source: { channel: "transcript", records: [hook!.seq, line!.seq] } }]);
});

test("mismatched paste delimiters stay verbatim in the user message and fallback", () => {
  const hook = raw("pasted-input").find((r) => r.channel === "hook")!;
  const text = '\n\n<pasted_content id="abcd">\n  literal\n\ntext  \n</pasted_content id="1234">\n';
  const data = { text: JSON.stringify({ ...recordObject(hook), prompt: text }) };
  expect(decode([{ ...hook, data }]).items).toMatchObject([{ body: { type: "user_message", text }, fallback: text }]);
});

/** The paired delimiters emitted by 2.1.336, also when the client quotes another paste. */
function framed(text: string, id = "634d") {
  return `\n\n<pasted_content id="${id}">\n${text}\n</pasted_content id="${id}">\n`;
}

test("a paired paste is unwrapped in both the hook and the transcript", () => {
  const [input, hook, line] = raw("pasted-input");
  const text = String(recordObject(input!).text);
  const prompt = framed(text);
  const submission = { ...hook!, data: { text: JSON.stringify({ ...recordObject(hook!), prompt }) } };
  const message = { content: prompt, role: "user" };
  const user = { ...line!, data: { text: JSON.stringify({ ...recordObject(line!), message }) } };
  for (const source of [submission, user]) {
    expect(decode([input!, source]).items).toMatchObject([{ body: { origin: "client", input_id: "first", text }, fallback: text }]);
  }
});

test.each(["steer-while-working", "steer-with-image"])("%s framed without surrounding newlines is taken on enqueue and confirmed by the queued command", (scenario) => {
  const decoder = terminalDecoder();
  const records = raw(scenario);
  // The image recording submits a prompt. Only the transcript demonstrates absorption, not the promotion chord.
  const write = records.find((r) => r.channel === "input" && (r.label === "steer" || (r.label === "prompt" && recordObject(r).input_id === "steer-image")));
  if (!write) throw new Error("Missing recorded input");
  const { input_id } = recordObject(write);
  const enqueue = records.findIndex((r) => recordObject(r).operation === "enqueue");
  // The recorded image marker replaces the staged path in the write.
  const text = recordObject(records[enqueue]!).content;
  if (typeof text !== "string" || typeof input_id !== "string") throw new Error("Missing steer text or input id");
  const plain = JSON.stringify(text);
  const pasted = JSON.stringify(`<pasted_content id="6fde">\n${text}\n</pasted_content id="6fde">`);
  // Only the hook, queue operations and queued_command contain the paste frame.
  const outputs = records.map((r) => {
    if (r.channel !== "hook" && r.channel !== "transcript") return decoder.decode(r);
    return decoder.decode({ ...r, data: { text: rawRecordText(r)!.replace(plain, pasted) } });
  });
  const observed = records.slice(0, enqueue).some((r) => r.label === "delivery" && recordObject(r).input_id === input_id && recordObject(r).action === "native");
  if (observed) expect(outputs[enqueue]!.taken ?? []).toEqual([]);
  else expect(outputs[enqueue]!.taken).toEqual([input_id]);
  const attachment = records.findIndex((r) => r.channel === "transcript" && rawRecordText(r)?.includes('"type":"queued_command"'));
  expect(outputs[attachment]!.events).toMatchObject([{ type: "item_added", item: { body: { type: "user_message", origin: "client", input_id, delivery: "steer", text }, fallback: text } }]);
});

test("literal delimiters in the client's input survive a paste around them", () => {
  const [input, hook] = raw("pasted-input");
  const text = String(recordObject(input!).text);
  const literal = framed(text, "ffff");
  const write = { ...input!, data: { text: JSON.stringify({ ...recordObject(input!), text: literal }) } };
  const submission = (prompt: string) => ({ ...hook!, data: { text: JSON.stringify({ ...recordObject(hook!), prompt }) } });
  expect(decode([write, submission(framed(text))]).items[0]?.body).toMatchObject({ origin: "terminal" });
  expect(decode([write, submission(framed(literal))]).items[0]).toMatchObject({ body: { origin: "client", input_id: "first", text: literal }, fallback: literal });
});

test("two pasted blocks around an image match one input and keep the recorded attachment", () => {
  const snapshot = decode(raw("pasted-image"));
  const text = "West1\nWest2\nWest3\nWest4\nWest5 [Image #3]  East1\nEast2\nEast3\nEast4\nEast5";
  expect(snapshot.items).toMatchObject([
    { body: { type: "user_message", origin: "client", input_id: "image-note", text, attachments: [{ kind: "image", mime: "image/png", ref: "raw:12:0" }] }, fallback: text },
  ]);
});

test("a queued child message joins text blocks and keeps image references on the child call", () => {
  const records = raw("subagent-message");
  const queued = records.find((r) => r.channel === "transcript" && rawRecordText(r)?.includes('"type":"queued_command"'))!;
  const line = recordObject(queued);
  const prompt = [
    { type: "text", text: "Compare [Image #4]" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } },
    { type: "text", text: "with [Image #5]" },
    { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "REVG" } },
  ];
  const data = { text: JSON.stringify({ ...line, attachment: { type: "queued_command", origin: { kind: "human" }, prompt } }) };
  const { items } = decode([...records.slice(0, records.indexOf(queued)), { ...queued, data }]);
  const text = "Compare [Image #4]\nwith [Image #5]";
  expect(items.find((item) => item.id === line.uuid)).toMatchObject({
    parent: expect.any(String),
    fallback: text,
    body: {
      type: "user_message",
      text,
      origin: "terminal",
      delivery: "queued",
      attachments: [
        { kind: "image", mime: "image/png", ref: `raw:${queued.seq}:0` },
        { kind: "image", mime: "image/jpeg", ref: `raw:${queued.seq}:1` },
      ],
    },
  });
});

test("a prompt and a steer written back to back keep their own receipts in transcript order", () => {
  const snapshot = decode(raw("prompt-and-steer"));
  expect(snapshot.items).toMatchObject([
    { body: { type: "user_message", origin: "client", input_id: "first", delivery: "prompt" }, ext: { _app: { from: "phone" } } },
    { body: { type: "user_message", origin: "client", input_id: "second", delivery: "queued" }, ext: { _app: { from: "desktop" } } },
  ]);
  expect(snapshot.turns).toMatchObject([{ input: "first" }, { input: "second" }]);
});

test.each([
  { type: "api-request-route", provider: "customEndpoint", credential: "token" },
  { type: "system", subtype: "agents_killed" },
  { type: "attachment", attachment: { type: "auto_mode" } },
  { type: "attachment", attachment: { type: "compact_file_reference" } },
  { type: "attachment", attachment: { type: "read_truncation_notice" } },
  { type: "call-started" },
  { type: "declined-call" },
])("bookkeeping produces neither timeline events nor unknown-record diagnostics for %j", (line) => {
  if (line.attachment) expect(ATTACHMENT_TYPES[line.attachment.type]).toBe("ignored");
  const decoder = terminalDecoder("2.1.353");
  // The first record publishes the session's actions.
  decoder.decode({ seq: 1, channel: "transcript", data: { text: JSON.stringify({ type: "mode", mode: "normal", sessionId: "s" }) } });
  const output = decoder.decode({ seq: 2, channel: "transcript", data: { text: JSON.stringify({ ...line, sessionId: "s" }) } });
  expect(output.diagnostics ?? []).toEqual([]);
  expect(output.events).toEqual([]);
});

test("the main prompt's context window joins reply usage in either arrival order", () => {
  const records = raw("prompt-and-answer");
  const stop = records.find((r) => r.label === "Stop")!;
  const transcript = records.filter((r) => r.channel === "transcript");
  const report = (size: number, extra = {}) => ({
    ...stop,
    data: { text: JSON.stringify({ ...recordObject(stop), context_window: { context_window_size: size }, ...extra }) },
  });
  const usage = decode(transcript).session.context!;
  expect(usage.used_tokens).toBeGreaterThan(0);
  const window = report(1_000_000);
  for (const order of [
    [window, ...transcript],
    [...transcript, window],
  ]) {
    expect(decode(order).session.context).toEqual({ ...usage, window_tokens: 1_000_000 });
  }
  const start = records.find((r) => r.label === "SessionStart")!;
  for (const ignored of [report(12.5), report(0), report(123, { agent_id: "child" }), report(123, { prompt_id: "other" }), report(123, { session_id: "foreign" })]) {
    expect(decode([start, ...transcript, ignored]).session.context).toEqual(usage);
  }
  const compact: RawRecord = { seq: records.at(-1)!.seq + 1, channel: "hook", label: "PostCompact", data: { text: "{}" } };
  expect(decode([...transcript, compact, window]).session.context).toBeUndefined();
});

test("every record type in the recordings is in the adapter's tables", () => {
  const unknown = new Set<string>();
  for (const scenario of scenarios) {
    for (const record of raw(scenario)) {
      const text = rawRecordText(record);
      if (record.channel === "hook" && !(record.label! in HOOK_EVENTS)) unknown.add(`hook ${record.label}`);
      if (record.channel !== "transcript" || record.label?.startsWith("attachment:") || text === undefined) continue;
      if (record.label === "file_reset" || record.label === "imported" || record.label === "record_dropped") continue;
      const line = JSON.parse(text) as { type?: string; subtype?: string; attachment?: { type?: string } };
      if (!(String(line.type) in LINE_TYPES)) unknown.add(`line ${line.type}`);
      if (line.type === "system" && !(String(line.subtype) in SYSTEM_SUBTYPES)) unknown.add(`system ${line.subtype}`);
      if (line.type === "attachment" && !(String(line.attachment?.type) in ATTACHMENT_TYPES)) unknown.add(`attachment ${line.attachment?.type}`);
    }
  }
  expect([...unknown]).toEqual([]);
});

test.each(scenarios)("%s decodes twice to the same timeline and keeps the agent's items in recorded order", (scenario) => {
  const records = raw(scenario);
  const snapshot = decode(records);
  expect(JSON.stringify(decode(records).items)).toBe(JSON.stringify(snapshot.items));
  for (const turn of snapshot.turns) {
    const times = snapshot.items.filter((item) => item.turn === turn.id && item.actor.kind === "agent").map((item) => item.created_at);
    expect(times).toEqual([...times].sort());
  }
});

function recordedTitles(records: RawRecord[]) {
  return records.flatMap((r, index) => {
    if (r.channel !== "transcript") return [];
    const line = recordObject(r);
    if (line.type !== "ai-title") return [];
    if (typeof line.aiTitle !== "string") throw new Error("Missing agent title");
    return [{ index, title: line.aiTitle }];
  });
}

test("a title can arrive after the first prompt and change later in the same transcript", () => {
  const records = raw("plan-approval");
  const titles = recordedTitles(records);
  const first = titles[0]!;
  const last = titles.at(-1)!;
  expect(first.title).not.toBe(last.title);
  expect(decode(records.slice(0, first.index + 1)).session).toMatchObject({ title: first.title, title_source: "agent" });
  expect(decode(records).session).toMatchObject({ title: last.title, title_source: "agent" });
  const rename: RawRecord = { seq: records.at(-1)!.seq + 1, channel: "transcript", data: { text: JSON.stringify({ type: "custom-title", customTitle: "New name" }) } };
  expect(decode([...records, rename]).session).toMatchObject({ title: "New name", title_source: "agent" });
});

test("the reported permission choices carry the names of the native modes", () => {
  const modes = [
    { value: "default", label: "Manual" },
    { value: "acceptEdits", label: "Accept edits" },
    { value: "plan", label: "Plan" },
    { value: "auto", label: "Auto" },
  ];
  const mode = (value: string) => decode([{ seq: 1, channel: "hook", label: "SessionStart", data: { text: JSON.stringify({ permission_mode: value }) } }]).session.config?.find((o) => o.id === "mode");
  expect(mode("plan")?.choices).toEqual(modes);
  expect(mode("bypassPermissions")?.choices).toEqual([...modes, { value: "bypassPermissions", label: "Bypass Permissions", full_access: true }]);
});

describe("a thinking block is what its signature says", () => {
  /** The head of a signature, up to the kind in its header; `before` are header fields ahead of the kind. */
  const signature = (kind: string, before = [0x08, 0x14, 0x18, 0x02, 0x38, 0x01]) => {
    const header = [...before, 0x42, kind.length, ...utf8Encode(kind)];
    return base64Encode(Uint8Array.from([0x08, 0x04, 0x12, 0xd6, 0x0a, 0x0a, header.length, ...header]));
  };
  /** A recorded message whose thinking line is written as `blocks`, one line each as the agent writes them, up to its tool call. */
  const message = (scenario: string, blocks: readonly JsonObject[], fields: JsonObject = {}) => {
    const records = raw(scenario);
    const child = scenario === "subagent";
    const block = (r: RawRecord) => {
      const line = r.channel === "transcript" ? recordObject(r) : {};
      return line.type === "assistant" && (line.isSidechain === true) === child ? (line.message as { content: JsonObject[] }).content[0]?.type : undefined;
    };
    const at = records.findIndex((r) => block(r) === "thinking");
    const line = recordObject(records[at]!);
    const lines = blocks.map((content, index) => ({
      ...records[at]!,
      data: { text: JSON.stringify({ ...line, uuid: `block-${index}`, message: { ...(line.message as JsonObject), ...fields, content: [content] } }) },
    }));
    const call = records.findIndex((r, index) => index > at && block(r) === "tool_use");
    const { items } = decode([...records.slice(0, at), ...lines, ...records.slice(at + 1, call + 1)].map((r, index) => ({ ...r, seq: index + 1 })));
    return items.slice(items.findIndex((item) => item.id === "block-0"));
  };
  const note = (text: string, sign = signature("narration")): JsonObject => ({ type: "thinking", thinking: text, signature: sign });

  test.each(["tool-call", "subagent"])("%s: a narration between the thinking and the call is a thinking summary", (scenario) => {
    const text = "The list is short.\n\nReading the file next.";
    const usage = { output_tokens_details: { thinking_tokens: 40 } };
    const items = message(scenario, [note("", signature("thinking")), note(`${text}\n\n`)], { usage });
    expect(items.map((item) => item.body)).toEqual([
      { type: "reasoning", redacted: true, summary: false, tokens: 40 },
      { type: "reasoning", text, summary: true },
      expect.objectContaining({ type: "tool_call" }),
    ]);
    expect(items[1]).toMatchObject({ fallback: text, actor: items[0]!.actor });
    expect(items[0]!.actor.kind).toBe(scenario === "subagent" ? "subagent" : "agent");
    expect(items[1]!.parent).toBe(items[0]!.parent);
  });

  test.each([null, "end_turn"])("a narration is a summary when the message stops with %p", (stop_reason) => {
    expect(message("tool-call", [note("Checking.\n\n")], { stop_reason })[0]!.body).toEqual({ type: "reasoning", text: "Checking.", summary: true });
  });

  test("the kind is found behind longer header fields", () => {
    const before = [0x08, 0x14, 0x18, 0x02, 0x2a, 64, ...new Array<number>(64).fill(0x42), 0x32, 13, ...new Array<number>(13).fill(0x42), 0x38, 0x01];
    expect(message("tool-call", [note("Checking.", signature("narration", before))])[0]!.body).toEqual({ type: "reasoning", text: "Checking.", summary: true });
  });

  test.each<[string, JsonObject]>([
    ["of the kind thinking", { signature: signature("thinking") }],
    ["with a UUID for a signature", { signature: "6f1d2c3b-4a59-4e68-8f70-123456789abc" }],
    ["without a signature", {}],
    ["with a signature that is not text", { signature: 7 }],
    ["with an empty signature", { signature: "" }],
    ["with a signature cut inside the kind", { signature: signature("narration").slice(0, 28) }],
    ["with a signature of continued varints", { signature: "/".repeat(400) }],
    ["with a signature that names the kind elsewhere", { signature: base64Encode(Uint8Array.from([0x42, 9, ...utf8Encode("narration")])) }],
  ])("thinking %s is no summary", (_, fields) => {
    const items = message("tool-call", [{ type: "thinking", thinking: "Weighing it.", ...fields }]);
    expect(items[0]!.body).toEqual({ type: "reasoning", text: "Weighing it.", summary: false, tokens: expect.any(Number) });
  });

  test("a narration without text and a redacted block are redacted thinking", () => {
    for (const block of [note(""), { type: "redacted_thinking", data: signature("narration") }]) {
      expect(message("tool-call", [block])[0]!.body).toEqual({ type: "reasoning", redacted: true, summary: false, tokens: expect.any(Number) });
    }
  });
});

describe("hooks first, the record after", () => {
  test("without the record, the hooks alone still give the turn, the call and its end", () => {
    const snapshot = decode(raw("tool-call").filter((r) => r.channel !== "transcript"));
    expect(snapshot.turns.map((t) => t.status)).toEqual(["completed"]);
    expect(snapshot.items.map((i) => [i.body.type, (i.body as { status?: string }).status])).toEqual([
      ["user_message", undefined],
      ["tool_call", "completed"],
    ]);
  });

  test("a message that hangs under an older one is a rewind: the turns after it are gone", () => {
    const snapshot = decode(raw("edit-resend"));
    const texts = snapshot.items.flatMap((i) => (i.body.type === "user_message" ? [(i.body as { text: string }).text] : []));
    expect(texts).toEqual(["Reply with exactly: first", "Reply with exactly: edited"]);
  });
});

describe("a prompt Claude Code delivers itself", () => {
  const before = raw("prompt-and-answer");
  const lines = before.filter((r) => r.channel === "transcript" && typeof recordObject(r).uuid === "string");
  const file = lines.at(-1)!.file!;
  const parent = String(recordObject(lines.at(-1)!).uuid);
  const start = Date.parse(before.at(-1)!.observed_at!) + 3_600_000;
  /** Records an hour after the recorded turn: hooks, and record lines that each hang under the one before. */
  function after(steps: readonly { hook?: string; ms: number; data: JsonObject }[]): RawRecord[] {
    let last = parent;
    return steps.map(({ hook, ms, data }, index) => {
      const observed_at = new Date(start + ms).toISOString();
      const seq = before.at(-1)!.seq + 1 + index;
      if (hook) return { seq, channel: "hook", label: hook, observed_at, data: { text: JSON.stringify({ hook_event_name: hook, ...data }) } };
      const line = { parentUuid: last, isSidechain: false, timestamp: observed_at, ...data };
      last = String(data.uuid);
      return { seq, channel: "transcript", observed_at, file, data: { text: JSON.stringify(line) } };
    });
  }
  const answer = (uuid: string, text: string) => ({ type: "assistant", uuid, message: { id: `msg-${uuid}`, role: "assistant", content: [{ type: "text", text }], stop_reason: "end_turn" } });
  const prompt = "Check the nightly build and report.";
  const delivered = (fields: JsonObject) =>
    after([
      { hook: "UserPromptSubmit", ms: 0, data: { prompt_id: "due", prompt } },
      { ms: 10, data: { type: "system", subtype: "scheduled_task_fire", uuid: "fire", taskKind: "loop", content: "Claude resuming /loop wakeup" } },
      { ms: 40, data: { type: "user", uuid: "due-line", promptId: "due", isMeta: true, message: { role: "user", content: prompt }, ...fields } },
      { ms: 6_000, data: answer("due-answer", "The build is green.") },
      { hook: "Stop", ms: 6_100, data: { prompt_id: "due" } },
      { ms: 6_200, data: { type: "system", subtype: "turn_duration", uuid: "due-end", durationMs: 6_000 } },
      { hook: "UserPromptSubmit", ms: 60_000, data: { prompt_id: "next", prompt: "Thanks" } },
      { ms: 60_040, data: { type: "user", uuid: "next-line", promptId: "next", promptSource: "typed", origin: { kind: "human" }, message: { role: "user", content: "Thanks" } } },
      { ms: 62_000, data: answer("next-answer", "Any time.") },
    ]);
  const texts = (records: readonly RawRecord[]) => {
    const { turns, items } = decode([...before, ...records]);
    return turns.slice(1).map((turn) => [turn.id, turn.initiator.kind, ...items.filter((i) => i.turn === turn.id && !i.hidden).map((i) => i.fallback)]);
  };
  const rewinds = (records: readonly RawRecord[]) => {
    const found: unknown[] = [];
    runDecoder(terminalDecoder(), [...before, ...records], (output) => void (output.rewind && found.push(output.rewind)), { drain: true });
    return found;
  };

  test("a scheduled prompt starts its own turn, woken by the schedule, and keeps its answer", () => {
    const records = delivered({ promptSource: "system", scheduledTaskId: "5f0c2a1b" });
    expect(texts(records)).toEqual([
      ["due", "system", prompt, "The build is green."],
      ["next", "user", "Thanks", "Any time."],
    ]);
    const { turns, items } = decode([...before, ...records]);
    expect(turns[1]).toMatchObject({ wake: { kind: "schedule", event: "due-line" }, status: "completed" });
    expect(items.find((i) => i.id === "due-line")).toMatchObject({ actor: { kind: "system" }, body: { type: "background_event", kind: "schedule", text: prompt } });
    expect(rewinds(records)).toEqual([]);
  });

  test("a scheduled prompt recorded after its hook was shown alone keeps its answer too", () => {
    const records = delivered({ promptSource: "system", scheduledTaskId: "5f0c2a1b" });
    const late = records.map((r, i) => (i === 1 || i === 2 ? { ...r, observed_at: new Date(start + RECORD_WAIT_MS + 500).toISOString() } : r));
    expect(texts(late)).toEqual([
      ["due", "system", prompt, "The build is green."],
      ["next", "user", "Thanks", "Any time."],
    ]);
    const { turns, items } = decode([...before, ...late]);
    expect(turns[1]!.wake).toEqual({ kind: "schedule", event: "prompt-due" });
    expect(items.find((i) => i.id === "prompt-due")).toMatchObject({ actor: { kind: "system" }, body: { type: "background_event", kind: "schedule", text: prompt } });
    expect(rewinds(late)).toEqual([]);
  });

  test("another prompt from the system starts its own turn, its text hidden", () => {
    const records = delivered({ promptSource: "system", origin: { kind: "peer" } });
    expect(decode([...before, ...records]).items.find((i) => i.id === "due-line")).toMatchObject({ hidden: true, body: { type: "user_message", origin: "system", text: prompt } });
    expect(texts(records)).toEqual([
      ["due", "system", "The build is green."],
      ["next", "user", "Thanks", "Any time."],
    ]);
    expect(rewinds(records)).toEqual([]);
  });

  test("a scheduled prompt gives an imported session no title", () => {
    const line = (data: JsonObject) => JSON.stringify({ type: "user", sessionId: "s", timestamp: "2026-01-01T00:00:00.000Z", ...data });
    const due = line({ isMeta: true, promptSource: "system", scheduledTaskId: "5f0c2a1b", message: { role: "user", content: prompt } });
    const typed = line({ message: { role: "user", content: "Thanks" } });
    expect(history.summarize(utf8Encode(`${due}\n${typed}\n`), utf8Encode(""))?.title).toBe("Thanks");
  });

  test("a turn the record never showed is no sign of a rewind", () => {
    // A context line that names no source: its answer stays with the turn above it, and nothing is taken off the timeline.
    const records = delivered({});
    expect(rewinds(records)).toEqual([]);
    expect(texts(records).map(([id]) => id)).toEqual(["due", "next"]);
  });
});

describe("Claude Code compaction", () => {
  const records = raw("slash-command");
  const finished = records.slice(0, records.findIndex((r) => r.channel === "transcript" && recordObject(r).subtype === "turn_duration") + 1);
  const last = finished.at(-1)!;
  // An hour after the recorded turn, keep the recorded OSC offsets around the two hooks.
  const start = Date.parse(last.observed_at!) + 3_600_000;
  const at = (ms: number) => new Date(start + ms).toISOString();
  const working: RawRecord = { seq: last.seq + 1, channel: "osc", observed_at: at(0), data: { text: "state=working:app=claude-code" } };
  const pre: RawRecord = { seq: last.seq + 2, channel: "hook", label: "PreCompact", observed_at: at(17), data: { text: JSON.stringify({ trigger: "auto" }) } };
  const post: RawRecord = { ...pre, seq: last.seq + 3, label: "PostCompact", observed_at: at(59_984) };
  const end = (state: string): RawRecord => ({ seq: last.seq + 4, channel: "osc", observed_at: at(60_000), data: { text: `state=${state}:app=claude-code` } });
  const line = (offset: number, data: JsonObject): RawRecord => ({ seq: last.seq + offset, channel: "transcript", observed_at: at(60_200), data: { text: JSON.stringify(data) } });
  const boundary = line(5, { type: "system", subtype: "compact_boundary", uuid: "boundary", compactMetadata: { trigger: "auto" } });
  const summary = line(6, { type: "user", isCompactSummary: true, uuid: "summary", message: { role: "user", content: "Previous conversation" } });
  const notice = line(7, { type: "system", subtype: "informational", parentUuid: "summary", content: "Compacted while idle" });

  test("without hooks, OSC done returns to idle after the quiet period without starting a turn", () => {
    const transcript = finished.filter((r) => r.channel === "transcript");
    expect(decode([...transcript, working]).session.state).toMatchObject({ activity: "working", evidence: "osc" });
    const { session, turns } = decode([...transcript, working, end("done")]);
    expect(session.state).toMatchObject({ activity: "idle", evidence: "osc" });
    expect(turns).toEqual(decode(transcript).turns);
  });

  test("a prompt arriving while OSC done is debounced keeps working", () => {
    const decoder = terminalDecoder();
    decoder.decode(working);
    const done = decoder.decode(end("done"));
    expect(done.events).toEqual([]);
    expect(done.wake_at).toBe(start + 60_000 + DONE_QUIET_MS);
    decoder.decode({ seq: last.seq + 5, channel: "hook", label: "UserPromptSubmit", observed_at: at(60_100), data: { text: JSON.stringify({ prompt_id: "next", prompt: "Continue" }) } });
    expect(decoder.tick!(done.wake_at!).events).toEqual([]);
  });

  test.each(["done", "idle"])("PostCompact restores idle before OSC %s and the compaction stays on the previous turn", (state) => {
    const prefix = [...finished, working, pre];
    expect(decode(prefix).session.state).toMatchObject({ activity: "working", evidence: "osc" });
    expect(decode([...prefix, post]).session.state).toMatchObject({ activity: "idle", evidence: "hook" });
    expect(decode([...prefix, post, end(state)]).session.state.evidence).toBe("hook");
    const { session, turns, items } = decode([...prefix, post, end(state), boundary, summary, notice]);
    expect(session.state).toMatchObject({ activity: "idle", evidence: "transcript" });
    const previous = decode(finished);
    expect(turns).toEqual(previous.turns);
    const turn = previous.turns[0]!.id;
    expect(items.slice(previous.items.length)).toMatchObject([
      { turn, body: { type: "compaction", trigger: "auto" } },
      { turn, body: { type: "notice", name: "informational" } },
    ]);
  });

  test("the boundary restores idle when PreCompact suppresses OSC and PostCompact is missing", () => {
    const prefix = [...finished, working, pre, end("done")];
    expect(decode(prefix).session.state.activity).toBe("working");
    const { session, turns } = decode([...prefix, boundary]);
    expect(session.state).toMatchObject({ activity: "idle", evidence: "transcript" });
    expect(turns).toEqual(decode(finished).turns);
  });

  test("manual /compact stays working from its announcement until the command output", () => {
    const decoder = terminalDecoder();
    const postIndex = records.findIndex((r) => r.label === "PostCompact");
    for (const r of records.slice(0, postIndex)) decoder.decode(r);
    // The command announced by PreCompact is still pending when PostCompact arrives.
    expect(decoder.decode(records[postIndex]!).events).toEqual([{ type: "session_updated", patch: { context: null } }]);
    const output = records.findIndex((r) => r.channel === "transcript" && rawRecordText(r)?.includes("<local-command-stdout>"));
    const before = decode(records.slice(0, output));
    const turn = before.turns.at(-1)!.id;
    expect(before.session.state).toMatchObject({ activity: "working", turn });
    expect(before.items.at(-1)).toMatchObject({ turn, body: { type: "compaction", trigger: "manual" } });
    const after = decode(records.slice(0, output + 1));
    expect(after.turns.at(-1)).toMatchObject({ id: turn, status: "completed" });
    expect(after.session.state.activity).toBe("idle");
  });

  test("automatic compaction inside a turn leaves it running", () => {
    const running = records.slice(
      0,
      records.findIndex((r) => r.label === "Stop"),
    );
    const { session, turns, items } = decode([...running, working, pre, post, end("done"), boundary, summary]);
    expect(turns).toMatchObject([{ status: "running" }]);
    expect(session.state).toMatchObject({ activity: "working", turn: turns[0]!.id });
    expect(items.at(-1)).toMatchObject({ turn: turns[0]!.id, body: { type: "compaction", trigger: "auto" } });
  });
});

describe("Claude Code API errors", () => {
  const message =
    "API Error: Request rejected (429) · upstream account quota usage limit has been reached; an account becomes available again at 10:43 UTC (in 48m)（额度已用完，约 18:43 北京时间恢复）";
  const error = { name: "usage_limit", message };
  const hook = { hook_event_name: "StopFailure", error: "rate_limit", last_assistant_message: message };
  const assistant = {
    type: "assistant",
    uuid: "failure",
    isApiErrorMessage: true,
    error: "rate_limit",
    apiErrorStatus: 429,
    apiErrorType: "rate_limit_error",
    apiErrorIsTransient: false,
    message: { model: "<synthetic>", stop_reason: "stop_sequence", content: [{ type: "text", text: message }] },
  };
  const failure: RawRecord = { seq: 9381, channel: "hook", data: { text: JSON.stringify(hook) } };
  const bare = { ...failure, data: { text: JSON.stringify({ hook_event_name: "StopFailure", error: "rate_limit" }) } };
  const line: RawRecord = { seq: 9383, channel: "transcript", data: { text: JSON.stringify(assistant) } };
  const transient = { ...line, data: { text: JSON.stringify({ ...assistant, apiErrorIsTransient: true }) } };
  const osc: RawRecord = { seq: 9444, channel: "osc", data: { text: `state=error:app=claude-code:msg=${base64Encode(utf8Encode(message))}` } };
  const retry: RawRecord = { seq: 9445, channel: "hook", label: "UserPromptSubmit", data: { text: JSON.stringify({ prompt_id: "next", prompt: "Try again" }) } };
  const retryAt = "2026-12-16T09:54:34.000Z";
  const retryLine: RawRecord = {
    seq: 9445,
    channel: "transcript",
    observed_at: retryAt,
    data: { text: JSON.stringify({ type: "user", parentUuid: "failure", uuid: "next", message: { content: "Try again" } }) },
  };

  test("StopFailure reports the full quota message and fails the turn", () => {
    const { session, turns, items } = decode([failure]);
    expect(session.state.error).toEqual(error);
    expect(session.state).toMatchObject({ activity: "idle", evidence: "hook" });
    expect(turns).toMatchObject([{ status: "failed", stop_reason: "error", error }]);
    expect(items).toMatchObject([{ body: { type: "error", ...error }, fallback: message }]);
  });

  test("a non-transient transcript error alone stops the turn", () => {
    const { session, turns, items } = decode([line]);
    expect(session.state.error).toEqual(error);
    expect(session.state).toMatchObject({ activity: "idle", evidence: "transcript" });
    expect(turns).toMatchObject([{ status: "failed", stop_reason: "error", error }]);
    expect(items.map((i) => i.body)).toEqual([{ type: "error", ...error }]);
  });

  test("an OSC error without hooks survives an idle report", () => {
    const idle: RawRecord = { seq: 9445, channel: "osc", data: { text: "state=idle:app=claude-code" } };
    const { session, turns, items } = decode([osc, idle]);
    expect(session.state.error).toEqual(error);
    expect(session.state).toMatchObject({ activity: "idle", evidence: "osc" });
    expect(turns).toMatchObject([{ status: "failed", error }]);
    expect(items.map((i) => i.body)).toEqual([{ type: "error", ...error }]);
  });

  test("a fresh hook takes precedence over an OSC error", () => {
    const { session, turns, items } = decode([
      { ...retry, observed_at: retryAt },
      { ...osc, seq: 9446, observed_at: "2026-12-16T09:54:35.000Z" },
    ]);
    expect(session.state.error).toBeUndefined();
    expect(turns.map((t) => t.status)).toEqual(["running"]);
    expect(items.map((i) => i.body.type)).toEqual(["user_message"]);
  });

  test("a new transcript prompt clears the error without a hook", () => {
    const { session } = decode([line, retryLine]);
    expect(session.state.activity).toBe("working");
    expect(session.state.error).toBeUndefined();
  });

  test("an OSC error observed before a running or pending retry cannot stop it", () => {
    const late = { ...osc, seq: 9446, observed_at: "2026-12-16T09:54:33.332Z" };
    for (const start of [retryLine, { ...retry, observed_at: retryAt }]) {
      const { session, turns, items } = decode([line, start, late]);
      expect(session.state.error).toBeUndefined();
      expect(turns.map((t) => t.status)).toEqual(["failed", "running"]);
      expect(items.filter((i) => i.body.type === "error").map((i) => i.turn)).toEqual([turns[0]!.id]);
    }
    const current = decode([line, retryLine, { ...late, observed_at: retryAt }]);
    expect(current.turns.map((t) => t.status)).toEqual(["failed", "failed"]);
  });

  test("the hook, transcript and OSC report describe a single failure in any order", () => {
    for (const records of [
      [failure, line, osc],
      [failure, osc, line],
      [line, failure, osc],
      [line, osc, failure],
      [osc, failure, line],
      [osc, line, failure],
    ]) {
      const { session, turns, items } = decode(records.map((r, index) => ({ ...r, seq: index + 1 })));
      expect(session.state.error).toEqual(error);
      expect(turns).toHaveLength(1);
      expect(turns[0]).toMatchObject({ status: "failed", error });
      expect(items.map((i) => i.body)).toEqual([{ type: "error", ...error }]);
      expect(items[0]?.source.channel).toBe("transcript");
    }
  });

  test("UserPromptSubmit clears the error and a second rejection belongs to the new turn", () => {
    const records = [failure, line, retry];
    const { session } = decode(records);
    expect(session.state.activity).toBe("working");
    expect(session.state.error).toBeUndefined();
    const again = decode([...records, { ...failure, seq: 9446 }]);
    expect(again.session.state.error).toEqual(error);
    expect(again.turns.map((t) => t.status)).toEqual(["failed", "failed"]);
    expect(again.items.filter((i) => i.body.type === "error").map((i) => i.turn)).toEqual(again.turns.map((t) => t.id));
  });

  test("a code alone is never the message and a later transcript supplies the missing detail", () => {
    const first = decode([bare]);
    expect(first.session.state.error).toEqual({ name: "rate_limited", message: "The API request failed." });
    const after = decode([bare, line]);
    expect(after.session.state.error).toEqual(error);
    expect(after.turns).toMatchObject([{ error }]);
    expect(after.items.map((i) => i.body)).toEqual([{ type: "error", ...error }]);
    expect(after.items[0]?.source.records).toEqual([bare.seq, line.seq]);
  });

  test("late reports identified by the old prompt or its parent leave a retry running", () => {
    const user: RawRecord = { seq: 9380, channel: "transcript", data: { text: JSON.stringify({ type: "user", uuid: "u", promptId: "first", message: { content: "Hello" } }) } };
    const lateHook = { ...failure, seq: 9446, data: { text: JSON.stringify({ ...hook, prompt_id: "first" }) } };
    const lateLine = { ...line, seq: 9446, data: { text: JSON.stringify({ ...assistant, parentUuid: "u" }) } };
    for (const records of [
      [user, failure, retry, lateLine],
      [user, line, retry, lateHook],
    ]) {
      const { session, turns, items } = decode(records);
      expect(session.state.error).toBeUndefined();
      expect(turns.map((t) => t.status)).toEqual(["failed", "running"]);
      expect(items.filter((i) => i.body.type === "error").map((i) => i.turn)).toEqual(["first"]);
    }
  });

  test("an error object supplies the category and text when the hook has no assistant message", () => {
    const detail = { type: "overloaded_error", message: "The service is overloaded." };
    const record = { ...failure, label: "StopFailure", data: { text: JSON.stringify({ error: detail }) } };
    expect(decode([record]).session.state.error).toEqual({ name: "overloaded", message: detail.message });
  });

  test("a transient error leaves the turn running while the agent retries", () => {
    const { session, turns, items } = decode([transient]);
    expect(session.state.error).toBeUndefined();
    expect(turns).toMatchObject([{ status: "running" }]);
    expect(items).toMatchObject([{ body: { type: "error", ends_turn: false, message } }]);
    const stopped = decode([transient, { ...failure, seq: 9384 }]);
    expect(stopped.session.state.error).toEqual(error);
    expect(stopped.items.map((i) => i.body)).toEqual([{ type: "error", ...error }]);
  });

  test("a bare stop code or short OSC report keeps the transient quota explanation when the turn fails", () => {
    const short = { ...osc, data: { text: `state=error:app=claude-code:msg=${base64Encode(utf8Encode("Request rejected (429)"))}` } };
    for (const stop of [{ ...bare, seq: 9384 }, short]) {
      const { session, turns, items } = decode([transient, stop]);
      expect(session.state.error).toEqual(error);
      expect(turns).toMatchObject([{ status: "failed", error }]);
      expect(items.map((i) => i.body)).toEqual([{ type: "error", ...error }]);
    }
  });

  test("an ordinary reply can quote the same error without stopping the turn", () => {
    const reply = { ...line, data: { text: JSON.stringify({ type: "assistant", message: { content: message } }) } };
    const { session, items } = decode([reply]);
    expect(session.state.error).toBeUndefined();
    expect(items).toMatchObject([{ body: { type: "agent_message", text: message } }]);
  });
});

describe("a client's answer", () => {
  /**
   * The first permission of permission-allow, answered by a client by keys
   * instead of the held hook: its `input` records, then the agent's own
   * record of the call, then how the bridge's answer ended.
   */
  function answered(end: "answered" | "failed"): RawRecord[] {
    const records = raw("permission-allow");
    const respond = records.findIndex((r) => r.channel === "input" && r.label === "respond");
    const interaction = JSON.parse(rawRecordText(records[respond]!)!).interaction as string;
    const after = records
      .slice(respond)
      .filter((r) => r.channel !== "input")
      .slice(0, 5);
    const input = (data: object): RawRecord => ({ seq: 0, channel: "input", label: "respond", observed_at: after.at(-1)!.observed_at!, data: { text: JSON.stringify(data) } });
    const resolution = { outcome: "allowed", option: "yes", by: { route: "client" }, at: after.at(-1)!.observed_at! };
    const list = [
      ...records.slice(0, respond),
      { ...input({ kind: "respond", action: "keys:1", interaction }), observed_at: records[respond]!.observed_at! },
      ...after,
      input(end === "answered" ? { kind: "respond", interaction, action: "answered", resolution } : { kind: "respond", interaction, action: "failed", reason: "timed_out" }),
    ];
    return list.map((r, i) => ({ ...r, seq: i + 1 }));
  }

  test("while it is typed the agent's record does not settle the interaction; the bridge's record of the answer does", () => {
    const [permission] = decode(answered("answered")).interactions;
    expect([permission?.state, permission?.resolution?.by.route, permission?.resolution?.option]).toEqual(["resolved", "client", "yes"]);
  });

  test("an answer that failed leaves nothing in waiting: the agent's record held back meanwhile settles it", () => {
    const [permission] = decode(answered("failed")).interactions;
    expect([permission?.state, permission?.resolution?.outcome, permission?.resolution?.by.route]).toEqual(["resolved", "allowed", "terminal"]);
    // Without the failed record the interaction would wait for an answer that never comes.
    const waiting = decode(answered("failed").slice(0, -1)).interactions[0];
    expect(waiting?.state).toBe("pending");
  });
});

describe("screen rules", () => {
  test.each([
    [" ☐ Color", "Enter to select · ↑/↓ to navigate · Esc to cancel", "Type something.", "single"],
    ["  Ask · Color", "↑/↓ to navigate · enter to select · esc to cancel", "Type something else", "single"],
    ["  Ask · Color", "↑/↓ to navigate · space to toggle · esc to cancel", "Type something else", "multi"],
    ["  Ask  Pet   Color   Submit", "↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel", "Type something else", "single"],
    ["  Ask · Color", "↑/↓ to navigate · enter to submit · ctrl+g to edit in Vim · esc to cancel", "Type something else", "single"],
    ["  Ask · Color", "↑/↓ to navigate · enter to submit · esc to cancel", "Type something else", "single"],
    ["  Ask · Color", "↑/↓ to navigate · enter to confirm · ctrl+g to edit in VS Code · esc to cancel", "Type something else", "multi"],
  ])("recovers the visible question and its free-text choice from %s (%s)", (header, footer, other, mode) => {
    const box = mode === "multi" ? "[ ] " : "";
    const lines = [header, "  Do you want to choose a color?", `  ❯ 1. ${box}Blue`, `    2. ${box}${other}`, footer];
    const styles = [header.endsWith("Submit") ? [{ start: header.indexOf("Color") - 1, length: 7, inverse: true }] : []];
    const { dialog } = parseScreen({ cols: 100, rows: lines.length, lines, styles, cursor: { row: 2, col: 2 } });
    expect(dialog?.questions).toEqual([{ id: "q1", header: "Color", text: "Do you want to choose a color?", mode, options: [{ id: "blue", label: "Blue" }], allow_other: true }]);
    expect(dialog?.options.map((o) => o.id)).toEqual(["blue"]);
  });

  test.each([
    ["permission-allow", "permission", "Do you want to proceed?"],
    ["plan-approval", "plan_approval", "Would you like to proceed?"],
    ["question", "question", "Which color do you prefer?"],
    ["question", "question", "Which fruits do you like?"],
    ["mcp-form", "form", "MCP server “form” requests your input"],
  ])("reattach recovers a missed %s request (%s, %s) despite earlier hooks", async (scenario, kind, prompt) => {
    const hook = JSON.parse(rawRecordText(raw(scenario).find((r) => r.label === "SessionStart")!)!);
    const session: string = hook.session_id;
    const frames = screens(scenario);
    const index = frames.findIndex((f) => parseScreen(f).dialog?.prompt === prompt);
    const frame = frames[index];
    if (!frame) throw new Error(`Missing ${scenario} screen for ${JSON.stringify(prompt)}`);
    const dialog = parseScreen(frame).dialog!;
    const spec = { id: session, agent: claudeCode.id, agent_version: VERSION, native_id: session, terminal: { writable: true, cols: frame.cols, rows: frame.rows, screen: true } };
    const world = new World({ adapters: [claudeCode] });
    await world.open(spec);
    await world.hook(claudeCode.id, hook, session);
    // With hooks still connected the screen alone must wait for the request.
    await world.screen(session, frame);
    const before = await (await world.connect("before")).subscribe(session);
    expect(before.interactions).toHaveLength(0);

    const next = world.restart();
    await next.open({ ...spec, reattach: { run: before.session.run!.id } });
    await next.screen(session, frame);
    const snapshot = await (await next.connect("after")).subscribe(session);
    expect(snapshot.session.state).toMatchObject({ activity: "waiting", waiting_on: kind });
    expect(snapshot.interactions).toHaveLength(1);
    const card = snapshot.interactions[0]!;
    expect(card).toMatchObject({ kind, prompt, state: "pending", source: { channel: "screen" } });
    expect(card.options.map((o) => o.id)).toEqual(dialog.options.map((o) => o.id));
    if (kind === "question") {
      expect(card.questions).toHaveLength(1);
      expect(card.questions).toEqual(dialog.questions);
      expect(card.answerable).toEqual(["client", "terminal"]);
    }

    // A second restart must keep the existing request and its identity.
    const again = next.restart();
    await again.open({ ...spec, reattach: { run: before.session.run!.id } });
    await again.screen(session, frame);
    const phone = await again.connect("phone");
    expect((await phone.subscribe(session)).interactions.map((i) => i.id)).toEqual([card.id]);
    const terminal = (await phone.call("terminal/attach", { session })) as { channel: number };
    phone.type(terminal.channel, "\x1b");
    await again.settle();
    expect(again.typed(session)).toContain("\x1b");
    const closed = frames.slice(index + 1).find((f) => !parseScreen(f).dialog);
    if (!closed) throw new Error(`Missing ${scenario} screen after dismissing ${JSON.stringify(prompt)}`);
    await again.screen(session, closed);
    expect(phone.snapshot(session).interactions[0]?.state).toBe("resolved");
  });

  test("a permission dialog: options by their text, with what choosing them means", () => {
    const dialog = screens("permission-allow")
      .map(parseScreen)
      .find((s) => s.dialog)?.dialog;
    expect(dialog?.rule).toBe("permission@6");
    expect(dialog?.options.map((o) => [o.id, o.kind, o.persists === true, o.keys])).toEqual([
      ["yes", "allow_once", false, ["1"]],
      ["yes_and_always_allow_access_to_path_to_repo_from_this_project", "allow_always", true, ["2"]],
      ["yes_and_switch_to_auto_mode", "allow_session", false, ["3"]],
      ["no", "deny", false, ["4"]],
    ]);
  });

  test.each([
    { source: "screen", action: "accept", keys: "2", outcome: "answered" },
    { source: "screen", action: "decline", keys: "\x1b", outcome: "denied" },
    { source: "screen", action: "cancel", keys: "\x1b", outcome: "cancelled" },
    { source: "hook", action: "decline", keys: "\x1b", outcome: "denied" },
    { source: "hook", action: "cancel", keys: "\x1b", outcome: "cancelled" },
  ])("a $source question yields to local typing, then records $outcome exactly once", async ({ source, action, keys, outcome }) => {
    const frames = screens("question");
    const index = frames.findIndex((frame) => parseScreen(frame).dialog?.prompt === "Which color do you prefer?");
    const frame = frames[index]!;
    const world = new World({ adapters: [claudeCode] });
    const session = await world.open({ id: "screen-question", agent: claudeCode.id, agent_version: VERSION, terminal: { writable: true, cols: frame.cols, rows: frame.rows, screen: true } });
    const phone = await world.connect("phone");
    await phone.subscribe(session);
    const request = source === "hook" ? recordObject(raw("question").find((r) => r.label === "PermissionRequest")!) : undefined;
    if (request) {
      void world.hookLater(claudeCode.id, request, session);
      await world.settle();
    }
    await world.screen(session, frame);
    const card = () => phone.snapshot(session).interactions[0]!;
    const answers = action === "accept" ? [{ question: "q1", options: ["blue"] }] : undefined;
    const params = () => ({ session, interaction: card().id, occurrence: card().occurrence, action, answers });
    expect(card().source.channel).toBe(source);
    await world.bridge.onLocalInput(session);
    expect(await phone.fails("interaction/respond", params())).toBe("local_input");
    expect(world.typed(session)).toBe("");
    await world.advance(2000);
    const target = params();
    const id = phone.send({ method: "interaction/respond", params: target });
    await world.settle();
    expect(world.typed(session)).toBe(keys);
    expect(card().state).toBe("resolving");
    expect(world.hookAnswers).toEqual([]);
    await world.screen(session, frames.slice(index + 1).find((f) => !parseScreen(f).dialog)!);
    expect(phone.answers.get(id)?.ok).toBe(true);
    expect(world.hookAnswers).toEqual(request ? [{ session, payload: request, status: 200, body: undefined }] : []);
    const resolution = { outcome, by: { route: "client" }, ...(answers ? { answers } : {}) };
    expect(card()).toMatchObject({ state: "resolved", occurrence: target.occurrence, resolution });
    expect(decode(await world.store.readRaw(session)).interactions).toMatchObject([{ state: outcome === "cancelled" ? "cancelled" : "resolved", resolution }]);
    expect(world.typed(session)).toBe(keys);
  });

  test("the trust screen is a dialog and a startup screen in the way", () => {
    const state = screens("startup-dialog")
      .map(parseScreen)
      .find((s) => s.dialog);
    expect(state?.blocker?.kind).toBe("trust");
    expect(state?.dialog?.options.find((o) => o.persists)?.label).toBe("Yes, I trust this folder");
  });

  test.each([
    ["startup-dialog", "terminal"],
    ["trust-dialog-remote", "client"],
  ])("%s completes even when OSC idle beats the screen confirming trust", (scenario, route) => {
    const records = raw(scenario);
    const clear = records.findIndex((r) => r.channel === "osc" && r.label === "clear");
    const opening = records.slice(0, clear + 1);
    const idle = records.find((r) => r.channel === "osc" && r.label === "idle")!;
    const gone = records.slice(clear + 1).find((r) => r.channel === "screen")!;
    const answers = records.filter((r) => r.channel === "input" && recordObject(r).action === "answered");
    for (const order of [
      [idle, gone, ...answers],
      [gone, idle, ...answers],
      [gone, ...answers, idle],
    ]) {
      const snapshot = decode([...opening, ...order].map((r, index) => ({ ...r, seq: index + 1 })));
      expect(snapshot.turns).toMatchObject([{ initiator: { kind: "system" }, status: "completed" }]);
      expect(snapshot.turns[0]!.stop_reason).toBeUndefined();
      expect(snapshot.interactions).toMatchObject([{ state: "resolved", resolution: { by: { route }, option: "yes_i_trust_this_folder" } }]);
    }
  });

  test("OSC idle still interrupts a running user turn without hooks", () => {
    const records = raw("prompt-and-answer");
    const prompt = records.find((r) => r.channel === "transcript" && recordObject(r).type === "user")!;
    const idle: RawRecord = { seq: prompt.seq + 1, channel: "osc", data: { text: "state=idle:app=claude-code" } };
    expect(decode([prompt, idle]).turns).toMatchObject([{ status: "interrupted", stop_reason: "cancelled" }]);
  });

  test("the input box: typed text is a draft, dim text is not", () => {
    const [draft] = screens("local-typing")
      .map(parseScreen)
      .filter((s) => s.input?.text !== undefined);
    expect(draft?.input).toEqual({ ready: true, empty: false, text: "draft text that stays" });
    const box = (text: string, dim: boolean): ScreenSnapshot => ({
      cols: 40,
      rows: 4,
      cursor: { row: 1, col: 2 },
      lines: ["─".repeat(40), `❯ ${text}`, "─".repeat(40), "  ⏸ manual mode on"],
      styles: [[], dim ? [{ start: 2, length: text.length, dim: true }] : [], [], []],
    });
    expect(parseScreen(box('Try "how does <filepath> work?"', true)).input).toEqual({ ready: true, empty: true });
    expect(parseScreen(box("commit this", true)).input).toEqual({ ready: true, empty: true, suggestion: "commit this" });
    expect(parseScreen(box("commit this", false)).input).toEqual({ ready: true, empty: false, text: "commit this" });
    expect(parseScreen(box("", false)).observed?.mode).toBe("default");
  });
});

describe("history and commands", () => {
  test("session files are one directory down; the projects directory is listed into", () => {
    const projects = "/path/to/user/.claude/projects";
    expect(history.roots({ home: "/path/to/user", env: {} })).toEqual([projects]);
    expect(history.classify(`${projects}/-path-to-repo`)).toBe("directory");
    expect(history.classify(`${projects}/-path-to-repo/01a22fa2-8585-73bf-941d-c3092ec94a89.jsonl`)).toBe("session");
    expect(history.classify(`${projects}/-path-to-repo/01a22fa2-8585-73bf-941d-c3092ec94a89`)).toBe("other");
    expect(history.classify(`${projects}/-path-to-repo/01a22fa2-8585-73bf-941d-c3092ec94a89/subagents/agent-a1.jsonl`)).toBe("other");
    expect(history.classify("/path/to/user/.claude/history.jsonl")).toBe("other");
  });

  test("a session file is summarized from its first and last lines", () => {
    const records = raw("prompt-and-answer").filter((r) => r.channel === "transcript" && r.label === undefined);
    const text = records.map((r) => `${rawRecordText(r)}\n`).join("");
    const bytes = utf8Encode(text);
    const info = history.summarize(bytes.slice(0, 64 * 1024), bytes.slice(Math.max(0, bytes.length - 64 * 1024)));
    expect(info?.native_id).toBe(JSON.parse(rawRecordText(records[0]!)!).sessionId);
    const { title } = recordedTitles(records).at(-1)!;
    expect([info?.cwd, info?.title, info?.resumable]).toEqual(["/path/to/repo", title, true]);
    const withoutTitle = utf8Encode(
      text
        .split("\n")
        .filter((line) => !line.includes('"type":"ai-title"'))
        .join("\n"),
    );
    expect(history.summarize(withoutTitle, withoutTitle)?.title).toBe("Reply with exactly one word: pong");
    expect(info!.created_at! <= info!.last_activity_at!).toBe(true);
  });

  test("command files: front matter or the first line describes them", () => {
    expect(commands.builtin("2.1.322").find((c) => c.name === "model")?.interactive).toBe(true);
    expect(commands.parse!("/r/.claude/commands/hello.md", utf8Encode("---\ndescription: Say hello\nargument-hint: <name>\n---\nSay hello to $ARGUMENTS.\n"))).toEqual({
      name: "hello",
      description: "Say hello",
      input_hint: "<name>",
      source: "user",
    });
    expect(commands.parse!("/r/.claude/commands/hi.md", utf8Encode("# Say hi\n"))?.description).toBe("Say hi");
    expect(commands.parse!("/r/.claude/commands/notes.txt", utf8Encode("x"))).toBeUndefined();
  });
});

test("a large output the agent saved (followed as an attachment) is read in pieces that join to it byte for byte", () => {
  const split = claudeCode.forms.terminal.sources.transcript!.split!;
  const path = "/path/to/user/.claude/projects/-p/01a22fa2-8585-73bf-941d-c3092ec94a89/tool-results/b1.txt";
  const text = `${"é".repeat(700_000)}\nlast line without a newline`;
  const bytes = utf8Encode(text);
  const saved = { path, role: "attachment" as const, key: "toolu_1" };
  const whole = split(bytes, saved);
  expect(whole.consumed).toBe(bytes.length);
  expect(whole.records.map((r) => utf8Decode(r)).join("")).toBe(text);
  // A character cut by the end of what was read waits for the rest.
  const cut = split(bytes.slice(0, 3), saved);
  expect(cut.consumed).toBe(2);
  // Session records still split into lines.
  expect(split(utf8Encode('{"a":1}\n{"b":'), { path: "/path/to/user/.claude/projects/-p/s.jsonl", role: "main" }).records.length).toBe(1);
});

test("a synchronous Agent completed by PostToolUse alone keeps the hook's end time", () => {
  const at = "2026-12-12T22:00:00.000Z";
  const payload = { tool_name: "Agent", tool_use_id: "launch", tool_response: { agentId: "child", status: "completed" } };
  const snapshot = decode([{ seq: 1, channel: "hook", label: "PostToolUse", observed_at: at, data: { text: JSON.stringify(payload) } }]);
  expect(snapshot.session.state.subagents).toMatchObject([{ id: "child", status: "completed", ended_at: at }]);
});

describe("TaskStop", () => {
  const at = "2026-12-16T05:43:37.000Z";

  function running(scenario: string) {
    const records = raw(scenario);
    const prefix = records.slice(
      0,
      records.findIndex((r) => r.label === "Stop"),
    );
    const background = decode(prefix).session.state.background!;
    return { prefix, background, task: background.tasks![0]! };
  }

  function transcript(prefix: RawRecord[], input: JsonObject, result: JsonObject | string, error?: string): RawRecord[] {
    const seq = prefix.at(-1)!.seq;
    const call = { type: "tool_use", id: "stop", name: "TaskStop", input };
    const content = error ? `<tool_use_error>${error}</tool_use_error>` : JSON.stringify(result);
    const block = { type: "tool_result", tool_use_id: call.id, content, ...(error && { is_error: true }) };
    const assistant = { type: "assistant", message: { role: "assistant", content: [call] } };
    const user = { type: "user", timestamp: at, message: { role: "user", content: [block] }, toolUseResult: result };
    return [
      ...prefix,
      { seq: seq + 1, channel: "transcript", observed_at: at, data: { text: JSON.stringify(assistant) } },
      { seq: seq + 2, channel: "transcript", observed_at: at, data: { text: JSON.stringify(user) } },
    ];
  }

  function postToolUse(prefix: RawRecord[], input: JsonObject, result: JsonObject): RawRecord {
    const payload = { tool_name: "TaskStop", tool_use_id: "stop", tool_input: input, tool_response: result };
    return { seq: prefix.at(-1)!.seq + 1, channel: "hook", label: "PostToolUse", observed_at: "2026-12-16T05:43:36.900Z", data: { text: JSON.stringify(payload) } };
  }

  test("the transcript cancels only the named shell without a notification", () => {
    const { prefix, background, task } = running("background-stop");
    const result = { message: `Successfully stopped task: ${task.id} (${task.command})`, task_id: task.id, task_type: "local_bash", command: task.command! };
    const snap = decode(transcript(prefix, { task_id: task.id }, result));
    expect(snap.session.state.background).toEqual({
      count: 1,
      tasks: [background.tasks![1]!],
      ended: [{ ...task, status: "cancelled", ended_at: at, stoppable: false }],
    });
    expect(snap.items.some((i) => i.body.type === "background_event")).toBe(false);
  });

  test("the result id takes precedence over the input when stopping a monitor", () => {
    const { prefix, task } = running("monitor-start");
    const snap = decode(transcript(prefix, { task_id: "alias" }, { task_id: task.id, task_type: "local_bash", command: task.command! }));
    expect(snap.session.state.background).toMatchObject({ count: 0, tasks: [], ended: [{ id: task.id, kind: "monitor", status: "cancelled", ended_at: at, events: 0 }] });
  });

  test.each(["task_id", "shell_id"])("falls back to the input %s when the result omits the id", (key) => {
    const { prefix, task } = running("background-stop");
    const snap = decode(transcript(prefix, { [key]: task.id }, { message: `Task ${task.id} is stopped.` }));
    expect(snap.session.state.background?.ended).toMatchObject([{ id: task.id, status: "cancelled" }]);
  });

  test("PostToolUse alone cancels the task and the later transcript preserves its end time", () => {
    const { prefix, task } = running("background-stop");
    const input = { task_id: task.id };
    const result = { task_id: task.id, task_type: "local_bash" };
    const hook = postToolUse(prefix, input, result);
    const records = [...prefix, hook];
    const stopped = decode(records).session.state.background;
    expect(stopped).toMatchObject({ count: 1, ended: [{ id: task.id, status: "cancelled", ended_at: hook.observed_at }] });
    expect(decode(transcript(records, input, result)).session.state.background).toEqual(stopped);
  });

  test("a later PostToolUse preserves the cancellation recorded by the transcript", () => {
    const { prefix, task } = running("background-stop");
    const input = { task_id: task.id };
    const result = { task_id: task.id, task_type: "local_bash" };
    const records = transcript(prefix, input, result);
    const stopped = decode(records).session.state.background;
    expect(stopped).toMatchObject({ count: 1, ended: [{ id: task.id, status: "cancelled", ended_at: at }] });
    const hook = { ...postToolUse(records, input, result), observed_at: "2026-12-16T05:43:37.100Z" };
    expect(decode([...records, hook]).session.state.background).toEqual(stopped);
  });

  test("failed calls and unstructured results leave the task running", () => {
    const { prefix, background, task } = running("background-stop");
    const input = { task_id: task.id };
    const error = `No task found with ID: ${task.id}`;
    expect(decode(transcript(prefix, input, `Error: ${error}`, error)).session.state.background).toEqual(background);
    expect(decode(transcript(prefix, input, { task_id: task.id }, error)).session.state.background).toEqual(background);
    expect(decode(transcript(prefix, input, `Successfully stopped task: ${task.id}`)).session.state.background).toEqual(background);
    const failure = { ...postToolUse(prefix, input, { task_id: task.id }), label: "PostToolUseFailure" };
    expect(decode([...prefix, failure]).session.state.background).toEqual(background);
  });

  test("unknown and already ended ids leave the other shell and history alone", () => {
    const records = raw("background-stop");
    const prefix = records.slice(0, records.findIndex((r) => rawRecordText(r)?.includes("<status>killed</status>")) + 1);
    const before = decode(prefix).session.state.background!;
    for (const task_id of ["unknown", before.ended![0]!.id]) {
      expect(decode(transcript(prefix, { task_id }, { task_id })).session.state.background).toEqual(before);
    }
  });

  test("cancelling a child updates its launch and the session index", () => {
    const { prefix, task } = running("subagent-stop");
    const snap = decode(transcript(prefix, { task_id: task.id }, { task_id: task.id, task_type: "local_agent" }));
    const child = { id: task.id, status: "cancelled", ended_at: at };
    expect(snap.session.state.background).toMatchObject({ count: 0, tasks: [], ended: [child] });
    expect(snap.session.state.subagents).toMatchObject([child]);
    expect(snap.items.find((i) => i.id === task.tool_call)?.body).toMatchObject({ subagent: child });
  });

  test("a late result cannot change a completed child's status", () => {
    const records = raw("subagent-message");
    const before = decode(records).session.state;
    const task_id = before.subagents![0]!.id;
    const after = decode(transcript(records, { task_id }, { task_id, task_type: "local_agent" })).session.state;
    expect(after.subagents).toEqual(before.subagents);
    expect(after.background).toEqual(before.background);
  });

  test("the transcript for a stop already seen by hook cannot cancel a resumed child", () => {
    const { prefix, task } = running("subagent-stop");
    const input = { task_id: task.id };
    const result = { task_id: task.id, task_type: "local_agent" };
    const hook = postToolUse(prefix, input, result);
    const start = prefix.find((r) => r.label === "SubagentStart")!;
    const resume = { ...start, seq: hook.seq + 1, observed_at: "2026-12-16T05:43:36.950Z" };
    const snap = decode(transcript([...prefix, hook, resume], input, result));
    expect(snap.session.state.subagents).toMatchObject([{ id: task.id, status: "running", started_at: resume.observed_at }]);
    expect(snap.session.state.background?.tasks).toMatchObject([{ id: task.id, status: "running" }]);
  });
});

describe("background recordings", () => {
  test("two shells before Stop keep an independently indexed running child and a complete, unordered task list", () => {
    const records = raw("subagent-background");
    const start = records.find((r) => r.label === "SubagentStart")!;
    // A parallel shell reports its id before the Agent launch receipt adds the child to background.tasks.
    const shell = { tool_name: "Bash", tool_use_id: "parallel", tool_response: { backgroundTaskId: "extra" } };
    const { session } = decode([
      ...records.slice(0, records.indexOf(start) + 1).filter((r) => r.label !== "PostToolUse" || recordObject(r).tool_name !== "Agent"),
      { seq: start.seq + 1, observed_at: start.observed_at, channel: "hook", label: "PostToolUse", data: { text: JSON.stringify(shell) } },
    ]);
    expect(session.state.subagents).toMatchObject([{ status: "running" }]);
    const background = session.state.background!;
    expect(background).toMatchObject({ count: 2, tasks: [{ kind: "shell" }, { kind: "shell", id: "extra" }], unordered: true });
    expect(background.incomplete).toBeUndefined();
  });

  test("a late notification for the previous segment cannot end a resumed agent", () => {
    const records = raw("subagent-message");
    const second = records.filter((r) => r.label === "SubagentStop")[1]!;
    const during = decode(records.filter((r) => r.seq < second.seq));
    const child = during.session.state.subagents![0]!;
    expect(child).toMatchObject({ name: "Orchard", type: "general-purpose", status: "running" });
    expect(during.session.state.background?.tasks).toMatchObject([{ id: child.id }]);
    const after = decode(records);
    expect(after.turns.filter((t) => t.initiator.kind === "user")).toHaveLength(1);
    expect(after.session.state.subagents).toMatchObject([{ id: child.id, status: "completed", result: "SECOND-RESULT" }]);
    const end = after.session.state.background!.ended![0]!;
    expect(Date.parse(end.ended_at!)).toBeGreaterThanOrEqual(Date.parse(end.started_at!));
    const sent = after.items.filter((i) => i.parent === end.tool_call && i.body.type === "user_message");
    expect(sent.map((i) => i.body)).toMatchObject([{ delivery: "queued" }, { delivery: "prompt", text: "Reply only SECOND-RESULT." }]);
  });

  test("a returned child can still own running work until its individual completions leave the parent queue", () => {
    const records = raw("subagent-background");
    const notifications = records.filter((r) => {
      if (r.channel !== "transcript") return false;
      const line = rawRecordText(r);
      return line?.includes('"operation":"enqueue"') && /<summary>(Monitor|Background command) .*<\/summary>/.test(line) && line.includes("<status>completed");
    });
    expect(notifications).toHaveLength(2);
    // The child can resume before the parent transcript catches up with the first notification.
    const resume = records.filter((r) => r.label === "SubagentStart")[1]!;
    const before = records.slice(0, Math.min(records.indexOf(resume), records.indexOf(notifications[0]!)));
    const active = decode(before);
    const child = active.session.state.subagents![0]!;
    expect(child.status).toBe("completed");
    const tasks = active.session.state.background!.tasks!;
    const inside = tasks.filter((t) => t.parent === child.id);
    expect(inside.map((t) => t.kind).sort()).toEqual(["monitor", "shell"]);
    const outer = tasks.find((t) => !t.parent)!;
    for (const task of inside) {
      expect(task).toMatchObject({ status: "running", stoppable: false });
      const notice = notifications.find((n) => rawRecordText(n)!.includes(task.id))!;
      const text = rawRecordText(notice)!;
      const wrong = { ...notice, data: { text: text.replace(task.tool_call!, "different-launch") } };
      expect(decode([...before, wrong]).session.state.background?.tasks).toEqual(tasks);
      const queued = decode([...before, notice]);
      expect(queued.session.state.background?.tasks).toEqual(tasks.filter((t) => t.id !== task.id));
      expect(queued.session.state.background?.ended).toContainEqual(expect.objectContaining({ id: task.id, status: "completed", parent: child.id }));
      expect(queued.turns).toEqual(active.turns);
      expect(queued.items).toEqual(active.items);
    }
    const untilExit = records.slice(
      0,
      records.findIndex((r) => rawRecordText(r)?.includes("<status>killed")),
    );
    const finished = decode(untilExit).session.state.background!;
    expect(finished.tasks).toEqual([outer]);
    expect(finished.count).toBe(1);
    expect(finished.ended?.find((t) => t.parent && t.kind === "shell")?.exit_code).toBe(0);
  });

  test("the queued kill ends only its Monitor before delivery, without inventing a wake or event", () => {
    const records = raw("monitor-stop");
    const index = records.findIndex((r) => r.channel === "transcript" && rawRecordText(r)?.includes("<status>killed</status>"));
    const kill = records[index]!;
    // Isolate the enqueue from the next prompt, whose hook can beat the transcript.
    const before = records.slice(0, index).filter((r) => r.label !== "UserPromptSubmit" || recordObject(r).prompt !== "Only reply OK.");
    const running = decode(before);
    const task = running.session.state.background!.tasks![0]!;
    expect(task).toMatchObject({ kind: "monitor", status: "running" });
    const text = rawRecordText(kill)!;
    for (const mismatch of [task.id, task.tool_call!]) {
      const unrelated = { ...kill, data: { text: text.replace(mismatch, "other") } };
      expect(decode([...before, unrelated]).session.state.background?.tasks).toEqual([task]);
    }
    const queued = decode([...before, kill]);
    expect(queued.session.state.background).toMatchObject({ count: 0, ended: [{ id: task.id, status: "cancelled", events: 0 }] });
    expect(queued.turns).toEqual(running.turns);
    expect(queued.items.some((i) => i.body.type === "background_event")).toBe(false);
    const delivered = decode(records);
    expect(delivered.session.state.background?.ended).toEqual(queued.session.state.background?.ended);
    expect(delivered.items.filter((i) => i.body.type === "background_event")).toMatchObject([{ body: { kind: "monitor", task: task.id } }]);
  });

  test("monitor expiry is not a third stream delivery", () => {
    const snap = decode(raw("monitor-expire"));
    const task = snap.session.state.background!.ended![0]!;
    expect(task).toMatchObject({ kind: "monitor", events: 2, last_event_text: "STREAM-TWO" });
    expect(Date.parse(task.expires_at!) - Date.parse(task.started_at!)).toBe(17500);
    expect(snap.items.find((i) => i.id === task.tool_call)?.body).toMatchObject({ kind: "monitor" });
    expect(snap.turns.at(-1)?.wake).toMatchObject({ kind: "monitor", task: task.id });
  });

  test("the child in the permission hook owns the interaction", () => {
    const records = raw("permission-subagent");
    const id = JSON.parse(rawRecordText(records.find((r) => r.label === "PermissionRequest")!)!).agent_id;
    const snap = decode(records);
    expect(snap.interactions).toMatchObject([{ subagent: { id, name: snap.session.state.subagents![0]!.name }, state: "resolved", resolution: { outcome: "denied", option: "no" } }]);
  });

  test("a child's kill notification withdraws its permission and ends the pending call", () => {
    const records = raw("permission-subagent");
    const prefix = records.slice(0, records.findIndex((r) => r.label === "PermissionRequest") + 1);
    const before = decode(prefix);
    const card = before.interactions[0]!;
    const owner = before.session.state.background!.tasks![0]!;
    expect(card).toMatchObject({ state: "pending", subagent: { id: owner.id } });
    // Apply the recorded kill to the child while it is still waiting for permission.
    const stop = raw("subagent-stop").find((r) => r.channel === "transcript" && rawRecordText(r)?.includes("<status>killed</status>") && JSON.parse(rawRecordText(r)!).type === "user")!;
    const text = rawRecordText(stop)!
      .replace(/<task-id>[^<]+/, `<task-id>${owner.id}`)
      .replace(/<tool-use-id>[^<]+/, `<tool-use-id>${owner.tool_call}`);
    const snap = decode([...prefix, { channel: "transcript", seq: prefix.at(-1)!.seq + 1, observed_at: stop.observed_at, data: { text } }]);
    expect(snap.session.state.subagents).toMatchObject([{ id: owner.id, status: "cancelled" }]);
    expect(snap.interactions).toMatchObject([{ id: card.id, state: "cancelled", resolution: { outcome: "cancelled" } }]);
    expect(snap.items.find((i) => i.id === card.tool_call)).toMatchObject({ final: true, body: { status: "cancelled" } });
  });
});

test("terminate stops each remaining shell by id after choosing Exit and stop tasks", () => {
  const records = raw("background-terminate");
  const close = records.findIndex((r) => r.label === "meta" && rawRecordText(r)?.includes('"close"'));
  // The close request can beat the kill notification from the preceding picker stop.
  const before = decode(records.slice(0, close)).session.state.background!;
  expect(before.count).toBe(3);
  expect(decode(records.slice(0, close + 1)).session.state.background).toEqual(before);
  const kill = records.findIndex((r) => r.channel === "transcript" && rawRecordText(r)?.includes("<status>killed"));
  const stopped = records.slice(0, kill + 1).filter((r) => r !== records[close]);
  const remaining = decode(stopped).session.state.background!;
  expect(remaining.count).toBe(2);
  expect(remaining.ended).toHaveLength(1);
  expect(decode([...stopped, { ...records[close]!, seq: records[kill]!.seq + 1, observed_at: records[kill]!.observed_at! }]).session.state.background).toEqual(remaining);
  expect(screens("background-terminate").some((s) => s.lines.some((l) => l.includes("1. Exit and stop tasks")))).toBe(true);
  const after = decode(records).session.state.background!;
  expect(after.tasks).toEqual([]);
  expect(after.ended?.map((t) => t.id).sort()).toEqual(before.tasks!.map((t) => t.id).sort());
  expect(after.ended?.map((t) => t.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
});

test("recorded task updates expose a turn-scoped list on the main session", () => {
  const snap = decode(raw("todo-update"));
  const list = snap.session.todos!;
  const step = snap.items.find((i) => i.id === list.item)!;
  expect(list.turn).toBe(step.turn);
  expect(list.entries.map((e) => e.status)).toEqual(["completed", "completed"]);
  expect(step.body).toMatchObject({ type: "tool_call", kind: "todo", content: [{ type: "todo", entries: list.entries }] });
});

test("pending or failed Claude task edits do not mutate the next successful list", () => {
  const at = "2026-12-16T05:43:37.000Z";
  const records: RawRecord[] = [];
  function call(id: string, name: string, input: JsonObject, result: JsonObject, error = false) {
    const block = { type: "tool_use", id, name, input };
    const reply = { type: "tool_result", tool_use_id: id, content: JSON.stringify(result), is_error: error };
    const assistant = { type: "assistant", message: { role: "assistant", content: [block] } };
    const user = { type: "user", timestamp: at, message: { role: "user", content: [reply] }, toolUseResult: result };
    for (const row of [assistant, user]) records.push({ seq: records.length + 1, channel: "transcript", observed_at: at, data: { text: JSON.stringify(row) } });
  }
  call("a", "TaskCreate", { subject: "Read" }, { task: { id: "1", subject: "Read" } });
  call("b", "TaskUpdate", { taskId: "1", status: "completed" }, {}, true);
  call("c", "TaskCreate", { subject: "Test" }, { task: { id: "2", subject: "Test" } });
  call("d", "TodoWrite", { todos: [{}] }, {});
  expect(decode(records).session.todos).toMatchObject({
    item: "c",
    entries: [
      { id: "1", text: "Read", status: "pending" },
      { id: "2", text: "Test", status: "pending" },
    ],
  });
  call("d1", "TaskUpdate", { taskId: "1", status: "completed" }, {});
  expect(decode(records).session.todos).toMatchObject({ item: "d1", entries: [{ id: "1", status: "completed" }, { id: "2" }] });
  call("e", "TodoWrite", { todos: [] }, {});
  call("f", "TaskUpdate", { taskId: "2", status: "completed" }, {});
  expect(decode(records).session.todos).toMatchObject({ item: "e", entries: [] });
});

// A promotion during text output can start a queued user turn without a Stop hook.
test("a queued prompt closes the preceding text turn even without an interruption record", () => {
  const transcript = raw("queue").filter((r) => r.channel === "transcript");
  const queued = transcript.find((r) => recordObject(r).promptSource === "queued")!;
  const before = transcript.slice(0, transcript.indexOf(queued));
  const user = before.find((r) => recordObject(r).type === "user")!;
  const text = before.filter((r) => recordObject(r).type === "assistant").at(-1)!;
  const records = [user, text, ...before.filter((r) => recordObject(r).type === "queue-operation")];
  expect(decode(records).turns[0]?.status).toBe("running");
  const { turns, items } = decode([...records, queued]);
  expect(turns).toHaveLength(2);
  expect(turns[0]?.status).toBe("unknown");
  expect(turns[1]?.status).toBe("running");
  expect(items.at(-1)?.body).toMatchObject({ type: "user_message", delivery: "queued" });
});
