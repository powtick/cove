/**
 * agy's terminal decoder: every step type and hook event of the recordings
 * is in the adapter's tables, decoding is deterministic, and the rules the
 * recordings rest on, on records built after them.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { decoderName, lastIndex, resolveProfile } from "@agent-bridge/adapter";
import { blankSession, decodeSnapshot, loadFixture, World } from "@agent-bridge/conformance";
import { type RawRecord, RawRecordSchema, rawDataBytes, rawRecordText } from "@agent-bridge/protocol";
import { parseOscBody } from "@agent-bridge/term";

import { nodeFs } from "../../../tools/fixtures/node-fs.js";
import { taskResult } from "../src/background.js";
import { agy, agyMatchText, HOOK_EVENTS, parseScreen, STEP_TYPES, transcriptPath, userInput } from "../src/index.js";
import { screen } from "./startup-world.js";
import { preview, truncatedResult } from "./truncated-result.js";

const FIXTURES = join(import.meta.dir, "..", "..", "..", "fixtures", "agy");
const VERSION = readdirSync(FIXTURES).sort().at(-1)!;
const scenarios = readdirSync(join(FIXTURES, VERSION), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const parseRaw = (path: string): RawRecord[] =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => RawRecordSchema.parse(JSON.parse(l)));
const raw = (scenario: string): RawRecord[] => parseRaw(join(FIXTURES, VERSION, scenario, "raw.jsonl"));
/** 1.6.0 sub-agents have no ask_question tool; the 1.5.32 recording keeps the child-question regressions. */
const legacyRaw = (scenario: string): RawRecord[] => parseRaw(join(import.meta.dir, "legacy", "agy", "1.5.32", scenario, "raw.jsonl"));

/** `null`: a session whose version is not known. */
function decode(records: readonly RawRecord[], version: string | null = VERSION) {
  const profile = resolveProfile(agy, { form: "terminal", ...(version === null ? {} : { agent_version: version }) });
  const decoder = agy.forms.terminal!.decoder({ profile, name: decoderName(agy, "terminal") });
  return decodeSnapshot(decoder, blankSession("s", "terminal", { id: "agy", support: "supported" }), records);
}

const said = (snapshot: ReturnType<typeof decode>, type: string) => snapshot.items.filter((i) => i.body.type === type).map((i) => (i.body as { text: string }).text);

// ------------------------------------------------------------------ records built after the recordings

const CONVERSATION = "00000000-0000-4000-8000-000000000001";

