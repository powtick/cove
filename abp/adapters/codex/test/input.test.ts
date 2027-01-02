/**
 * Codex's step machines on synthetic screens and scrubbed recordings
 * from Codex 0.167.0 (`test/screens/`).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { type Action, composeInputText, type InputContext, type Observation, queueTextMatches, recalledDraft, type Step, type TextInputRequest } from "@agent-bridge/adapter";
import { World } from "@agent-bridge/conformance";
import type { AttachmentParams, Interaction, Turn } from "@agent-bridge/protocol";
import type { ScreenSnapshot, StatusReport } from "@agent-bridge/term";

import { codex, input, inputMatchText, inputPieces, PLAN_FEEDBACK, parseScreen, pickerOf, rewindPlan, rewindSelection, TESTED_VERSIONS } from "../src/index.js";

const screen = (name: string): ScreenSnapshot => JSON.parse(readFileSync(join(import.meta.dir, "screens", `${name}.json`), "utf8")) as ScreenSnapshot;
const frame = (...lines: string[]): ScreenSnapshot => ({ cols: 100, rows: lines.length, cursor: { row: 0, col: 0 }, lines });
const tierStatus = (tier = "fast") => `  GPT-6.3-Astra max ${tier} · /path/to/repo · Fix the bug`;

/** A recorded screen with lines changed (styles kept). */
const edited = (name: string, ...edits: [RegExp, string][]): ScreenSnapshot => {
  const s = screen(name);
  return { ...s, lines: s.lines.map((l) => edits.reduce((line, [from, to]) => line.replace(from, to), l)) };
};
/** The transcript view with another prompt selected (the inverse video moved to row `to`). */
function selecting(row: number): ScreenSnapshot {
  const s = screen("rewind-view");
  const styles = (s.styles ?? []).map((runs) => runs.filter((r) => !r.inverse));
  const text = s.lines[row]!;
  styles[row] = [...(styles[row] ?? []), { start: 2, length: text.trimEnd().length - 2, inverse: true }];
  return { ...s, styles };
}

let clock = 0;
/** What the bridge would observe on this screen. */
function obs(snapshot: ScreenSnapshot | undefined, extra: Partial<Observation> = {}): Observation {
  clock += 100;
  return { now_ms: clock, timed_out: false, cancelled: false, ...(snapshot ? { screen: snapshot, screen_state: parseScreen(snapshot) } : {}), ...extra };
}
const status = (state: StatusReport["state"]): Partial<Observation> => ({ status: { state } as StatusReport });

const ctx = (config: { id: string; value: string }[] = []): InputContext =>
  ({ profile: { status: "supported", capabilities: {}, withheld: [], diagnostics: [] }, session: { config }, interactions: [] }) as unknown as InputContext;

/** The keys and texts of `do` steps, in a short form. */
const acts = (step: Step): string[] =>
  step.type !== "do"
    ? []
    : step.actions.map((a: Action) =>
        a.type === "keys"
          ? `keys:${a.keys.map((k) => [k.ctrl ? "ctrl+" : "", k.shift ? "shift+" : "", k.key].join("")).join(",")}`
          : a.type === "paste"
            ? `paste:${a.text}`
            : a.type === "type"
              ? `type:${a.text}`
              : a.type,
      );

/** Runs a strategy over screens, one step per screen, collecting what it did; stops at the end or an abort. */
function run(strategy: { step(o: Observation): Step }, screens: readonly (ScreenSnapshot | [ScreenSnapshot, Partial<Observation>])[]): { done: string[]; last: Step } {
  const done: string[] = [];
  let last: Step = { type: "done" };
  for (const s of screens) {
    const [snapshot, extra] = Array.isArray(s) ? s : [s, {}];
    last = strategy.step(obs(snapshot as ScreenSnapshot, extra));
    done.push(...acts(last));
    if (last.type === "abort") break;
  }
  return { done, last };
}

const text = (t: string): TextInputRequest => ({ input_id: "in-1", parts: [{ type: "text", text: t }], text: t });

function interaction(kind: Interaction["kind"], options: Interaction["options"], extra: Partial<Interaction> = {}): Interaction {
  return {
    id: `${kind}-1`,
    occurrence: `${kind}-1#1`,
    rev: 1,
    turn: "t1",
    kind,
    title: "",
    prompt: "",
    options,
    state: "pending",
    answerable: ["client", "terminal"],
    created_at: "2026-12-01T00:00:00.000Z",
    source: { decoder: "codex/terminal", decoder_version: "1", channel: "screen" },
    ...extra,
  };
}
const optionsOf = (name: string): Interaction["options"] =>
  parseScreen(screen(name)).dialog!.options.map((o) => ({ id: o.id, label: o.label, kind: o.kind as never, ...(o.persists ? { persists: true } : {}) }));

describe("the screen", () => {
  test("dialogs are found by their text, options by their labels, with their hot keys or the arrows from the selected row", () => {
    const permission = parseScreen(screen("permission")).dialog!;
    expect(permission.options.map((o) => [o.kind, o.keys.join("+"), o.persists === true])).toEqual([
      ["allow_once", "y", false],
      ["allow_always", "p", true],
      ["deny", "escape", false],
    ]);
    const plan = parseScreen(screen("plan")).dialog!;
    expect(plan.options.map((o) => [o.label, o.kind, o.keys.join("+")])).toEqual([
      ["Yes, implement this plan", "allow_once", "enter"],
      ["Yes, clear context and implement", "allow_once", "down+enter"],
      ["No, stay in Plan mode", "deny", "down+down+enter"],
    ]);
    const trust = parseScreen(screen("trust"));
    expect([trust.blocker?.kind, trust.dialog?.options.find((o) => o.persists)?.label]).toEqual(["trust", "Trust and continue"]);
    const question = parseScreen(screen("question")).dialog!;
    expect(question.questions).toEqual([
      {
        id: "q1",
        text: "Which color do you prefer?",
        mode: "single",
        options: [
          { id: "red", label: "Red", description: "Choose red." },
          { id: "blue", label: "Blue", description: "Choose blue." },
        ],
        allow_other: true,
      },
    ]);
    // The hooks to review before they run: a startup screen; trusting them writes the configuration.
    const hooks = parseScreen({
      cols: 100,
      rows: 30,
      cursor: { row: 0, col: 0 },
      lines: [
        "  Hooks need review",
        "  2 hooks are new or changed.",
        "› 1. Review hooks",
        "  2. Trust all and continue",
        "  3. Continue without trusting (hooks won't run)",
        "  enter confirm · esc skip",
      ],
    });
    expect([hooks.blocker?.kind, hooks.dialog?.options.map((o) => [o.kind, o.persists === true, o.keys.join("+")])]).toEqual([
      "hooks",
      [
        ["other", false, "enter"],
        ["allow_always", true, "down+enter"],
        ["deny", false, "down+down+enter"],
      ],
    ]);
  });

  test.each(["fast", "flex", "priority", "ultrafast", "low latency", "Fast", "Flex", "Priority"])("an image-only draft with the %s tier needs no shortcut footer", (tier) => {
    const snapshot = frame("  >_ OpenAI Codex (v0.177.4)", "› [Image #1]", "", tierStatus(tier));
    expect(parseScreen(snapshot)).toEqual({
      input: { ready: true, empty: false, text: "[Image #1]" },
      observed: { model: "gpt-6.3-astra", effort: "max", version: "0.177.4", settings: { collaboration: "default" } },
      busy: false,
    });
  });

  test("a tiered status line stays outside the draft and leaves Plan mode visible in the footer", () => {
    const snapshot = frame("› hello", "", tierStatus(), "  ? for shortcuts        Plan mode");
    expect(parseScreen(snapshot)).toMatchObject({ input: { ready: true, text: "hello" }, observed: { settings: { collaboration: "plan" } } });
  });

  test("transcript prose and incomplete status lines cannot turn an earlier image into a draft", () => {
    for (const line of ["  Set the limit to max before sending · details", tierStatus("unknown"), "  GPT-6.3-Astra max fast · "]) {
      expect(parseScreen(frame("› [Image #1]", "", line))).toEqual({ input: { ready: false } });
    }
  });

  test("resuming and browsing still block a prompt with the fast tier", () => {
    expect(parseScreen(frame("  Resuming session…", "›", tierStatus()))).toMatchObject({ input: { ready: false }, busy: true });
    expect(parseScreen(frame("›", tierStatus(), "  Browsing transcript")).input?.ready).toBe(false);
  });

  test("Plan mode can appear in the shortcut footer after a wrapped title", () => {
    const ready = screen("ready");
    const status = "  GPT-6-Luna low · /path/to/repo · A long title";
    const footer = "  ← for agents · ? for shortcuts        Plan mode · ⚠ 3 warnings · f2 to view";
    const snapshot = { ...ready, lines: [...ready.lines.slice(0, -2), status, "  wraps here", footer] };
    expect(parseScreen(snapshot).observed?.settings).toEqual({ collaboration: "plan" });
    expect(parseScreen({ ...snapshot, lines: [...ready.lines.slice(0, -2), footer, status] }).observed?.settings).toEqual({ collaboration: "default" });
    const s = input.set_config!(ctx([{ id: "collaboration", value: "default" }]), { id: "collaboration", value: "plan" });
    expect(run(s, [ready, ready, ready, snapshot, snapshot, snapshot]).done).toEqual(["keys:shift+tab"]);
  });

  test("the input box, the status line and what they show", () => {
    expect(parseScreen(screen("ready"))).toEqual({ input: { ready: true, empty: true }, observed: { model: "gpt-6-luna", effort: "low", settings: { collaboration: "default" } }, busy: false });
    expect(parseScreen(screen("draft")).input).toEqual({ ready: true, empty: false, text: "draft text that stays" });
    expect(parseScreen(screen("working")).busy).toBe(true);
    expect(parseScreen(screen("plan-mode")).observed?.settings).toEqual({ collaboration: "plan" });
    expect(parseScreen(screen("mode-switched")).observed?.mode).toBe("read-only");
    // The transcript view keeps the box but it takes no text.
    expect(parseScreen(screen("rewind-view")).input?.ready).toBe(false);
    expect(rewindSelection(screen("rewind-view"))).toEqual({ selected: "Reply with exactly: two" });
    expect(pickerOf(screen("model-picker"))?.rows.find((r) => r.current)?.label).toBe("GPT-6-Luna");
    // While a thread to fork or resume loads, the input box is drawn but takes nothing yet.
    for (const action of ["Forking", "Resuming"]) {
      expect(parseScreen(edited("ready", [/^• pong$/, `  ${action} session…`]))).toMatchObject({ input: { ready: false }, busy: true });
    }
  });
});

describe("typing", () => {
  test("a prompt is pasted, then Enter apart from it; refused while a dialog is open or the input box holds a draft", () => {
    expect(acts(input.prompt!(ctx(), text("Reply with exactly: pong")).step(obs(screen("ready"))))).toEqual(["paste:Reply with exactly: pong", "keys:enter"]);
    const blocked = input.prompt!(ctx(), text("hi")).step(obs(screen("permission")));
    expect(blocked.type === "abort" && blocked.abort.reason).toBe("dialog_open");
    const trust = input.prompt!(ctx(), text("hi")).step(obs(screen("trust")));
    expect(trust.type === "abort" && trust.abort.reason).toBe("dialog_open");
    const draft = input.prompt!(ctx(), text("hi")).step(obs(screen("draft")));
    expect(draft.type === "abort" && draft.abort.reason).toBe("input_draft");
  });

  test("a staged image is pasted alone (only then is it an image), and Enter waits until the box shows it", () => {
    const request: TextInputRequest = {
      input_id: "in-2",
      parts: [
        { type: "text", text: "What is this image?" },
        { type: "image", ref: "u1", mime: "image/png" },
      ],
      text: "What is this image? /path/to/repo/.uploads/u1.png",
      attachments: { u1: "/path/to/repo/.uploads/u1.png" },
    };
    expect(inputPieces(request).map((p) => `${p.type}:${p.text}`)).toEqual(["paste:What is this image?", "type: ", "paste:/path/to/repo/.uploads/u1.png"]);
    expect(inputMatchText(request.text)).toBe(inputMatchText("What is this image? [Image #1]"));
    expect(inputMatchText("What is this image? C:\\Users\\me\\.bridge\\node\\staged\\s1\\u1.png")).toBe(inputMatchText("What is this image? [Image #1]"));
    expect(inputMatchText("C:\\Users\\me\\u1.png")).toBe("");
    const s = input.prompt!(ctx(), request);
    expect(run(s, [screen("ready"), edited("draft", [/draft text that stays/, "What is this image? "])]).done).toEqual(["paste:What is this image?", "type: ", "paste:/path/to/repo/.uploads/u1.png"]);
    expect(acts(s.step(obs(edited("draft", [/draft text that stays/, "What is this image? [Image #1]"]))))).toEqual(["keys:enter"]);
  });

  test("ordinary files follow the prompt on Attachment lines without @", () => {
    const params = codex.capabilities?.["input.attachments@1"]?.params as AttachmentParams;
    expect(params).toMatchObject({ images: true, files: true, image_max_bytes: 5 * 1024 * 1024 });
    expect(params.image_formats).toContain("image/png");
    expect(params.max_bytes).toBeUndefined();
    expect(params.file_max_bytes).toBeUndefined();
    expect(params.file_formats).toBeUndefined();
    const request: TextInputRequest = {
      input_id: "in-3",
      parts: [
        { type: "text", text: "Summarize" },
        { type: "attachment", ref: "f1", name: "report.csv", mime: "text/csv" },
      ],
      text: "Summarize\nAttachment: /tmp/staged/report.csv",
      attachments: { f1: "/tmp/staged/report.csv" },
    };
    expect(composeInputText(request.parts, request.attachments, codex.forms.terminal?.references)).toBe(request.text);
    expect(inputPieces(request).map((p) => `${p.type}:${p.text}`)).toEqual(["paste:Summarize\nAttachment: /tmp/staged/report.csv"]);
  });

  test("a slash command that stays in the input box (the completion menu took Enter) gets Enter again", () => {
    const s = input.command!(ctx(), { input_id: "c1", name: "compact" });
    expect(acts(s.step(obs(screen("ready"))))).toEqual(["paste:/compact", "keys:enter"]);
    const stuck = edited("draft", [/draft text that stays/, "/compact"]);
    expect(s.step(obs(stuck)).type).toBe("wait");
    clock += 1000;
    expect(acts(s.step(obs(stuck)))).toEqual(["keys:enter"]);
    expect(s.step(obs(screen("working"))).type).toBe("done");
  });
});