class Log {
  records: RawRecord[] = [];
  #ms = Date.UTC(2026, 11, 1, 4);
  #step = 0;
  constructor(readonly conversation = CONVERSATION) {}
  #at(ms = 100): string {
    this.#ms += ms;
    return new Date(this.#ms).toISOString();
  }
  #push(record: Omit<RawRecord, "seq" | "observed_at">, wait?: number): this {
    this.records.push({ seq: this.records.length + 1, observed_at: this.#at(wait), ...record } as RawRecord);
    return this;
  }
  step(type: string, fields: object = {}, conversation = this.conversation, index?: number): this {
    const step_index = index ?? this.#step++;
    if (index !== undefined) this.#step = index + 1;
    return this.#push({
      channel: "transcript",
      data: { text: JSON.stringify({ step_index, source: type === "USER_INPUT" ? "USER_EXPLICIT" : "MODEL", type, status: "DONE", created_at: "2026-12-01T04:00:00Z", ...fields }) },
      file: { path: transcriptPath("/path/to/user", conversation), offset: this.records.length * 100 },
    });
  }
  user(text: string, index?: number): this {
    return this.step(
      "USER_INPUT",
      { content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-01T04:00:00Z.\n</ADDITIONAL_METADATA>` },
      this.conversation,
      index,
    );
  }
  hook(event: string, payload: object = {}, conversation = this.conversation): this {
    return this.#push({
      channel: "hook",
      label: event,
      data: { text: JSON.stringify({ conversationId: conversation, hookEventName: event, lastUserInput: "q", transcriptPath: transcriptPath("/path/to/user", conversation), ...payload }) },
    });
  }
  osc(state: string, extra = "", wait?: number): this {
    return this.#push({ channel: "osc", label: state, data: { text: `state=${state}${extra}:app=antigravity` } }, wait);
  }
  input(kind: string, data: object): this {
    return this.#push({ channel: "input", label: kind, data: { text: JSON.stringify({ kind, ...data }) } });
  }
  screen(state: object): this {
    return this.#push({ channel: "screen", label: "1", data: { text: JSON.stringify(state) } });
  }
}

describe("turn steps", () => {
  test("only a successful, complete replacement changes the session list", () => {
    const log = new Log().user("ship");
    const update = (steps: unknown[]) => log.step("PLANNER_RESPONSE", { tool_calls: [{ name: "update_steps", args: { steps } }] });
    update([
      { title: "Read", status: "done" },
      { title: "Fix", status: "in_progress" },
      { title: "Test", status: "pending" },
    ]);
    expect(decode(log.records).session.todos).toBeUndefined();
    log.step("GENERIC", { content: "OK" });
    const first = decode(log.records);
    const entries = [
      { text: "Read", status: "completed" },
      { text: "Fix", status: "in_progress" },
      { text: "Test", status: "pending" },
    ];
    const call = first.items.at(-1)!;
    expect(call.body).toMatchObject({ kind: "todo", status: "completed", content: [{ type: "todo", entries }] });
    expect(first.session.todos).toMatchObject({ entries, item: call.id, turn: call.turn });
    expect(first.interactions).toHaveLength(0);
    update([{ title: "Wrong", status: "done" }]).step("GENERIC", { status: "ERROR", error: "rejected" });
    update([]).step("GENERIC", { status: "CANCELED" });
    update([{ status: "done" }]).step("GENERIC", { content: "OK" });
    expect(decode(log.records).session.todos).toEqual(first.session.todos);
    update([
      { title: "Fix", status: "failed" },
      { title: "Test", status: "skipped" },
    ]).step("GENERIC", { content: "OK" });
    expect(decode(log.records).session.todos?.entries).toEqual([
      { text: "Fix", status: "failed" },
      { text: "Test", status: "skipped" },
    ]);
    update([]).step("GENERIC", { content: "OK" });
    expect(decode(log.records).session.todos?.entries).toEqual([]);
  });
});

describe("a client's answer to a screen dialog", () => {
  const trust = {
    dialog: {
      id: "d1",
      rule: "trust@1",
      kind: "dialog",
      prompt: "Do you trust this folder?",
      options: [
        { id: "yes", label: "Yes, I trust this folder", keys: ["enter"], kind: "allow_always", persists: true },
        { id: "no", label: "No, exit", keys: ["down", "enter"], kind: "cancel" },
      ],
      selected: "yes",
    },
    input: { ready: false },
  };
  const ready = { input: { ready: true, empty: true } };

  test("that failed after the dialog left the screen: the screen settles it, as it would have without the answer", () => {
    const log = new Log().screen(trust);
    const id = decode(log.records).interactions[0]!.id;
    log.input("respond", { interaction: id, action: "keys:1" }).screen(ready);
    // While the keys are typed, the dialog leaving the screen is not the terminal's answer.
    expect(decode(log.records).interactions[0]!.state).toBe("pending");
    const settled = decode(log.input("respond", { interaction: id, action: "failed", reason: "timed_out" }).records).interactions[0]!;
    expect([settled.state, settled.resolution?.option, settled.resolution?.by.route]).toEqual(["resolved", "yes", "terminal"]);
  });

  test("that failed while the dialog is still on screen: it stays open", () => {
    const log = new Log().screen(trust);
    const id = decode(log.records).interactions[0]!.id;
    log.input("respond", { interaction: id, action: "keys:1" }).screen(trust).input("respond", { interaction: id, action: "failed", reason: "dialog_gone" });
    expect(decode(log.records).interactions[0]!.state).toBe("pending");
  });
});

test("the next startup page keeps the startup turn open, and its card with it", () => {
  const page = (rule: string, option: string) => ({
    dialog: { id: rule, rule: `${rule}@3`, kind: "dialog", title: rule, prompt: rule, options: [{ id: option, label: option, keys: ["enter"], kind: "other" }] },
    input: { ready: false },
    blocker: { kind: "onboarding", text: rule },
  });
  const log = new Log().screen(page("color_scheme", "terminal"));
  const first = decode(log.records).interactions[0]!.id;
  // The terms page is on screen before the answer to the color scheme is confirmed.
  log.input("respond", { interaction: first, action: "keys:enter" }).screen(page("terms", "accept"));
  const resolution = { outcome: "answered", option: "terminal", by: { route: "client" }, at: log.records.at(-1)!.observed_at };
  const waiting = decode(log.input("respond", { interaction: first, action: "answered", resolution }).records);
  expect(waiting.interactions.map((i) => i.state)).toEqual(["resolved", "pending"]);
  expect(waiting.turns.map((t) => t.status)).toEqual(["running"]);
  expect(waiting.session.state).toMatchObject({ activity: "waiting" });
  // The last page closes it.
  const done = decode(log.screen({ input: { ready: true, empty: true } }).records);
  expect(done.interactions.map((i) => i.state)).toEqual(["resolved", "resolved"]);
  expect(done.turns.map((t) => t.status)).toEqual(["completed"]);
  expect(done.session.state.activity).toBe("idle");
});

test.each(["neon", "carbon"])("a short Gemini %s label retains its launch id when restarting with another effort", (family) => {
  const log = new Log().screen({ input: { ready: true }, observed: { model: `gemini-${family}-low` } });
  const model = (version: string) => decode(log.records, version).session.config?.find((option) => option.id === "model")?.value;
  expect(model("1.6.0")).toBe(`gemini-${family}`);
  expect(model("1.6.7")).toBe(`gemini-4-${family}`);
  // A model id in a transcript is authoritative, even when it resembles a label.
  log.user("hello").step("PLANNER_RESPONSE", { model: `gemini-${family}-low`, content: "ok" });
  expect(model("1.6.7")).toBe(`gemini-${family}`);
});

test("a session adopted without its version learns it from the banner before reading the model label", () => {
  const label = { model: "gemini-neon-low" };
  const model = (log: Log, version: string | null = null) => decode(log.records, version).session.config?.find((option) => option.id === "model")?.value;
  expect(model(new Log().screen({ input: { ready: true }, observed: label }))).toBe("gemini-neon");
  expect(model(new Log().screen({ input: { ready: true }, observed: { ...label, version: "1.6.7" } }))).toBe("gemini-4-neon");
  expect(model(new Log().screen({ input: { ready: true }, observed: { ...label, version: "1.6.0" } }))).toBe("gemini-neon");
  // The banner can scroll away or appear before the input box. A version in later text changes nothing.
  const early = new Log().screen({ input: { ready: false }, observed: { version: "1.6.7" } }).screen({ input: { ready: true }, observed: label });
  expect(model(early)).toBe("gemini-4-neon");
  expect(model(early.screen({ input: { ready: true }, observed: { ...label, version: "1.6.0" } }))).toBe("gemini-4-neon");
  expect(model(new Log().screen({ input: { ready: true }, observed: { ...label, version: "1.6.7" } }), "1.6.0")).toBe("gemini-neon");
});

describe("the recordings", () => {
  test("the first client prompt is visible between paste and the single submit, then delivered once", () => {
    const records = raw("create-session");
    const text = "Reply with exactly one word: created";
    const prompts = records.filter((r) => r.channel === "input" && r.label === "prompt");
    expect(prompts).toHaveLength(2);
    expect(prompts.map((r) => JSON.parse(rawRecordText(r)!))).toMatchObject([
      { input_id: "first-1", action: "paste" },
      { input_id: "first-1", action: "keys:1", text },
    ]);
    const drafts = records.filter((r) => r.channel === "screen" && r.seq > prompts[0]!.seq && r.seq < prompts[1]!.seq);
    expect(drafts.some((r) => JSON.parse(rawRecordText(r)!).input?.text === text)).toBe(true);
    const messages = decode(records).items.filter((i) => i.body.type === "user_message");
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ body: { input_id: "first-1", origin: "client", delivery: "prompt", text } });
  });

  test.each([
    ["set-model", "gemini-4-carbon", "low"],
    ["set-effort", "gemini-4-neon", "medium"],
  ] as const)("%s restarts on the requested model and effort", (scenario, model, effort) => {
    const config = decode(raw(scenario)).session.config!;
    expect(config.find((c) => c.id === "model")?.value).toBe(model);
    expect(config.find((c) => c.id === "effort")?.value).toBe(effort);
  });

  test("reattach recognizes the login selector without its OSC report and clears it when the prompt appears", async () => {
    const fixture = (scenario: string) => {
      const loaded = loadFixture(nodeFs, join(FIXTURES, VERSION, scenario));
      if (!loaded.ok) throw new Error(loaded.error);
      return loaded.value;
    };
    const login = fixture("sign-in-required");
    const auth = login.raw.find((r) => r.channel === "osc" && r.label === "blocked")!;
    expect(parseOscBody(rawDataBytes(auth.data))).toMatchObject({ ok: true, value: { report: { kind: "auth", msg: "Sign in required" } } });
    const frame = login.screens[0]!.screen;
    expect(parseScreen(frame).blocker?.kind).toBe("auth");
    const normal = fixture("prompt-and-answer");
    // The 1.6.0 automatic sign-in frame may be absent on a fast cached sign-in.
    expect(parseScreen(screen("signing-in")).blocker).toBeUndefined();

    const session = login.meta.session!;
    const spec = { id: session, agent: agy.id, agent_version: VERSION, terminal: { writable: true, cols: frame.cols, rows: frame.rows, screen: true } };
    const world = new World({ adapters: [agy] });
    await world.open(spec);
    const before = await (await world.connect("before")).subscribe(session);
    const next = world.restart();
    await next.open({ ...spec, reattach: { run: before.session.run!.id } });
    await next.screen(session, frame);
    const phone = await next.connect("phone");
    const snapshot = await phone.subscribe(session);
    expect(snapshot.session.state.activity).toBe("waiting");
    expect(snapshot.interactions).toMatchObject([{ kind: "auth", title: "Sign in required", state: "pending", answerable: ["terminal"] }]);
    await next.screen(session, normal.screens.find((s) => s.name.includes("ready"))!.screen);
    expect(phone.snapshot(session).interactions).toMatchObject([{ state: "resolved", resolution: { by: { route: "terminal" } } }]);
  });

  test("every step type and hook event is in the tables", () => {
    const steps = new Set<string>();
    const events = new Set<string>();
    for (const scenario of scenarios) {
      for (const r of raw(scenario)) {
        if (r.channel === "hook" && r.label) events.add(r.label);
        if (r.channel !== "transcript" || r.label === "base_read" || r.label === "imported") continue;
        const type = (JSON.parse(rawRecordText(r) ?? "{}") as { type?: string }).type;
        if (type) steps.add(type);
      }
    }
    expect([...steps].filter((t) => STEP_TYPES[t] === undefined)).toEqual([]);
    expect([...events].filter((e) => HOOK_EVENTS[e] === undefined)).toEqual([]);
  });

  test("decoding is deterministic, and every item belongs to a turn of the timeline", () => {
    for (const scenario of scenarios) {
      const once = decode(raw(scenario));
      expect(decode(raw(scenario))).toEqual(once);
      const turns = new Set(once.turns.map((t) => t.id));
      for (const item of once.items) expect(turns.has(item.turn)).toBe(true);
    }
  });

  test("feedback a client's answer sent after rejecting a plan (`answered` with `text`) is the client's message; agy's own `[Rejected]` is the system's", () => {
    const users = (records: readonly RawRecord[]) =>
      decode(records)
        .items.filter((i) => i.body.type === "user_message")
        .map((i) => [(i.body as { text: string }).text, (i.body as { origin: string }).origin]);
    const recorded = raw("plan-feedback");
    expect(users(recorded).slice(1)).toEqual([
      ["[Rejected] implementation_plan.md", "system"],
      ["/plan Use the word revised instead.", "client"],
    ]);
    // Typing at the terminal in between ends the chance: the message is then the terminal's.
    const answered = recorded.findIndex((r) => r.channel === "input" && (rawRecordText(r) ?? "").includes('"action":"answered"'));
    const typed = { ...recorded[answered]!, seq: recorded[answered]!.seq, channel: "input", label: "local_input", data: { text: "{}" } } as RawRecord;
    expect(users([...recorded.slice(0, answered + 1), typed, ...recorded.slice(answered + 1)]).at(-1)).toEqual(["/plan Use the word revised instead.", "terminal"]);
  });

  test("a sub-agent's steps hang under the call that started it", () => {
    const s = decode(raw("subagent"));
    const call = s.items.find((i) => (i.body as { name?: string }).name === "invoke_subagent")!;
    expect((call.body as { kind: string }).kind).toBe("task");
    const children = s.items.filter((i) => i.parent === call.id);
    expect(children.some((i) => i.body.type === "tool_call" && (i.body as { name: string }).name === "run_command")).toBe(true);
    expect(children.every((i) => i.actor.kind === "subagent" || i.actor.kind === "agent")).toBe(true);
  });

  test("a fork's timeline starts with the original's turns up to the fork point", () => {
    const s = decode(raw("fork"));
    expect(said(s, "user_message")[0]).toBe("Remember the word BIRCH. Reply with OK.");
    // The fork from the first turn went back over the second one: only the first is left before the fork's own.
    expect(said(s, "user_message")).not.toContain("Also remember the word OAK. Reply with OK.");
  });
});

describe("turns", () => {
  test("a user input starts a turn, Stop ends it; a second one while it runs joins it", () => {
    const log = new Log()
      .hook("SessionStart")
      .input("prompt", { input_id: "first", text: "first" })
      .input("steer", { input_id: "second", text: "also this" })
      .user("first")
      .hook("PreInvocation", { invocationNum: 0 })
      .user("also this")
      .step("PLANNER_RESPONSE", { content: "ok" })
      .hook("Stop", { terminationReason: "NO_TOOL_CALL" });
    const s = decode(log.records);
    expect(s.turns.map((t) => t.status)).toEqual(["completed"]);
    expect(s.turns[0]?.input).toBe("first");
    expect(s.items.filter((i) => i.body.type === "user_message")).toMatchObject([{ body: { origin: "client", input_id: "first" } }, { body: { origin: "client", input_id: "second" } }]);
    expect(s.items.filter((i) => i.body.type === "user_message").map((i) => (i.body as { delivery: string }).delivery)).toEqual(["prompt", "steer"]);
  });

  test.each(["interrupt", "interrupt-with-background"])("a CANCELED result in %s ends only the interrupted call", (scenario) => {
    const records = raw(scenario);
    const interrupted = records.findIndex((r) => r.channel === "transcript" && JSON.parse(rawRecordText(r)!).status === "CANCELED");
    expect(interrupted).toBeGreaterThan(0);
    // The subsequent CLI shutdown may cancel the background command in a separate PostToolUse.
    const calls = decode(records.slice(0, interrupted + 1)).items.filter((i) => i.body.type === "tool_call");
    expect(calls.at(-1)).toMatchObject({ final: true, body: { name: "run_command", status: "cancelled" } });
    if (scenario === "interrupt-with-background") expect(calls[0]).toMatchObject({ final: false, body: { status: "running", background: true } });
  });

  test("OSC idle during a turn is an interruption: the permission request it waited on is denied, and so is its call", () => {
    const log = new Log()
      .osc("working")
      .user("run it")
      .hook("PreToolUse", { stepIdx: 2, toolCall: { id: "call_1", name: "run_command", args: { CommandLine: "rm x" } } })
      .step("PLANNER_RESPONSE", { tool_calls: [{ name: "run_command", args: { CommandLine: "rm x" } }] })
      .osc("blocked", ":kind=permission:msg=QXBwcm92ZSBCYXNoOiBybSB4")
      .osc("idle")
      .osc("idle", "", 3000);
    const s = decode(log.records);
    expect(s.turns.at(-1)?.status).toBe("interrupted");
    expect(s.interactions.map((i) => [i.kind, i.state, i.resolution?.outcome])).toEqual([["permission", "resolved", "denied"]]);
    expect((s.items.find((i) => i.id === "call_1")!.body as { status: string }).status).toBe("denied");
  });

  test("a step numbered again went back: the turns from it on are gone", () => {
    const log = new Log()
      .user("one", 0)
      .step("PLANNER_RESPONSE", { content: "1" })
      .hook("Stop")
      .user("two", 2)
      .step("PLANNER_RESPONSE", { content: "2" })
      .hook("Stop")
      .user("again", 2)
      .step("PLANNER_RESPONSE", { content: "3" })
      .hook("Stop");
    const s = decode(log.records);
    expect(said(s, "user_message")).toEqual(["one", "again"]);
  });

  test("a client's rewind removes the turns at once; the next step numbered from there is no second rewind", () => {
    const log = new Log().user("one", 0).step("PLANNER_RESPONSE", { content: "1" }).hook("Stop").user("two", 2).step("PLANNER_RESPONSE", { content: "2" }).hook("Stop");
    const turns = decode(log.records).turns;
    log.input("rewind", { action: "done", to: turns[1]!.id });
    expect(said(decode(log.records), "user_message")).toEqual(["one"]);
    log.user("resent", 2).step("PLANNER_RESPONSE", { content: "3" }).hook("Stop");
    expect(said(decode(log.records), "user_message")).toEqual(["one", "resent"]);
  });

  test("a turn in another conversation (after /fork or /resume) is the session's, with a divider; another conversation's hooks mid-turn are not", () => {
    const other = "00000000-0000-4000-8000-000000000002";
    const log = new Log()
      .hook("SessionStart")
      .user("first")
      .hook("Stop")
      .hook("PreInvocation", { invocationNum: 0 }, other)
      .step("USER_INPUT", { content: "<USER_REQUEST>\nsecond\n</USER_REQUEST>" }, other, 2)
      .hook("Stop", {}, other);
    const s = decode(log.records);
    expect(s.items.map((i) => i.body.type)).toEqual(["user_message", "boundary", "user_message"]);
  });
});

describe("tools", () => {
  test("the hook gives the call its id: the step's call waits for it, and the result is the step the hook names", () => {
    const log = new Log()
      .user("go")
      .step("PLANNER_RESPONSE", { tool_calls: [{ name: "run_command", args: { CommandLine: "echo hi" } }] })
      .hook("PreToolUse", { stepIdx: 2, toolCall: { id: "call_9", name: "run_command", args: { CommandLine: "echo hi" } } })
      .step("GENERIC", { content: "Created At: x\nCompleted At: y\nCommand exited with code 0.\n\nCommand output:\nhi\r\n" });
    const call = decode(log.records).items.find((i) => i.body.type === "tool_call")!;
    expect(call.id).toBe("call_9");
    expect(call.body).toMatchObject({ status: "completed", kind: "execute", title: "Run echo hi", output: { text: "hi" }, content: [{ type: "command", command: "echo hi", exit_code: 0 }] });
  });

  test("a call without its hook gets an id from its result's step", () => {
    const log = new Log()
      .user("go")
      .step("PLANNER_RESPONSE", { tool_calls: [{ name: "read_file", args: { Path: "/path/to/repo/a.txt" } }] })
      .step("GENERIC", { content: "Showing lines 1-1 of 1\n1: a" });
    const call = decode(log.records).items.find((i) => i.body.type === "tool_call")!;
    expect([call.id, (call.body as { kind: string }).kind]).toEqual([`call-${CONVERSATION}-2`, "read"]);
  });

  test("ask_question is a question settled by its result", () => {
    const args = {
      questions: [
        { question: "Which color?", options: ["Red", "Blue"], is_multi_select: false },
        { question: "Which fruits?", options: ["Apple", "Plum"], is_multi_select: true },
      ],
    };
    const log = new Log()
      .user("ask")
      .hook("PreToolUse", { stepIdx: 2, toolCall: { id: "call_q", name: "ask_question", args } })
      .step("PLANNER_RESPONSE", { tool_calls: [{ name: "ask_question", args }] })
      .step("GENERIC", { content: "A1: Blue\nA2: Apple, Plum" });
    const q = decode(log.records).interactions[0]!;
    expect([q.kind, q.questions?.map((x) => x.mode), q.state, q.resolution?.answers]).toEqual([
      "question",
      ["single", "multi"],
      "resolved",
      [
        { question: "q1", options: ["blue"] },
        { question: "q2", options: ["apple", "plum"] },
      ],
    ]);
  });

  test("a question skipped at the terminal (`User Skipped`) has no answer; skipping all of them answers none", () => {
    const args = {
      questions: [
        { question: "Which season?", options: ["Summer", "Winter"] },
        { question: "Which drink?", options: ["Tea", "Coffee"] },
      ],
    };
    const asked = (result: string) =>
      decode(
        new Log()
          .user("ask")
          .hook("PreToolUse", { stepIdx: 2, toolCall: { id: "call_q", name: "ask_question", args } })
          .step("PLANNER_RESPONSE", { tool_calls: [{ name: "ask_question", args }] })
          .step("GENERIC", { content: result }).records,
      ).interactions[0]!;
    const some = asked("A1: User Skipped\nA2: Tea");
    expect([some.resolution?.outcome, some.resolution?.answers]).toEqual(["answered", [{ question: "q2", options: ["tea"] }]]);
    const none = asked("A1: User Skipped\nA2: User Skipped");
    expect([none.resolution?.outcome, none.resolution?.answers]).toEqual(["cancelled", undefined]);
  });

  test("a plan written for review waits after the turn; [Approved] settles it and the plan is approved", () => {
    const args = { Path: "/path/to/user/.gemini/antigravity-cli/brain/x/plan.md", Content: "# Plan", ArtifactMetadata: { RequestFeedback: true, UserFacing: true } };
    const log = new Log()
      .user("plan it")
      .hook("PreToolUse", { stepIdx: 2, toolCall: { id: "call_p", name: "write_file", args } })
      .step("PLANNER_RESPONSE", { tool_calls: [{ name: "write_file", args }] })
      .step("GENERIC", { content: "Created file." })
      .hook("Stop")
      .osc("blocked", ":kind=permission:msg=QXBwcm92ZSBwbGFu")
      .user("[Approved] plan.md\n");
    const s = decode(log.records);
    expect(s.interactions.map((i) => [i.kind, i.state, i.resolution?.outcome, i.subject?.plan])).toEqual([["plan_approval", "resolved", "allowed", "# Plan"]]);
    expect((s.items.find((i) => i.body.type === "plan_document")!.body as { status: string }).status).toBe("approved");
  });
});

describe("background command results", () => {
  const id = `${CONVERSATION}/task-2`;
  const logFile = "Log: file:///path/to/user/.system_generated/tasks/task-2.log";
  const finished = (body: string) => `Task id "${id}" finished with result:\n${body}\n\n${logFile}`;

  test("a recorded large background failure settles from the preview without its tool hook", () => {
    const records = raw("background-large-output");
    const delivery = records.find((r) => r.channel === "transcript" && rawRecordText(r)?.includes("finished with result:"))!;
    const message = JSON.parse(rawRecordText(delivery)!).content;
    expect(message).toContain("The tool's output was truncated due to being too long.");
    expect(message).toContain("Here is a preview with the middle of the output truncated:\nDuration:");
    expect(message).toContain("Command exited with code 1.");

    const active = records.slice(0, records.findIndex((r) => r.label === "Stop") + 1);
    const task = decode(active).session.state.background!.tasks![0]!;
    expect(task).toMatchObject({ kind: "shell", status: "running", command: "cat ready; seq 1 6000; false" });
    // Deliver the actual system message in isolation so an earlier PostToolUse cannot hide a missed completion.
    for (const sample of [[...active, delivery], records]) {
      const { session, items } = decode(sample);
      expect(session.state.background).toMatchObject({
        count: 0,
        tasks: [],
        ended: [{ id: task.id, status: "failed", exit_code: 1, last_line: "6000", stoppable: false }],
      });
      expect(items.find((i) => i.id === task.tool_call)).toMatchObject({
        final: true,
        body: {
          name: "run_command",
          status: "failed",
          content: [{ type: "command", exit_code: 1 }],
          output: { text: expect.stringMatching(/^BEGIN\n1\n[\s\S]*<truncated [^>]+>[\s\S]*\n6000$/) },
        },
      });
    }
  });

  test("a truncated result keeps the preview and its last line", () => {
    expect(taskResult(finished(truncatedResult(1)))).toEqual({
      result: { exit_code: 1, output: preview },
      cancelled: false,
      detail: { duration_ms: 14000, exit_code: 1, last_line: "last line" },
    });
  });

  test("a short result keeps its duration and output", () => {
    expect(taskResult(finished("Duration: 5s\nCommand exited with code 0.\n\nCommand output:\nORCHARD\r\nAPPLE"))).toEqual({
      result: { exit_code: 0, output: "ORCHARD\nAPPLE" },
      cancelled: false,
      detail: { duration_ms: 5000, exit_code: 0, last_line: "APPLE" },
    });
  });

  test("a cancellation has no command result", () => {
    expect(taskResult(`Task id "${id}" was canceled with result:\nTool execution was canceled\n${logFile}`)).toMatchObject({ result: undefined, cancelled: true });
  });

  test("cancelling a background command needs both the cancellation error and the matching command result", () => {
    const args = { CommandLine: "sleep 40", WaitMsBeforeAsync: 500 };
    const toolCall = { id: "call_1", name: "run_command", args };
    const finished = (version: string, error: string, result = "Command was terminated by signal or canceled.\n\nNo output from the command.") => {
      const log = new Log()
        .user("run it")
        .step("PLANNER_RESPONSE", { tool_calls: [{ name: "run_command", args }] })
        .hook("PreToolUse", { stepIdx: 2, toolCall })
        .step("GENERIC", { status: "RUNNING", content: `Tool is running as a background task with task id: ${id}` })
        .hook("PostToolUse", { stepIdx: 2, toolCall, result, error });
      const { session, items } = decode(log.records, version);
      const status = session.state.background?.ended?.[0]?.status;
      expect(items.find((item) => item.id === toolCall.id)).toMatchObject({ final: true, body: { status } });
      return status;
    };
    expect(finished("1.6.7", "context canceled")).toBe("cancelled");
    expect(finished("1.6.7", "signal: killed")).toBe("failed");
    expect(finished("1.6.7", "context canceled", "unrelated")).toBe("failed");
    expect(finished("1.6.0", "context canceled")).toBe("failed");
  });

  test("only the exact preview notice at the start of the result is stripped", () => {
    const body = truncatedResult(0);
    expect(taskResult(`Background command is still running after 14s\n${body}`)).toMatchObject({ result: undefined, cancelled: false });
    expect(taskResult(finished(body.replace("Here is a preview", "Here is a sample")))).toMatchObject({ result: undefined, cancelled: false });
  });

  test.each([
    [1, "failed"],
    [0, "completed"],
  ] as const)("a truncated completion with exit code %i ends the task and tool as %s", (exit_code, status) => {
    const args = { CommandLine: "seq 1 30000", WaitMsBeforeAsync: 1 };
    const log = new Log()
      .user("run it")
      .step("PLANNER_RESPONSE", { tool_calls: [{ name: "run_command", args }] })
      .hook("PreToolUse", { stepIdx: 2, toolCall: { id: "call_1", name: "run_command", args } })
      .step("GENERIC", { status: "RUNNING", content: `Tool is running as a background task with task id: ${id}` })
      .hook("Stop");
    expect(decode(log.records).session.state.background).toMatchObject({ count: 1, tasks: [{ id, status: "running", stoppable: true }] });
    log.step("SYSTEM_MESSAGE", {
      source: "SYSTEM",
      content: `\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-01T04:00:14Z sender=${id} priority=MESSAGE_PRIORITY_HIGH content=${finished(truncatedResult(exit_code))}\n</SYSTEM_MESSAGE>`,
    });
    const { session, items } = decode(log.records);
    const ended_at = log.records.at(-1)!.observed_at;
    expect(session.state.background).toMatchObject({
      count: 0,
      tasks: [],
      ended: [{ id, status, exit_code, duration_ms: 14000, last_line: "last line", stoppable: false, ended_at }],
    });
    expect(items.find((item) => item.id === "call_1")).toMatchObject({
      final: true,
      body: { type: "tool_call", status, ended_at, output: { text: preview }, content: [{ type: "command", command: args.CommandLine, exit_code, output: { text: preview } }] },
    });
  });
});

describe("matching inputs", () => {
  test("the user's text without agy's wrapping; a mention as written; a message sent in plan mode without /plan", () => {
    expect(userInput({ content: "<USER_REQUEST>\nWhat is in @[notes.txt] ?\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nx\n</ADDITIONAL_METADATA>" }).text).toBe("What is in @notes.txt ?");
    expect(agyMatchText("/plan Use the word revised.")).toBe(agyMatchText("Use the word revised."));
    expect(agyMatchText("what is this? /path/to/repo/.uploads/img")).toBe("what is this?");
  });
});

test.each([
  ["permission-subagent", "denied"],
  ["permission-subagent-allow", "allowed"],
])("the blocked row and the result agree on one child permission in %s", (sc, outcome) => {
  const records = raw(sc);
  const snap = decode(records);
  const child = snap.session.state.subagents![0]!;
  expect(snap.interactions).toMatchObject([{ subagent: { id: child.id, name: "perm_child" }, resolution: { outcome } }]);
  const ambiguous = decode(records.map((r) => (r.channel === "screen" ? { ...r, data: { text: rawRecordText(r)!.replace("Agent(self: perm_child)", "Sub-agent") } } : r)));
  expect(ambiguous.interactions[0]?.subagent).toBeUndefined();
});

function pendingChildQuestion() {
  const records = legacyRaw("question-subagent");
  const screen = records.findIndex((r) => r.channel === "screen" && r.label?.startsWith("question@"));
  expect(screen).toBeGreaterThan(0);
  return records.slice(0, screen + 1);
}

function childCancellation() {
  const records = raw("subagent-cancelled");
  const index = records.findIndex((r) => r.channel === "transcript" && rawRecordText(r)?.includes("has been explicitly canceled"));
  expect(index).toBeGreaterThan(0);
  return { records, prefix: records.slice(0, index), notice: records[index]! };
}

test("a child's question stays open past the parent turn's completion until answered", () => {
  const pending = decode(pendingChildQuestion());
  const child = pending.session.state.subagents![0]!;
  expect(pending.turns.at(-1)?.status).toBe("completed");
  expect(pending.session.state.activity).toBe("waiting");
  const card = { kind: "question", subagent: { id: child.id, name: "fruit_child" } };
  expect(pending.interactions).toMatchObject([{ ...card, state: "pending" }]);
  expect(decode(legacyRaw("question-subagent")).interactions).toMatchObject([{ ...card, state: "resolved", resolution: { outcome: "answered" } }]);
  expect(decode(raw("question")).interactions[0]?.subagent).toBeUndefined();
});

test("a child cancelled while waiting loses its open question and the running call", () => {
  // Join the recorded question to a cancellation notice before any answer or tool result.
  const records = pendingChildQuestion();
  const pending = decode(records).interactions[0]!;
  const { notice } = childCancellation();
  const text = rawRecordText(notice)!.replace(/[a-f0-9-]{36}/, pending.subagent!.id);
  const last = records.at(-1)!;
  const after = decode([...records, { channel: "transcript", seq: last.seq + 1, observed_at: last.observed_at, data: { text } }]);
  expect(after.session.state.subagents).toMatchObject([{ id: pending.subagent!.id, status: "cancelled" }]);
  expect(after.interactions).toMatchObject([{ id: pending.id, state: "cancelled", resolution: { outcome: "cancelled" } }]);
  expect(after.items.find((i) => i.id === pending.tool_call)).toMatchObject({ final: true, body: { status: "cancelled", ended_at: last.observed_at } });
  expect(after.session.state.activity).not.toBe("waiting");
});

test("an explicit system cancellation ends the child after denial, without an extra wake", () => {
  const { records, prefix, notice } = childCancellation();
  const before = decode(prefix);
  const child = before.session.state.subagents![0]!;
  expect(before.interactions).toMatchObject([{ subagent: { id: child.id }, resolution: { outcome: "denied" } }]);
  expect(child.status).toBe("running");
  const untrusted = { ...notice, data: { text: rawRecordText(notice)!.replace("sender=system", "sender=someone") } };
  expect(decode([...prefix, untrusted]).session.state.subagents![0]?.status).toBe("running");
  const after = decode(records);
  expect(after.session.state.subagents).toMatchObject([{ id: child.id, status: "cancelled" }]);
  expect(after.session.state.background).toMatchObject({ count: 0, ended: [{ id: child.id, status: "cancelled" }] });
  expect(after.turns).toHaveLength(before.turns.length);
  expect(after.turns.at(-1)?.wake).toBeUndefined();
});

test.each([
  ["schedule-timer", "once"],
  ["schedule-cron", "cron"],
])("the native %s has its own tool kind and next fire time", (sc, mode) => {
  const records = raw(sc);
  const snap = decode(records.slice(0, records.findIndex((r) => r.label === "Stop") + 1));
  const task = snap.session.state.background!.tasks![0]!;
  const launch = records.find((r) => r.channel === "transcript" && rawRecordText(r)?.includes("Tool is running as a background task"))!;
  const created = JSON.parse(rawRecordText(launch)!).created_at;
  const start = Date.parse(created);
  // The timer is relative to launch. The cron fires on the next five-minute boundary.
  const next = mode === "once" ? start + 60_000 : (Math.floor(start / 300_000) + 1) * 300_000;
  expect(task).toMatchObject({ kind: "schedule", mode, started_at: created, next_fire_at: new Date(next).toISOString() });
  expect(snap.items.find((i) => i.id === task.tool_call)?.body).toMatchObject({ kind: "schedule" });
  expect(task.events).toBeUndefined();
});

test("a management tool's confirmed kill ends the matching child", () => {
  const records = raw("subagent-kill");
  const result = records.findIndex((r) => r.label?.startsWith("subagent:") && rawRecordText(r)?.includes("CANCELED"));
  expect(result).toBeGreaterThan(0);
  const beforeResult = decode(records.slice(0, result));
  const after = decode(records);
  const state = after.session.state;
  expect(state.subagents).toMatchObject([{ name: "hold", status: "cancelled" }]);
  expect(state.background?.ended).toMatchObject([{ id: state.subagents![0]!.id, status: "cancelled" }]);
  for (const snapshot of [beforeResult, after]) {
    const command = snapshot.items.find((i) => i.actor.id === state.subagents![0]!.id && i.body.type === "tool_call");
    expect(command).toMatchObject({ final: true, body: { name: "run_command", status: "cancelled" } });
  }
});

test("a second parent message resumes the same child and clears its first result", () => {
  const records = raw("subagent-message");
  const index = lastIndex(records, (r) => !!r.label?.startsWith("subagent:") && !!rawRecordText(r)?.includes("SYSTEM_MESSAGE"));
  const first = decode(records.slice(0, index)).session.state.subagents![0]!;
  expect(first.status).toBe("completed");
  const active = decode(records.slice(0, index + 1)).session.state;
  expect(active.subagents).toMatchObject([{ id: first.id, status: "running" }]);
  expect(active.subagents![0]!.result).toBeUndefined();
  expect(active.background?.tasks).toMatchObject([{ id: first.id, status: "running" }]);
  const done = decode(records).session.state;
  expect(done.subagents).toMatchObject([{ id: first.id, status: "completed" }]);
  expect(done.subagents![0]!.result).toContain("SECOND-ROUND");
  expect(done.background?.ended).toMatchObject([{ id: first.id, status: "completed" }]);
});

test("closing a session with schedules waits for each step's own cancellation", () => {
  const records = raw("background-terminate");
  const close = records.findIndex((r) => r.label === "exit");
  const at = (end: number) => decode(records.slice(0, end)).session.state.background!;
  const pending = at(close + 1);
  const taskId = (r: RawRecord) => {
    const hook = JSON.parse(rawRecordText(r)!);
    return `${hook.conversationId}/task-${hook.stepIdx}`;
  };
  const launches = records.filter((r) => r.label === "PreToolUse").map(taskId);
  expect(new Set(launches).size).toBe(3);
  const stopped = records
    .slice(0, close)
    .filter((r) => r.label === "PostToolUse")
    .map(taskId);
  expect(stopped).toHaveLength(1);
  const remaining = launches.filter((id) => !stopped.includes(id)).sort();
  expect(pending.tasks?.map((t) => t.id).sort()).toEqual(remaining);
  const replies = records.filter((r, i) => i > close && r.label === "PostToolUse");
  expect(replies).toHaveLength(2);
  expect(replies.map(taskId).sort()).toEqual(remaining);
  const oneLeft = at(records.indexOf(replies[0]!) + 1);
  expect(oneLeft.count).toBe(1);
  expect(oneLeft.tasks?.map((t) => t.id)).toEqual([taskId(replies[1]!)]);
  const settled = at(records.length);
  expect(settled.tasks).toEqual([]);
  expect(settled.ended?.map((t) => t.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
});