describe("image-only prompts", () => {
  const path = "/tmp/staged/screenshot.png";
  const prompt = () => input.prompt!(ctx(), { input_id: "screenshot", parts: [{ type: "image", ref: "shot", mime: "image/png" }], text: path, attachments: { shot: path } });
  const history = ["› [Image #1]", "• Done"];
  const ready = frame("›", "", tierStatus());
  const historyOnly = frame(...history, ...ready.lines);
  const attached = frame(...history, "› [Image #1]", "", tierStatus());
  const approvalFooter = "  Press enter to confirm or esc to cancel";

  test("a resumed fast session submits once when the current draft shows the marker", () => {
    const send = prompt();
    expect(acts(send.step(obs(historyOnly)))).toEqual([`paste:${path}`]);
    expect(send.step(obs(historyOnly))).toMatchObject({ type: "wait", timeout_ms: 5000 });
    expect(acts(send.step(obs(attached)))).toEqual(["keys:enter"]);
    expect(send.step(obs(attached)).type).toBe("done");
  });

  test("a missing marker, a marker in history and a partial approval redraw never trigger Enter", () => {
    const partial = frame(...attached.lines, approvalFooter);
    expect(run(prompt(), [ready, ready, historyOnly, partial, [historyOnly, { timed_out: true }]])).toEqual({
      done: [`paste:${path}`],
      last: { type: "abort", abort: { reason: "timed_out", message: "the pasted image was not attached" } },
    });
  });

  test("a loading draft or an approval blocks the paste", () => {
    const loading = frame("  >_ OpenAI Codex (v0.177.4)", "     loading", "›", "  ? for shortcuts");
    const approval = frame("  Would you like to run the following command?", "  $ pwd", "› 1. Yes, proceed (y)", "  2. No (esc)", approvalFooter, tierStatus());
    for (const blocked of [loading, approval]) {
      expect(prompt().step(obs(blocked))).toMatchObject({ type: "abort", abort: { reason: "dialog_open" } });
    }
  });
});

describe("never a key that does something else when idle", () => {
  test("interrupt: Esc only while working; idle gives not_working without a key (Ctrl-C on an empty box would quit)", () => {
    const idle = input.interrupt!(ctx(), {});
    expect(idle.step(obs(screen("ready"), status("idle")))).toEqual({ type: "abort", abort: { reason: "not_working", message: "the agent is not working" } });
    const busy = input.interrupt!(ctx(), {});
    expect(acts(busy.step(obs(screen("working"), status("working"))))).toEqual(["keys:escape"]);
    // An approval it waits on: Esc says no and ends the turn.
    expect(acts(input.interrupt!(ctx(), {}).step(obs(screen("permission"), status("blocked"))))).toEqual(["keys:escape"]);
  });

  test("exit on an idle agent types /exit; no Esc, no Ctrl-C", () => {
    const { done } = run(input.exit!(ctx()), [
      [screen("ready"), status("idle")],
      [screen("ready"), status("idle")],
      [screen("ready"), status("idle")],
    ]);
    expect(done).toEqual(["paste:/exit", "keys:enter"]);
  });

  test("a rewind refuses while the agent works, with a draft in the box, or with a dialog open; nothing is typed", () => {
    const removed = [{ id: "t2", pos: 2, initiator: { kind: "user" }, status: "completed", started_at: "x", prompt: "Reply with exactly: two" } as Turn & { prompt: string }];
    const step = (s: ScreenSnapshot, extra: Partial<Observation> = {}) => input.rewind!(ctx(), { to: "t2", files: "keep", removed }).step(obs(s, extra));
    const working = step(screen("working"), status("working"));
    expect(working.type === "abort" && working.abort.reason).toBe("not_idle");
    const draft = step(screen("draft"), status("idle"));
    expect(draft.type === "abort" && draft.abort.reason).toBe("input_draft");
    const dialog = step(screen("permission"), status("blocked"));
    expect(dialog.type === "abort" && dialog.abort.reason).toBe("dialog_open");
  });
});

describe("the rewind", () => {
  const turn = (id: string, prompt: string) => ({ id, pos: 0, initiator: { kind: "user" as const }, status: "completed" as const, started_at: "x", prompt });

  test("after Enter the input may take a session restart to reappear", () => {
    const strategy = input.rewind!(ctx(), { to: "t2", files: "keep", removed: [turn("t2", "Reply with exactly: two")] });
    const ready = screen("ready");
    const hint = edited("ready", [/← for agents · \? for shortcuts/, "esc again to edit previous message"]);
    const view = screen("rewind-view");
    const { done, last } = run(strategy, [[ready, status("idle")], ready, hint, view, view]);
    expect(done).toEqual(["keys:escape", "keys:escape", "keys:enter"]);
    expect(last).toMatchObject({ type: "wait", timeout_ms: 30_000 });
    expect(acts(strategy.step(obs(screen("rewound"), status("idle"))))).toEqual(["keys:ctrl+u"]);
    expect(strategy.step(obs(ready, status("idle"))).type).toBe("done");
  });

  test("repeats Esc while a new footer warning reports permissions updating", () => {
    const strategy = input.rewind!(ctx(), { to: "t2", files: "keep", removed: [turn("t2", "Reply with exactly: two")] });
    const ready = edited("ready", [/⚠ 2 warnings/, "⚠ 3 warnings"]);
    const warned = { ...ready, lines: ready.lines.map((line) => line.replace("⚠ 3 warnings", "⚠ 4 warnings")) };
    const hint = { ...ready, lines: ready.lines.map((line) => line.replace(/← for agents · \? for shortcuts/, "esc again to edit previous message")) };
    const done: string[] = [];
    const step = (s: ScreenSnapshot) => done.push(...acts(strategy.step(obs(s, status("idle")))));
    step(ready);
    step(warned);
    for (let i = 0; i < 6; i++) step(warned);
    expect(done).toEqual(["keys:escape", "keys:escape"]);
    step(hint);
    step(screen("rewind-view"));
    expect(done).toEqual(["keys:escape", "keys:escape", "keys:escape", "keys:enter"]);
  });

  test("a slow hint without a new warning waits up to three seconds and sends no extra Esc", () => {
    const strategy = input.rewind!(ctx(), { to: "t2", files: "keep", removed: [turn("t2", "Reply with exactly: two")] });
    const ready = screen("ready");
    const hint = edited("ready", [/← for agents · \? for shortcuts/, "esc again to edit previous message"]);
    const done: string[] = [];
    let last: Step = { type: "done" };
    const step = (s: ScreenSnapshot) => {
      last = strategy.step(obs(s, status("idle")));
      done.push(...acts(last));
    };
    step(ready);
    for (let i = 0; i < 15; i++) step(ready);
    expect(done).toEqual(["keys:escape"]);
    expect(last).toMatchObject({ type: "wait", timeout_ms: 3000 });
    step(hint);
    expect(done).toEqual(["keys:escape", "keys:escape"]);
  });

  test("a first Esc that shows nothing without a new warning times out instead of repeating it", () => {
    const strategy = input.rewind!(ctx(), { to: "t2", files: "keep", removed: [turn("t2", "Reply with exactly: two")] });
    const ready = screen("ready");
    const done = acts(strategy.step(obs(ready, status("idle"))));
    const timedOut = strategy.step(obs(ready, { ...status("idle"), timed_out: true }));
    expect(done).toEqual(["keys:escape"]);
    expect(timedOut).toEqual({ type: "abort", abort: { reason: "timed_out", message: "the first Esc showed nothing" } });
  });

  test("Esc, Esc, ← until the turn's prompt is selected, Enter; the prompt given back is cleared, then the resend typed", () => {
    const s = input.rewind!(ctx(), { to: "t1", files: "keep", removed: [turn("t1", "Reply with exactly: one"), turn("t2", "Reply with exactly: two")], resend: text("Reply with exactly: edited") });
    const ready = screen("ready");
    const hint = edited("ready", [/← for agents · \? for shortcuts/, "esc again to edit previous message"]);
    const back = edited("rewound", [/Reply with exactly: two/, "Reply with exactly: one"]);
    const { done, last } = run(s, [
      [ready, status("idle")],
      [ready, status("idle")],
      [hint, status("idle")],
      [screen("rewind-view"), status("idle")],
      [selecting(5), status("idle")],
      [back, status("idle")],
      [back, status("idle")],
      [ready, status("idle")],
      [ready, status("idle")],
    ]);
    expect(done).toEqual(["keys:escape", "keys:escape", "keys:left", "keys:enter", "keys:ctrl+u", "paste:Reply with exactly: edited", "keys:enter"]);
    expect(last.type).toBe("done");
  });

  test("a turn not in the transcript view is not rewound to", () => {
    const s = input.rewind!(ctx(), { to: "t9", files: "keep", removed: [turn("t9", "Something never asked")] });
    const view = screen("rewind-view");
    let last: Step = { type: "done" };
    const done: string[] = [];
    for (const o of [
      obs(screen("ready"), status("idle")),
      obs(screen("ready"), status("idle")),
      obs(edited("ready", [/← for agents · \? for shortcuts/, "esc again to edit previous message"])),
      obs(view),
    ]) {
      last = s.step(o);
      done.push(...acts(last));
    }
    // ← moves nowhere (the first prompt is selected): it gives up instead of rewinding elsewhere.
    clock += 5000;
    last = s.step(obs(view));
    expect(done.includes("keys:enter")).toBe(false);
    expect(last.type === "abort" && last.abort.reason).toBe("unexpected");
  });

  test("the plan: the conversation only, and the prompt back", () => {
    expect(rewindPlan([turn("t2", "Reply with exactly: two")])).toEqual({ files: ["keep"], returns_text: "Reply with exactly: two" });
  });
});

describe("answers", () => {
  test("DialogGone: an approval no longer on screen, or another dialog, is never answered", () => {
    const perm = interaction("permission", optionsOf("permission"), { title: "Run touch allowed.txt?" });
    const yes = perm.options.find((o) => o.kind === "allow_once")!;
    const gone = input.respond!(ctx(), { interaction: perm, option: yes.id });
    expect(gone.step(obs(screen("ready"))).type).toBe("wait");
    const step = gone.step(obs(screen("ready"), { timed_out: true }));
    expect(step.type === "abort" && step.abort.reason).toBe("dialog_gone");
    // The approval shown: its hot key; once it closed, done.
    const s = input.respond!(ctx(), { interaction: perm, option: yes.id });
    expect(run(s, [screen("permission"), screen("permission")]).done).toEqual(["keys:y"]);
    expect(s.step(obs(screen("working"))).type).toBe("done");
    // Another dialog in its place (the plan menu): never answered.
    const other = input.respond!(ctx(), { interaction: perm, option: yes.id });
    expect(other.step(obs(screen("plan"))).type).toBe("wait");
    const step2 = other.step(obs(screen("plan"), { timed_out: true }));
    expect(step2.type === "abort" && step2.abort.reason).toBe("dialog_gone");
    // Another command's approval: not this interaction's.
    const another = input.respond!(ctx(), { interaction: { ...perm, subject: { summary: "rm -rf build" } }, option: yes.id });
    const step3 = another.step(obs(screen("permission")));
    expect(step3.type === "abort" && step3.abort.reason).toBe("dialog_gone");
  });

  test("folded command and approval options survive a prefixed heading, but blank and lookalike screens never confirm", () => {
    const text = [
      "x  Would you like to run the following command?",
      "",
      "  $ printf '%s' 'common command prefix for identification'",
      "    /tmp/expected",
      "",
      "› 1. Yes,",
      "     proceed (y)",
      "  2. Yes, and don't ask again for commands that",
      "     start with `printf` (p)",
      "  3. No, and tell Codex what to do differently (esc)",
      "  Press enter to confirm or esc to cancel",
    ];
    const wrapped = { ...screen("permission"), lines: text };
    const dialog = parseScreen(wrapped).dialog!;
    expect(dialog.title).toBe("Run printf '%s' 'common command prefix for identification' /tmp/expected?");
    expect(dialog.options.map((o) => [o.kind, o.keys])).toEqual([
      ["allow_once", ["y"]],
      ["allow_always", ["p"]],
      ["deny", ["escape"]],
    ]);
    const card = interaction("permission", optionsOf("permission"), { title: dialog.title! });
    const command = (target: Interaction) => input.respond!(ctx(), { interaction: target, option: card.options[0]!.id });
    const different = command({ ...card, title: card.title.replace("/tmp/expected", "/tmp/different") });
    expect(different.step(obs(wrapped)).type).toBe("abort");

    const send = command(card);
    expect(acts(send.step(obs(wrapped)))).toEqual(["keys:y"]);
    expect(send.step(obs({ ...wrapped, lines: ["", ""] })).type).toBe("wait");
    const startup = { ...wrapped, lines: [`  >_ OpenAI Codex (v${TESTED_VERSIONS.at(-1)})`, "     loading", "›", "  ? for shortcuts"] };
    expect(send.step(obs(startup)).type).toBe("wait");
    expect(send.step(obs(screen("working"))).type).toBe("done");
  });

  test("an option that saves a rule needs allow_persist; Esc says no", () => {
    const perm = interaction("permission", optionsOf("permission"), { title: "Run touch allowed.txt?" });
    const always = perm.options.find((o) => o.persists)!;
    const refused = run(input.respond!(ctx(), { interaction: perm, option: always.id }), [screen("permission"), screen("permission")]);
    expect(refused.last.type === "abort" && refused.last.abort.reason).toBe("persist_not_confirmed");
    expect(run(input.respond!(ctx(), { interaction: perm, option: always.id, allow_persist: true }), [screen("permission"), screen("permission")]).done).toEqual(["keys:p"]);
    const deny = perm.options.find((o) => o.kind === "deny")!;
    expect(run(input.respond!(ctx(), { interaction: perm, option: deny.id, reason: "not now" }), [screen("permission"), screen("permission")]).done).toEqual(["keys:escape"]);
  });

  test.each(["decline", "cancel"] as const)("%s cannot use a question's turn interrupt as a dismissal", (action) => {
    const shown = screen("question");
    const card = interaction("question", [], { questions: parseScreen(shown).dialog!.questions! });
    expect(input.respond!(ctx(), { interaction: card, action }).step(obs(shown))).toMatchObject({
      type: "abort",
      abort: { reason: "capability_missing", message: expect.stringContaining("interrupt") },
    });
  });

  test("a question: the option's row and Enter; free text as the last option's notes", () => {
    const q = interaction("question", [], {
      questions: [
        {
          id: "color",
          text: "Which color do you prefer?",
          mode: "single",
          options: [
            { id: "red", label: "Red" },
            { id: "blue", label: "Blue" },
          ],
          allow_other: true,
        },
      ],
    });
    const answered = run(input.respond!(ctx(), { interaction: q, answers: [{ question: "color", options: ["blue"] }] }), [screen("question"), screen("question"), screen("question"), screen("ready")]);
    expect(answered.done).toEqual(["keys:down,enter"]);
    expect(answered.last.type).toBe("done");
    const free = run(input.respond!(ctx(), { interaction: q, answers: [{ question: "color", text: "green" }] }), [screen("question"), screen("question"), screen("question"), screen("ready")]);
    expect(free.done).toEqual(["keys:down,down,tab", "delay", "paste:green", "keys:enter"]);
  });

  test("the plan menu: the option's row; staying in plan mode as it is, or telling Codex what to change: the same row, then the feedback as the next message, the client's", () => {
    // The decoder offers the menu's rows and, next to "No, stay in Plan mode", an option of its own that takes the feedback.
    const plan = interaction("plan_approval", [...optionsOf("plan"), PLAN_FEEDBACK]);
    const yes = plan.options[0]!;
    expect(run(input.respond!(ctx(), { interaction: plan, option: yes.id }), [screen("plan"), screen("plan"), screen("ready")]).done).toEqual(["keys:enter"]);
    const stay = plan.options.find((o) => o.id === "no_stay_in_plan_mode")!;
    const plain = run(input.respond!(ctx(), { interaction: plan, option: stay.id }), [screen("plan"), screen("plan"), screen("plan-mode")]);
    expect([plain.done, plain.last]).toEqual([["keys:down,down,enter"], { type: "done" }]);
    const { done, last } = run(input.respond!(ctx(), { interaction: plan, option: PLAN_FEEDBACK.id, reason: "Use the word revised." }), [
      screen("plan"),
      screen("plan"),
      screen("plan-mode"),
      screen("plan-mode"),
      screen("plan-mode"),
    ]);
    expect(done).toEqual(["keys:down,down,enter", "paste:Use the word revised.", "keys:enter"]);
    // The bridge stores the text with the answer, so the message that delivers it is the client's.
    expect(last).toEqual({ type: "done", sent: { text: "Use the word revised." } });
    // ABP's own option is known by its id, wherever it is listed; its keys are the screen's own row that says no.
    const reordered = interaction("plan_approval", [PLAN_FEEDBACK, ...optionsOf("plan")]);
    expect(run(input.respond!(ctx(), { interaction: reordered, option: PLAN_FEEDBACK.id, reason: "x" }), [screen("plan"), screen("plan"), screen("plan-mode"), screen("plan-mode")]).done).toEqual([
      "keys:down,down,enter",
      "paste:x",
      "keys:enter",
    ]);
    // The feedback goes by the option, not by a capability parameter.
    expect(codex.capabilities["interaction.plan_approval@1"]).toEqual({ requires: ["screen", "terminal.write", "input:respond"] });
  });

  test("the folder trust screen: trusting writes the configuration and needs allow_persist", () => {
    const dialog = interaction("dialog", optionsOf("trust"));
    const trust = dialog.options.find((o) => o.persists)!;
    const refused = run(input.respond!(ctx(), { interaction: dialog, option: trust.id }), [screen("trust"), screen("trust")]);
    expect(refused.last.type === "abort" && refused.last.abort.reason).toBe("persist_not_confirmed");
    expect(run(input.respond!(ctx(), { interaction: dialog, option: trust.id, allow_persist: true }), [screen("trust"), screen("trust")]).done).toEqual(["keys:enter"]);
  });
});

describe("settings", () => {
  test("the effort for this session only: /model, the current model, the level, `s` (never Enter on the level)", () => {
    const levels: ScreenSnapshot = {
      cols: 100,
      cursor: { row: 0, col: 0 },
      rows: 30,
      lines: [
        "  Select Reasoning Level for GPT-6-Luna",
        "› 1. Low (current)     Fast responses with lighter reasoning",
        "  2. Medium (default)  Balances speed and reasoning depth",
        "  3. High              Greater reasoning depth",
        "  enter default · s session · esc back",
      ],
    };
    const levelsAt = (row: number): ScreenSnapshot => ({ ...levels, lines: levels.lines.map((l, i) => (i >= 1 && i <= 3 ? `${i === row ? "›" : " "}${l.slice(1)}` : l)) });
    const done = edited("ready", [/GPT-6-Luna low/, "GPT-6-Luna medium"]);
    const s = input.set_config!(ctx([{ id: "effort", value: "low" }]), { id: "effort", value: "medium" });
    const result = run(s, [screen("ready"), screen("ready"), screen("model-picker"), screen("model-picker"), levelsAt(1), levelsAt(1), levelsAt(2), done, done]);
    expect(result.done).toEqual(["paste:/model", "keys:enter", "keys:enter", "keys:down", "keys:s"]);
    expect(result.last.type).toBe("done");
  });

  test("0.179 applies the effort to this session with Enter when the level picker offers only that", () => {
    const levels: ScreenSnapshot = {
      cols: 100,
      cursor: { row: 0, col: 0 },
      rows: 30,
      lines: [
        "  Select Reasoning Level for GPT-6-Luna",
        "› 1. Low (current)     Fast responses with lighter reasoning",
        "  2. Medium (default)  Balances speed and reasoning depth",
        "  3. High              Greater reasoning depth",
        "  enter session · esc back",
      ],
    };
    const at = (row: number): ScreenSnapshot => ({ ...levels, lines: levels.lines.map((l, i) => (i >= 1 && i <= 3 ? `${i === row ? "›" : " "}${l.slice(1)}` : l)) });
    const done = edited("ready", [/GPT-6-Luna low/, "GPT-6-Luna medium"]);
    const s = input.set_config!(ctx([{ id: "effort", value: "low" }]), { id: "effort", value: "medium" });
    const result = run(s, [screen("ready"), screen("ready"), screen("model-picker"), screen("model-picker"), at(1), at(1), at(2), done, done]);
    expect(result.done).toEqual(["paste:/model", "keys:enter", "keys:enter", "keys:down", "keys:enter"]);
    expect(result.last.type).toBe("done");
  });

  test("a working turn does not type a settings command", () => {
    for (const [id, value] of [
      ["mode", "full-access"],
      ["effort", "max"],
      ["model", "gpt-6.2-astra"],
    ] as const) {
      const step = input.set_config!(ctx(), { id, value }).step(obs(screen("working")));
      expect(step.type === "abort" && step.abort.reason).toBe("not_idle");
      expect(acts(step)).toEqual([]);
    }
  });

  test("0.174 reaches Max through Advanced Reasoning and only writes the session", () => {
    const base = screen("ready");
    const levels = {
      ...base,
      lines: [
        "  Select Reasoning Level for GPT-6-Luna",
        "  4. Extra high   Extra high reasoning depth",
        "› 5. More reasoning… (current)   Max and Ultra consume usage limits faster",
        "  enter select · esc back",
      ],
    };
    const advanced = {
      ...base,
      lines: [
        "  Advanced Reasoning",
        "  ⚠ Consumes usage limits faster",
        "› 1. Max (current)  For difficult problems when quality matters more than speed",
        "  2. Ultra",
        "  enter default · s session · esc back",
      ],
    };
    const done = edited("ready", [/GPT-6-Luna low/, "GPT-6-Luna max"]);
    const partial = { ...levels, lines: [levels.lines[0]!, "› 1. Low (current)", levels.lines.at(-1)!] };
    const request = input.set_config!(ctx([{ id: "effort", value: "low" }]), { id: "effort", value: "max" });
    const result = run(request, [base, base, screen("model-picker"), screen("model-picker"), partial, levels, levels, advanced, advanced, done]);
    expect(result.done).toEqual(["paste:/model", "keys:enter", "keys:enter", "keys:enter", "keys:s"]);
    expect(result.last.type).toBe("done");
  });

  const astra = frame("  Select Model and Effort", "› 1. GPT-6.3 Astra (current)", "  enter select · esc back");
  const astraLevels = (row: number, footer: string) =>
    frame("  Select Reasoning Level for GPT-6.3 Astra", ...["Extra high", "Persistent", "More reasoning…"].map((name, i) => `${row === i ? "›" : " "} ${i + 4}. ${name}`), `  ${footer} · esc back`);
  const effortRequest = (value: string) => input.set_config!(ctx([{ id: "effort", value: "xhigh" }]), { id: "effort", value });
  const startAstra = [screen("ready"), screen("ready"), astra, astra];

  test("0.180 selects Persistent on the first page and reads the spaced model name", () => {
    const levels = astraLevels(0, "enter default · s session");
    const selected = astraLevels(1, "enter default · s session");
    const done = frame("› ", "  GPT-6.3 Astra persistent · /repo", "  ← for agents · ? for shortcuts   ∞ Persistent");
    expect(parseScreen(done).observed).toMatchObject({ model: "gpt-6.3-astra", effort: "persistent" });
    const result = run(effortRequest("persistent"), [...startAstra, levels, selected, done]);
    expect(result.done).toEqual(["paste:/model", "keys:enter", "keys:enter", "keys:down", "keys:s"]);
    expect(result.last.type).toBe("done");
  });

  test("0.180 opens More reasoning with Enter and confirms Ultra with the advertised session key", () => {
    const more = astraLevels(2, "enter select");
    const max = frame("  Advanced Reasoning", "› 1. Max", "  2. Ultra", "  enter default · s session · esc back");
    const ultra = frame("  Advanced Reasoning", "  1. Max", "› 2. Ultra", "  enter apply · s session · esc back");
    const done = frame("• Model changed to gpt-6.3-astra low for this session only", "» ", "  GPT-6.3 Astra ultra · /repo");
    const result = run(effortRequest("ultra"), [...startAstra, more, max, ultra, done]);
    expect(result.done).toEqual(["paste:/model", "keys:enter", "keys:enter", "keys:enter", "keys:down", "keys:s"]);
    expect(result.last.type).toBe("done");
    expect(parseScreen(done).input).toEqual({ ready: true, empty: true });
    expect(parseScreen(frame("» draft text", "  GPT-6.3 Astra ultra · /repo")).input).toEqual({ ready: true, empty: false, text: "draft text" });
  });

  test.each(["enter apply", "enter default", "enter select"])("a level without a session key cannot save defaults (%s)", (hint) => {
    const result = run(effortRequest("persistent"), [...startAstra, astraLevels(1, hint)]);
    expect(result.done).toEqual(["paste:/model", "keys:enter", "keys:enter"]);
    expect(result.last.type).toBe("abort");
  });

  test("a stale default footer on More reasoning cannot send Enter", () => {
    const result = run(effortRequest("ultra"), [...startAstra, astraLevels(2, "enter default · s session")]);
    expect(result.done).toEqual(["paste:/model", "keys:enter", "keys:enter"]);
    expect(result.last.type).toBe("abort");
  });

  test("switching from Ultra to Luna uses the offered default for this session only", () => {
    const context = ctx([{ id: "effort", value: "ultra" }]);
    const change = input.set_config!({ ...context, profile: { ...context.profile, agent_version: "0.180.0" } }, { id: "model", value: "gpt-6-luna" });
    const luna = frame("  Select Model and Effort", "› 8. GPT-6 Luna", "  enter select · esc back");
    const levels = frame("  Select Reasoning Level for GPT-6 Luna", "› 2. Medium (default)", "  5. More reasoning…   Max consumes usage limits faster", "  enter default · s session · esc back");
    const result = run(change, [screen("ready"), screen("ready"), luna, levels, frame("› ", "  GPT-6 Luna medium · /repo")]);
    expect(result.done).toEqual(["paste:/model", "keys:enter", "keys:enter", "keys:s"]);
    expect(result.last.type).toBe("done");
  });

  test("the permissions: /permissions, the preset's row, Enter, confirmed by the screen", () => {
    const at = (row: number) => edited("permissions-picker", [/^› /, "  "], ...([[new RegExp(`^  ${row}\\. `), `› ${row}. `]] as [RegExp, string][]));
    const s = input.set_config!(ctx([{ id: "mode", value: "ask" }]), { id: "mode", value: "read-only" });
    const result = run(s, [screen("ready"), screen("ready"), at(1), at(1), at(2), at(3), at(4), screen("mode-switched")]);
    expect(result.done).toEqual(["paste:/permissions", "keys:enter", "keys:down", "keys:down", "keys:down", "keys:enter"]);
    expect(result.last.type).toBe("done");
  });

  test("Full Access confirms the native second picker only for the requested permission mode", () => {
    const base = screen("ready");
    const fullPicker = edited("permissions-picker", [/^› /, "  "], [/^ {2}3\. /, "› 3. "], [/^ {2}3\. .*$/, "› 3. Full Access   Use with caution"]);
    const confirm = {
      ...base,
      lines: [
        "      Enable full access?",
        "• Pe› 1. Yes, continue anyway  Apply full access for this session",
        "• Pe  2. Cancel                Go back without enabling full access",
        "      enter select · esc back",
      ],
    };
    const intermediate = { ...fullPicker, lines: ["      Enable full access?", ...fullPicker.lines.filter((line) => !line.includes("Update Model Permissions"))] };
    const done = { ...base, lines: ["• Permission selection requested: Full Access", ...base.lines] };
    const s = input.set_config!(ctx([{ id: "mode", value: "ask" }]), { id: "mode", value: "full-access" });
    const result = run(s, [base, base, fullPicker, fullPicker, intermediate, confirm, confirm, done]);
    expect(result.done).toEqual(["paste:/permissions", "keys:enter", "keys:enter", "keys:enter"]);
    expect(result.last.type).toBe("done");
  });

  test("plan mode: Shift+Tab until the status line shows it", () => {
    const s = input.set_config!(ctx([{ id: "collaboration", value: "default" }]), { id: "collaboration", value: "plan" });
    const result = run(s, [screen("ready"), screen("ready"), screen("ready"), screen("plan-mode"), screen("plan-mode"), screen("plan-mode")]);
    expect(result.done).toEqual(["keys:shift+tab"]);
    expect(result.last.type).toBe("done");
  });
});

describe("in the bridge", () => {
  const open = async (world: World, id: string) => {
    const session = await world.open({ id, agent: "codex", agent_version: "0.167.0", terminal: { writable: true, cols: 100, rows: 30, screen: true }, facts: { codex_home: "/path/to/user/.codex" } });
    await world.output(session, "\x1b]7501;state=idle:app=codex\x1b\\");
    await world.screen(session, screen("ready"));
    return session;
  };

  test("a live Codex version on the reattached screen updates the effort choices without changing the value", async () => {
    const world = new World({ adapters: [codex], config: { allow_untested_writes: true } });
    const session = await world.open({ id: "reattached", agent: "codex", terminal: { writable: true, cols: 100, rows: 30, screen: true } });
    const phone = await world.connect("phone");
    await phone.subscribe(session);
    const effort = () => phone.snapshot(session).session.config?.find((option) => option.id === "effort");
    const ready = screen("ready");
    await world.screen(session, ready);
    const current = effort()?.value;
    expect(current).toBeDefined();
    expect(effort()?.choices?.map((c) => c.value)).not.toContain("max");
    const observed = { ...ready, lines: ["  │ >_ OpenAI Codex (v0.174.0)   │", ...ready.lines.slice(1)] };
    await world.screen(session, observed);
    expect(effort()?.value).toBe(current);
    expect(effort()?.choices?.map((c) => c.value)).toContain("max");
  });

  test("keys wait while the local user types; they go once the local user stopped", async () => {
    const world = new World({ adapters: [codex] });
    const session = await open(world, "00000000-0000-7000-8000-000000000001");
    const phone = await world.connect("phone");
    await phone.subscribe(session);
    await world.bridge.onLocalInput(session);
    await world.settle();
    const receipt = (await phone.call("session/prompt", { session, input_id: "in-1", parts: [{ type: "text", text: "from the phone" }] })) as { state: string };
    expect(receipt.state).toBe("queued");
    expect(world.typed(session)).not.toContain("from the phone");
    await world.advance(2_000);
    expect(world.typed(session)).toContain("from the phone");
  });

  test("an approval answered by a client: its hot key, and the terminal's dialog closes", async () => {
    const world = new World({ adapters: [codex] });
    const session = await open(world, "00000000-0000-7000-8000-000000000002");
    const phone = await world.connect("phone");
    await phone.subscribe(session);
    await world.output(session, "\x1b]7501;state=blocked:app=codex:kind=permission\x1b\\");
    await world.screen(session, screen("permission"));
    const shown = phone.snapshot(session).interactions.find((i) => i.kind === "permission")!;
    expect(shown.answerable).toContain("client");
    const yes = shown.options.find((o) => o.kind === "allow_once")!;
    const asked = phone.send({ method: "interaction/respond", params: { session, interaction: shown.id, occurrence: shown.occurrence, option: yes.id } });
    await world.settle();
    expect(world.typed(session)).toContain("y");
    await world.screen(session, screen("working"));
    expect(phone.answers.get(asked)?.ok).toBe(true);
    expect(phone.snapshot(session).interactions.find((i) => i.id === shown.id)?.resolution?.by.route).toBe("client");
  });

  test("an incomplete redraw and dialog_gone preserve a permission to retry without typing twice", async () => {
    const world = new World({ adapters: [codex] });
    const session = await open(world, "00000000-0000-7000-8000-000000000003");
    const phone = await world.connect("phone");
    const desktop = await world.connect("desktop");
    await phone.subscribe(session);
    await desktop.subscribe(session);
    await world.screen(session, screen("permission"));
    const card = () => phone.snapshot(session).interactions.find((i) => i.kind === "permission")!;
    const first = card();
    const submit = (occurrence: string) => ({ method: "interaction/respond" as const, params: { session, interaction: first.id, occurrence, option: first.options[0]!.id } });

    await world.screen(session, { ...screen("permission"), lines: ["", ""] });
    const ask = phone.send(submit(first.occurrence));
    await world.settle();
    expect(card().state).toBe("resolving");
    const duplicate = desktop.send(submit(first.occurrence));
    await world.settle();
    expect(desktop.answers.get(duplicate)?.ok).toBe(false);
    expect(world.typed(session)).toBe("");
    await world.advance(5001);
    expect(phone.answers.get(ask)?.ok).toBe(false);
    expect(card().state).toBe("pending");
    expect(card().occurrence).not.toBe(first.occurrence);
    await world.screen(session, screen("permission"));
    const again = phone.send(submit(card().occurrence));
    await world.settle();
    expect(world.typed(session)).toBe("y");
    await world.screen(session, screen("working"));
    expect(phone.answers.get(again)?.ok).toBe(true);
    expect(card().resolution?.by.route).toBe("client");
  });
});

test("the terminal stop command requires explicit bulk scope and the matching command menu", () => {
  const ready = screen("ready");
  expect(input.background_stop!(ctx(), { task: { kind: "shell", id: "one" } }).step(obs(ready)).type).toBe("abort");
  const bulk = input.background_stop!(ctx(), { all: true });
  const screenWith = (line: string) => ({ ...ready, lines: [line, ...ready.lines] });
  expect(acts(bulk.step(obs(screenWith("2 background terminals running · /ps to view · /stop to close"), { screen_state: { input: { ready: true, empty: true } } })))).toEqual(["type:/stop"]);
  expect(parseScreen(screenWith("• Stopping all background terminals.")).observed?.activity).toBeUndefined();
  const wrong = obs(screenWith("› /stop  stop all background terminals"), { screen_changed: true, screen_state: { input: { ready: true, empty: false, text: "/stop-other" } } });
  expect(bulk.step(wrong).type).toBe("wait");
  expect(bulk.step({ ...wrong, local_active: true }).type).toBe("abort");
});

test("only the native weekly limit banner can sit between a stop acknowledgement and the composer", () => {
  const ack = "• Stopping all background terminals.";
  const banner = "                                                                 ⚠ weekly limit: 20% left · /status";
  const activity = (...rows: string[]) => parseScreen(frame(ack, ...rows, "", "› ", "  GPT-6 Luna low · /repo")).observed?.activity;
  expect(activity(banner)).toBe("Stopping all background terminals.");
  expect(activity("• A later response", banner)).toBeUndefined();
  expect(activity("  ⚠ weekly limit: 20% left · /status and more")).toBeUndefined();
});

test("two identical /ps rows allow the explicit bulk request only", () => {
  const frame = (name: string) =>
    JSON.parse(readFileSync(join(import.meta.dir, "../../../fixtures/codex", TESTED_VERSIONS.at(-1)!, "background-identical/screens", `${name}.json`), "utf8")) as ScreenSnapshot;
  const list = frame("003-ps");
  expect(list.lines.filter((l) => l.trim() === "• cat gate")).toHaveLength(2);
  const single = input.background_stop!(ctx(), { task: { id: "one", kind: "shell", command: "cat gate" } });
  expect(single.step(obs(list))).toMatchObject({ type: "abort", abort: { reason: "task_not_stoppable" } });
  const bulk = input.background_stop!(ctx(), { all: true });
  const steps = [list, frame("004-command"), frame("005-final")].map((s) => bulk.step(obs(s, { screen_changed: true })));
  expect(steps.flatMap(acts)).toEqual(["type:/stop", "keys:enter"]);
  expect(steps.at(-1)?.type).toBe("done");
});

test("a queue without its edit key does not fit the terminal, and its last row may be cut off", () => {
  const rows = ["• Queued follow-up inputs", "  ↳ A", "  ↳ B begins"];
  const draft = ["› 1. The draft ↑", "  2. goes on"];
  expect(parseScreen(frame(...rows, ...draft))).toMatchObject({ queue: { rows: ["A", "B begins…"], clipped: true }, input: { clipped: true } });
  // The draft takes all the room. Codex draws the queue again once it is gone.
  expect(parseScreen(frame(...draft)).queue).toEqual({ rows: [], clipped: true });
  expect(parseScreen(frame("› short", tierStatus())).queue).toBeUndefined();
  expect(parseScreen(frame(...rows.slice(0, 2), "    ⇧← edit last queued message", ...draft)).queue).toEqual({ rows: ["A"], edit: "shift+left" });
});

test("native follow-ups and steers have separate rows and only the recalled text is submitted", () => {
  const working = frame(
    "• Messages to be submitted after next tool call (press esc to interrupt and send immediately)",
    "  ↳ B",
    "• Queued follow-up inputs",
    "  ↳ A",
    "    continued",
    "  ↳ C",
    "    ⇧← edit last queued message",
    "›",
    tierStatus(),
    "  tab to queue message",
  );
  const state = parseScreen(working);
  expect(state.queue).toEqual({ rows: ["A\ncontinued", "C"], steering: ["B"], edit: "shift+left", submit: "tab" });
  const context = { ...ctx(), screen_state: state };
  const request = { input_id: "1", text: "queued", parts: [{ type: "text" as const, text: "queued" }], queue: true };
  expect(acts(input.prompt!(context, request).step(obs(working)))).toEqual(["paste:queued", "keys:tab"]);
  expect(acts(input.steer!(context, request).step(obs(working)))).toEqual(["paste:queued", "keys:enter"]);
  const promote = input.editQueue!(context, { action: "promote", texts: ["C"] });
  expect(acts(promote.step(obs(working)))).toEqual(["keys:shift+left"]);
  expect(acts(promote.step(obs(frame("› C", tierStatus()))))).toEqual(["keys:enter"]);
  const race = input.editQueue!(context, { action: "cancel", texts: ["C"] });
  race.step(obs(working));
  expect(race.step(obs(frame("› unrelated", tierStatus()))).type).toBe("abort");
});

// Sanitized composer rows from the live 100-column Chinese queue recording.
test("a wrapped Chinese preview still belongs to the submitted input", () => {
  const lines = [
    "• Queued follow-up inputs",
    "  ↳ 先别急着合并，把刚才说的三处都改完以后再跑一遍完整的检查，然后把结果写进报告里，最后告诉我有没有",
    "    失败的项目，如果有就把日志的最后几行贴出来，不用解释原因，也不用再做别的事情，只要回复收到两个字",
    "    就可以了。",
    "    ⇧← edit last queued message",
    "",
    "",
    "› Ask Codex to do anything",
    "",
    "  GPT-6 Luna low · /path/to/repo · Run the shell command",
    "  python3 -c 'import time; time.sleep(4…",
    "  ← for agents · ? for shortcuts                                          ⚠ 4 warnings · f2 to view",
  ];
  const state = parseScreen({ lines, cols: 100, rows: lines.length, cursor: { row: lines.length - 2, col: 2 } });
  expect(
    queueTextMatches(
      state.queue!.rows[0]!,
      "先别急着合并，把刚才说的三处都改完以后再跑一遍完整的检查，然后把结果写进报告里，最后告诉我有没有失败的项目，如果有就把日志的最后几行贴出来，不用解释原因，也不用再做别的事情，只要回复收到两个字就可以了。",
    ),
  ).toBe(true);
});

test("a composer scrolled beyond the first line clears only its matching visible slice", () => {
  const lines = [
    "",
    "› - MSG60 item 42: keep this exact text, it is number 42                                           ↑",
    "  - MSG60 item 43: keep this exact text, it is number 43",
    "  - MSG60 item 44: keep this exact text, it is number 44",
    "  - MSG60 item 45: keep this exact text, it is number 45",
    "  - MSG60 item 46: keep this exact text, it is number 46",
    "  - MSG60 item 47: keep this exact text, it is number 47",
    "  - MSG60 item 48: keep this exact text, it is number 48",
    "  - MSG60 item 49: keep this exact text, it is number 49",
    "  - MSG60 item 50: keep this exact text, it is number 50",
    "  - MSG60 item 51: keep this exact text, it is number 51",
    "  - MSG60 item 52: keep this exact text, it is number 52",
    "  - MSG60 item 53: keep this exact text, it is number 53",
    "  - MSG60 item 54: keep this exact text, it is number 54",
    "  - MSG60 item 55: keep this exact text, it is number 55",
    "  - MSG60 item 56: keep this exact text, it is number 56",
    "  - MSG60 item 57: keep this exact text, it is number 57",
    "  - MSG60 item 58: keep this exact text, it is number 58",
    "  - MSG60 item 59: keep this exact text, it is number 59",
    "",
  ];
  const snapshot = { lines, cols: 100, rows: lines.length, cursor: { row: lines.length - 2, col: 56 } };
  const draft = obs(snapshot);
  const full = "MSG60: remember nothing, just keep this text." + Array.from({ length: 59 }, (_, i) => `\n- MSG60 item ${i + 1}: keep this exact text, it is number ${i + 1}`).join("");
  const edit = recalledDraft([full], {});
  expect(edit.step(draft).type).toBe("do");
  // A live 200-line stop briefly mixed two repaints, skipping a number mid-line.
  const partial = { ...snapshot, lines: lines.map((line) => line.replace("is number 52", "is number 53")) };
  expect(edit.step(obs(partial)).type).toBe("wait");
  expect(edit.step({ ...draft, screen_state: { input: { ready: true, empty: true } }, screen_changed: true }).type).toBe("done");
  expect(recalledDraft(["wrong"], {}).step(draft).type).toBe("abort");
});
