/**
 * agy's screen rules and step machines on the 1.5.21 screens in
 * `test/screens/` and the latest recorded question picker.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { type Action, composeInputText, type InputContext, type Observation, queueTextMatches, recalledDraft, type Step, type TextInputRequest } from "@agent-bridge/adapter";
import { World } from "@agent-bridge/conformance";
import { type AttachmentParams, type Interaction, knownEvent, type Turn } from "@agent-bridge/protocol";
import type { ScreenSnapshot, StatusReport } from "@agent-bridge/term";

import { agy, forkedFrom, input, parseScreen, rewindPlan, rewindView, TESTED_VERSIONS } from "../src/index.js";

const screen = (name: string): ScreenSnapshot => JSON.parse(readFileSync(join(import.meta.dir, "screens", `${name}.json`), "utf8")) as ScreenSnapshot;
/** A recorded screen with lines changed (styles kept). */
const edited = (name: string, ...edits: [RegExp, string][]): ScreenSnapshot => {
  const s = screen(name);
  return { ...s, lines: s.lines.map((l) => edits.reduce((line, [from, to]) => line.replace(from, to), l)) };
};
/** The rewind view with the row of `prompt` selected (or `(current)`). */
const selecting = (prompt: string): ScreenSnapshot => {
  const s = screen("rewind-view");
  return { ...s, lines: s.lines.map((l) => (/^[> ] (Reply with exactly: \w+|\(current\))$/.test(l) ? `${l.slice(2) === prompt ? ">" : " "} ${l.slice(2)}` : l)) };
};
/** The ready screen with the status line naming an agent mode (the default mode names none). */
const inMode = (mode: string) => edited("ready", [/auto · (Gemini 4 Neon · low)/, mode === "default" ? "$1" : `${mode} · $1`]);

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
          ? `keys:${a.keys.map((k) => [k.ctrl ? "ctrl+" : "", k.alt ? "alt+" : "", k.shift ? "shift+" : "", k.key].join("")).join(",")}`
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
    if (last.type === "abort" || (last.type === "done" && done.length > 0 && s === screens.at(-1))) break;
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
    source: { decoder: "agy/terminal", decoder_version: "1", channel: "screen" },
    ...extra,
  };
}
const optionsOf = (name: string): Interaction["options"] =>
  parseScreen(screen(name)).dialog!.options.map((o) => ({ id: o.id, label: o.label, kind: o.kind as never, ...(o.persists ? { persists: true } : {}) }));

describe("the screen", () => {
  test("dialogs are found by their text, options by their labels, with their numbers or the arrows from the selected row", () => {
    const perm = parseScreen(screen("permission")).dialog!;
    expect([perm.kind, perm.title, perm.options.map((o) => [o.kind, o.keys.join("+"), o.persists ?? false])]).toEqual([
      "permission",
      "Run touch allowed.txt?",
      [
        ["allow_once", "1", false],
        ["allow_session", "2", false],
        ["allow_always", "3", true],
        ["deny", "4", false],
      ],
    ]);
    const q = parseScreen(screen("question")).dialog!;
    expect([q.kind, q.title, q.questions?.[0]?.options?.map((o) => o.label), q.questions?.[0]?.allow_other]).toEqual(["question", "Question 1/1", ["Red", "Blue"], true]);
    const multi = parseScreen(screen("question-multi")).dialog!;
    expect([multi.questions?.[0]?.mode, multi.options.map((o) => o.label)]).toEqual(["multi", ["Apple", "Pear", "Plum", "Write-in..."]]);
    const trust = parseScreen(screen("trust"));
    expect([trust.blocker?.kind, trust.dialog?.options.map((o) => [o.kind, o.keys.join("+"), o.persists ?? false])]).toEqual([
      "trust",
      [
        ["allow_always", "enter", true],
        ["cancel", "down+enter", false],
      ],
    ]);
  });

  test("the input box (a mode's hint is no text), the status line: the agent mode, the model and its effort", () => {
    expect(parseScreen(screen("ready"))).toMatchObject({ input: { ready: true, empty: true }, observed: { mode: "auto", model: "gemini-4-neon-low", effort: "low" }, busy: false });
    expect(parseScreen(inMode("default")).observed?.mode).toBe("default");
    expect(parseScreen(inMode("accept-edits")).observed?.mode).toBe("accept-edits");
    expect(parseScreen(screen("draft")).input).toEqual({ ready: true, empty: false, text: "draft text that stays" });
    expect(parseScreen(screen("working")).busy).toBe(true);
    // A view over the input box takes no text.
    expect(parseScreen(screen("rewind-view")).input?.ready).toBe(false);
    expect(rewindView(screen("rewind-view"))).toEqual({ prompts: ["Reply with exactly: one", "Reply with exactly: two"], selected: 2 });
    expect(forkedFrom(screen("forked"))).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("typing", () => {
  test("a prompt is pasted, then Enter; Alt+M steers; refused while a dialog is open or the input box holds a draft", () => {
    expect(run(input.prompt!(ctx(), text("hello")), [screen("ready")]).done).toEqual(["paste:hello", "keys:enter"]);
    expect(run(input.steer!(ctx(), { ...text("also this"), turn: "t1" } as never), [screen("working")]).done).toEqual(["paste:also this", "keys:alt+m"]);
    const open = input.prompt!(ctx(), text("hello")).step(obs(screen("permission")));
    expect(open.type === "abort" && open.abort.reason).toBe("dialog_open");
    const trust = input.prompt!(ctx(), text("hello")).step(obs(screen("trust")));
    expect(trust.type === "abort" && trust.abort.reason).toBe("dialog_open");
    const draft = input.prompt!(ctx(), text("hello")).step(obs(screen("draft")));
    expect(draft.type === "abort" && draft.abort.reason).toBe("input_draft");
  });

  test("screen verification accepts the 1.6.6 paste markers only with the expected line or code point count", () => {
    for (const [name, body] of [
      ["paste-lines", Array.from({ length: 40 }, (_, i) => `line number ${i}`).join("\n")],
      ["paste-chars", "😀".repeat(1200)],
    ] as const) {
      const s = input.prompt!({ ...ctx(), wait_for_prompt: true }, text(body));
      expect(acts(s.step(obs(screen("ready"))))).toEqual([`paste:${body}`]);
      expect(s.step(obs(edited(name, [/40 lines|1200 chars/, "41 lines"]))).type).toBe("wait");
      expect(acts(s.step(obs(screen(name))))).toEqual(["keys:enter"]);
    }
  });

  test("a steer waits for the wrapped draft before sending Alt+M", () => {
    const s = input.steer!({ ...ctx(), wait_for_prompt: true }, text("整理这段文字"));
    expect(acts(s.step(obs(screen("working"))))).toEqual(["paste:整理这段文字"]);
    expect(s.step(obs(screen("working"))).type).toBe("wait");
    const snapshot = screen("draft");
    const wrapped = { ...snapshot, lines: snapshot.lines.flatMap((l) => (l.startsWith("> ") ? ["> 整理这段", "  文字"] : [l])) };
    expect(acts(s.step(obs(wrapped)))).toEqual(["keys:alt+m"]);
  });

  test("a scrolled draft must still show the end of the paste", () => {
    const strategy = input.prompt!({ ...ctx(), wait_for_prompt: true }, text("first\nsecond\nlast"));
    const s = screen("draft");
    const clipped = (line: string) => ({ ...s, lines: s.lines.flatMap((l) => (l.startsWith("> ") ? ["> ↑ 2 more lines", `  ${line}`] : [l])) });
    expect(acts(strategy.step(obs(screen("ready"))))).toEqual(["paste:first\nsecond\nlast"]);
    expect(strategy.step(obs(clipped("second"))).type).toBe("wait");
    expect(acts(strategy.step(obs(clipped("last"))))).toEqual(["keys:enter"]);
  });

  test("a staged image is pasted alone (agy attaches it), and Enter waits until the screen says it is attached", () => {
    const request: TextInputRequest = {
      input_id: "in-1",
      parts: [
        { type: "text", text: "what is this?" },
        { type: "image", ref: "img", mime: "image/png" },
      ],
      text: "what is this? /path/to/repo/.uploads/img",
      attachments: { img: "/path/to/repo/.uploads/img" },
    };
    const s = input.prompt!(ctx(), request);
    expect(acts(s.step(obs(screen("ready"))))).toEqual(["paste:what is this?", "type: ", "paste:/path/to/repo/.uploads/img"]);
    expect(s.step(obs(screen("ready"))).type).toBe("wait");
    // A previous turn still shows its attachment above the transcript.
    expect(s.step(obs(screen("image-attached"))).type).toBe("wait");
    const attached = edited("image-draft", [/^> What is this image.*/, "> what is this?"]);
    expect(acts(s.step(obs(attached)))).toEqual(["keys:enter"]);
    const check = input.prompt!({ ...ctx(), wait_for_prompt: true }, request);
    expect(acts(check.step(obs(screen("ready"))))).toEqual(["paste:what is this?", "type: ", "paste:/path/to/repo/.uploads/img"]);
    expect(check.step(obs(edited("image-attached", [/^> Auto mode: .*/, "> what is this?"]))).type).toBe("wait");
    expect(check.step(obs(screen("image-draft"))).type).toBe("wait");
    expect(check.step(obs(edited("image-draft", [/^> What is this image.*/, "> what is this?"], [/1 media/, "2 media"]))).type).toBe("wait");
    expect(acts(check.step(obs(attached)))).toEqual(["keys:enter"]);
  });

  test("ordinary files follow the prompt on Attachment lines without @", () => {
    const params = agy.capabilities?.["input.attachments@1"]?.params as AttachmentParams;
    expect(params).toMatchObject({ images: true, files: true, image_max_bytes: 5 * 1024 * 1024 });
    expect(params.image_formats).toContain("image/png");
    expect(params.max_bytes).toBeUndefined();
    expect(params.file_max_bytes).toBeUndefined();
    expect(params.file_formats).toBeUndefined();
    const request: TextInputRequest = {
      input_id: "in-2",
      parts: [
        { type: "text", text: "Inspect" },
        { type: "attachment", ref: "f1", name: "trace.log", mime: "text/plain" },
      ],
      text: "Inspect\nAttachment: /tmp/staged/trace.log",
      attachments: { f1: "/tmp/staged/trace.log" },
    };
    expect(composeInputText(request.parts, request.attachments, agy.forms.terminal?.references)).toBe(request.text);
    const s = input.prompt!(ctx(), request);
    expect(acts(s.step(obs(screen("ready"))))).toEqual(["paste:Inspect\nAttachment: /tmp/staged/trace.log", "keys:enter"]);
  });

  test("a slash command that stays in the input box (the completion menu took Enter) gets Enter again", () => {
    const s = input.command!(ctx(), { input_id: "c1", name: "compact" } as never);
    expect(acts(s.step(obs(screen("ready"))))).toEqual(["paste:/compact", "keys:enter"]);
    const typed = edited("draft", [/draft text that stays/, "/compact"]);
    expect(s.step(obs(typed)).type).toBe("wait");
    clock += 1000;
    expect(acts(s.step(obs(typed)))).toEqual(["keys:enter"]);
  });
});

describe("never a key that does something else when idle", () => {
  test("interrupt: Esc only while working (or on a dialog it waits on); idle gives not_working without a key (Ctrl-C twice quits, Esc twice opens the rewind view)", () => {
    const idle = input.interrupt!(ctx(), { turn: "t1" } as never).step(obs(screen("ready"), status("idle")));
    expect(idle.type === "abort" && idle.abort.reason).toBe("not_working");
    expect(acts(input.interrupt!(ctx(), { turn: "t1" } as never).step(obs(screen("working"), status("working"))))).toEqual(["keys:escape"]);
    expect(acts(input.interrupt!(ctx(), { turn: "t1" } as never).step(obs(screen("permission"), status("blocked"))))).toEqual(["keys:escape"]);
  });

  test("exit on an idle agent types /exit; no Esc, no Ctrl-C", () => {
    const s = input.exit!(ctx());
    expect(
      run(s, [
        [screen("ready"), status("idle")],
        [screen("ready"), status("idle")],
      ]).done,
    ).toEqual(["paste:/exit", "keys:enter"]);
  });

  test("a rewind refuses while the agent works, with a draft in the box, or with a dialog open; nothing is typed", () => {
    const removed = [{ id: "t2", pos: 2, initiator: { kind: "user" }, status: "completed", started_at: "", prompt: "Reply with exactly: two" } as Turn & { prompt: string }];
    for (const [s, extra, reason] of [
      [screen("working"), status("working"), "not_idle"],
      [screen("draft"), status("idle"), "input_draft"],
      [screen("permission"), status("blocked"), "dialog_open"],
    ] as const) {
      const step = input.rewind!(ctx(), { to: "t2", files: "keep", removed } as never).step(obs(s, extra));
      expect(step.type === "abort" && step.abort.reason).toBe(reason);
    }
    // A fork does not either: it would leave the conversation the user was in.
    const fork = input.fork!(ctx()).step(obs(screen("working"), status("working")));
    expect(fork.type === "abort" && fork.abort.reason).toBe("not_idle");
  });
});

describe("the rewind and the fork", () => {
  const removed = [{ id: "t2", pos: 2, initiator: { kind: "user" }, status: "completed", started_at: "", prompt: "Reply with exactly: two" } as Turn & { prompt: string }];

  test("/rewind, ↑ until the turn's prompt is selected, Enter; the prompt given back is cleared, then the resend typed", () => {
    const s = input.rewind!(ctx(), { to: "t2", files: "keep", removed, resend: text("Reply with exactly: edited") } as never);
    const { done } = run(s, [
      [screen("ready"), status("idle")],
      [screen("ready"), status("idle")],
      selecting("(current)"),
      selecting("Reply with exactly: two"),
      screen("rewound"),
      screen("rewound"),
      screen("ready"),
      screen("ready"),
    ]);
    expect(done).toEqual(["paste:/rewind", "keys:enter", "keys:up", "keys:enter", "keys:ctrl+u", "paste:Reply with exactly: edited", "keys:enter"]);
  });

  test("a turn not in the rewind view is not rewound to", () => {
    const other = [{ ...removed[0]!, prompt: "Something else" }];
    const s = input.rewind!(ctx(), { to: "t2", files: "keep", removed: other } as never);
    run(s, [[screen("ready"), status("idle")], [screen("ready"), status("idle")], selecting("(current)"), selecting("Reply with exactly: two"), selecting("Reply with exactly: one")]);
    // At the top the selection no longer moves: the turn is not in the view.
    clock += 5_000;
    const last = s.step(obs(selecting("Reply with exactly: one")));
    expect(last.type === "abort" && last.abort.reason).toBe("unexpected");
  });

  test("the plan: the conversation only, and the prompt back", () => {
    expect(rewindPlan(removed)).toEqual({ files: ["keep"], returns_text: "Reply with exactly: two" });
  });

  test("/fork, then agy says it forked", () => {
    const s = input.fork!(ctx());
    const { done, last } = run(s, [[screen("ready"), status("idle")], [screen("ready"), status("idle")], screen("forked")]);
    expect(done).toEqual(["paste:/fork", "keys:enter"]);
    expect(last.type).toBe("done");
  });
});

describe("answers", () => {
  test("DialogGone: a permission request no longer on screen, or another call's, is never answered", () => {
    const perm = interaction("permission", optionsOf("permission"), { subject: { input: { CommandLine: "touch allowed.txt" } } });
    const yes = perm.options.find((o) => o.kind === "allow_once")!;
    const gone = input.respond!(ctx(), { interaction: perm, option: yes.id });
    expect(gone.step(obs(screen("ready"))).type).toBe("wait");
    const step = gone.step(obs(screen("ready"), { timed_out: true }));
    expect(step.type === "abort" && step.abort.reason).toBe("dialog_gone");
    // The request shown: the option's number; once it closed, done.
    const s = input.respond!(ctx(), { interaction: perm, option: yes.id });
    expect(run(s, [screen("permission"), screen("permission")]).done).toEqual(["keys:1"]);
    expect(s.step(obs(screen("working"))).type).toBe("done");
    // Another call's request: not this interaction's.
    const another = input.respond!(ctx(), { interaction: { ...perm, subject: { input: { CommandLine: "rm -rf build" } } }, option: yes.id });
    const step3 = another.step(obs(screen("permission")));
    expect(step3.type === "abort" && step3.abort.reason).toBe("dialog_gone");
    // A question on screen instead: never answered as the request.
    const other = input.respond!(ctx(), { interaction: perm, option: yes.id });
    expect(other.step(obs(screen("question"))).type).toBe("wait");
  });

  test("an option that saves a rule needs allow_persist; no ends the turn, and nothing else is typed (the dialog takes no reason)", () => {
    const perm = interaction("permission", optionsOf("permission"));
    const always = perm.options.find((o) => o.persists)!;
    const refused = run(input.respond!(ctx(), { interaction: perm, option: always.id }), [screen("permission"), screen("permission")]);
    expect(refused.last.type === "abort" && refused.last.abort.reason).toBe("persist_not_confirmed");
    expect(run(input.respond!(ctx(), { interaction: perm, option: always.id, allow_persist: true }), [screen("permission"), screen("permission")]).done).toEqual(["keys:3"]);
    const deny = perm.options.find((o) => o.kind === "deny")!;
    const s = input.respond!(ctx(), { interaction: perm, option: deny.id, reason: "not now" });
    expect(run(s, [screen("permission"), screen("permission"), [screen("ready"), status("idle")], [screen("ready"), status("idle")]]).done).toEqual(["keys:4"]);
    expect(agy.capabilities["interaction.permission@1"]?.params).toEqual({ accepts_reason: false, subagent_source: "screen_only" });
  });

  test("the plan review: y or n in the panel; telling agy what to change is n, then the feedback as the next message once agy is free, the client's", () => {
    const plan = interaction("plan_approval", [
      { id: "approve", label: "Approve", kind: "allow_once" },
      { id: "reject", label: "Reject", kind: "deny" },
      { id: "tell_agy_what_to_change", label: "Tell agy what to change", kind: "deny", requires_text: true },
    ]);
    const after: [ScreenSnapshot, Partial<Observation>][] = [
      [screen("working"), status("working")],
      [screen("ready"), status("idle")],
    ];
    expect(run(input.respond!(ctx(), { interaction: plan, option: "approve" }), [screen("review-panel"), ...after]).done).toEqual(["keys:y"]);
    const plain = run(input.respond!(ctx(), { interaction: plan, option: "reject" }), [screen("review-panel"), ...after]);
    expect([plain.done, plain.last]).toEqual([["keys:n"], { type: "done" }]);
    // agy answers the rejection itself (`[Rejected] <file>`); the feedback waits until that turn is over.
    const feedback = run(input.respond!(ctx(), { interaction: plan, option: "tell_agy_what_to_change", reason: "Use a table instead" }), [
      screen("review-panel"),
      ...after,
      [screen("working"), status("working")],
    ]);
    expect(feedback.done).toEqual(["keys:n", "paste:Use a table instead", "keys:enter"]);
    // The bridge stores the text with the answer, so the message that delivers it is the client's.
    expect(feedback.last).toEqual({ type: "done", sent: { text: "Use a table instead" } });
    // The feedback goes by the option (`requires_text`), not by a capability parameter.
    expect(agy.capabilities["interaction.plan_approval@1"]).toEqual({ requires: ["screen", "terminal.write", "input:respond"] });
  });

  test.each(["decline", "cancel"] as const)("%s checks the live question and escapes once", (action) => {
    const shown = screen("question");
    const path = join(import.meta.dir, "../../../fixtures/agy", TESTED_VERSIONS.at(-1)!, "question/screens/002-question.json");
    const recorded = JSON.parse(readFileSync(path, "utf8")) as ScreenSnapshot;
    const card = interaction("question", [], { questions: parseScreen(shown).dialog!.questions! });
    const respond = () => input.respond!(ctx(), { interaction: card, action });
    for (const picker of [shown, recorded]) {
      const reply = respond();
      expect(acts(reply.step(obs(picker)))).toEqual(["keys:escape"]);
      expect(reply.step(obs(picker)).type).toBe("wait");
      expect(reply.step(obs(screen("ready"))).type).toBe("done");
    }
    for (const other of [edited("question", [/prefer/, "dislike"]), edited("question", [/2\. Blue/, "2. Green"]), screen("question-1-of-2"), screen("ready")]) {
      expect(respond().step(obs(other))).toMatchObject({ type: "abort", abort: { reason: "dialog_gone" } });
    }
    expect(respond().step(obs(shown, { local_active: true }))).toMatchObject({ type: "abort", abort: { reason: "local_input" } });
    expect(respond().step(obs(edited("question", [/esc Skip/, "esc Interrupt"])))).toMatchObject({ type: "abort", abort: { reason: "capability_missing" } });
  });

  // Two questions as agy shows them: `esc Skip` skips the one on screen and shows the next; skipping the last submits.
  const firstOfTwo = screen("question-1-of-2");
  const secondOfTwo = edited(
    "question-1-of-2",
    [/^Question 1\/2: Which color do you prefer\?/, "Question 2/2: Which pet do you prefer?"],
    [/^> 1\. Red$/, "> 1. Cat"],
    [/^ {2}2\. Blue$/, "  2. Dog"],
    [/→ Next · enter Select/, "← Back · enter Submit All"],
  );
  const twoQuestions = interaction("question", [], {
    questions: [parseScreen(firstOfTwo).dialog!.questions![0]!, { ...parseScreen(secondOfTwo).dialog!.questions![0]!, id: "q2" }],
  });

  test.each(["decline", "cancel"] as const)("%s skips every question of a set, one Escape each after checking it", (action) => {
    const reply = input.respond!(ctx(), { interaction: twoQuestions, action });
    expect(acts(reply.step(obs(firstOfTwo)))).toEqual(["keys:escape"]);
    expect(reply.step(obs(firstOfTwo)).type).toBe("wait");
    expect(acts(reply.step(obs(secondOfTwo)))).toEqual(["keys:escape"]);
    expect(reply.step(obs(secondOfTwo)).type).toBe("wait");
    expect(reply.step(obs(screen("ready"))).type).toBe("done");
    // A frame between two questions is waited out; the set is not closed until the last question was skipped.
    const between = input.respond!(ctx(), { interaction: twoQuestions, action });
    expect(acts(between.step(obs(firstOfTwo)))).toEqual(["keys:escape"]);
    expect(between.step(obs(screen("ready"))).type).toBe("wait");
    expect(acts(between.step(obs(secondOfTwo)))).toEqual(["keys:escape"]);
    expect(between.step(obs(screen("ready"))).type).toBe("done");
    // The next question must be the set's next one, checked like the first.
    const other = input.respond!(ctx(), { interaction: twoQuestions, action });
    expect(acts(other.step(obs(firstOfTwo)))).toEqual(["keys:escape"]);
    expect(other.step(obs(edited("question-1-of-2", [/^Question 1\/2: Which color do you prefer\?/, "Question 2/2: Which color do you prefer?"])))).toMatchObject({
      type: "abort",
      abort: { reason: "dialog_gone" },
    });
  });

  test("a question without an answer is skipped with Escape after checking it; the others are answered", () => {
    const skipFirst = run(input.respond!(ctx(), { interaction: twoQuestions, answers: [{ question: "q2", options: ["dog"] }] }), [
      firstOfTwo,
      firstOfTwo,
      secondOfTwo,
      secondOfTwo,
      [screen("working"), status("working")],
      [screen("working"), status("working")],
    ]);
    expect(skipFirst.done).toEqual(["keys:escape", "keys:2"]);
    const skipLast = run(input.respond!(ctx(), { interaction: twoQuestions, answers: [{ question: twoQuestions.questions![0]!.id, options: ["red"] }] }), [
      firstOfTwo,
      firstOfTwo,
      secondOfTwo,
      secondOfTwo,
      [screen("working"), status("working")],
      [screen("working"), status("working")],
    ]);
    expect(skipLast.done).toEqual(["keys:1", "keys:escape"]);
    // No Escape on a question the set does not hold.
    const changed = edited("question-1-of-2", [/^Question 1\/2: Which color do you prefer\?/, "Question 1/2: Which color do you dislike?"]);
    expect(run(input.respond!(ctx(), { interaction: twoQuestions, answers: [{ question: "q2", options: ["dog"] }] }), [changed, changed]).last).toMatchObject({
      type: "abort",
      abort: { reason: "dialog_gone" },
    });
  });

  test("questions: an option's number; several choices toggled, then → or Enter after the last; free text after Write-in", () => {
    const one = interaction("question", [], {
      questions: [
        {
          id: "q1",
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
    expect(
      run(input.respond!(ctx(), { interaction: one, answers: [{ question: "q1", options: ["blue"] }] }), [
        screen("question"),
        screen("question"),
        screen("question"),
        [screen("working"), status("working")],
        [screen("working"), status("working")],
      ]).done,
    ).toEqual(["keys:2"]);
    const multi = interaction("question", [], {
      questions: [
        {
          id: "q1",
          text: "Which fruits do you like?",
          mode: "multi",
          options: [
            { id: "apple", label: "Apple" },
            { id: "pear", label: "Pear" },
            { id: "plum", label: "Plum" },
          ],
          allow_other: true,
        },
      ],
    });
    expect(
      run(input.respond!(ctx(), { interaction: multi, answers: [{ question: "q1", options: ["apple", "plum"] }] }), [
        screen("question-multi"),
        screen("question-multi"),
        screen("question-multi"),
        [screen("working"), status("working")],
        [screen("working"), status("working")],
      ]).done,
    ).toEqual(["keys:1,3,enter"]);
    const free = interaction("question", [], { questions: [{ id: "q1", text: "Which color do you prefer?", mode: "single", options: [{ id: "red", label: "Red" }], allow_other: true }] });
    expect(run(input.respond!(ctx(), { interaction: free, answers: [{ question: "q1", text: "green" }] }), [screen("question"), screen("question"), screen("question")]).done).toEqual([
      "keys:3",
      "delay",
      "paste:green",
      "delay",
      "keys:enter",
    ]);
  });

  test("the folder trust screen: trusting writes the configuration and needs allow_persist", () => {
    const trust = interaction("dialog", optionsOf("trust"));
    const yes = trust.options.find((o) => o.persists)!;
    const refused = run(input.respond!(ctx(), { interaction: trust, option: yes.id }), [screen("trust"), screen("trust")]);
    expect(refused.last.type === "abort" && refused.last.abort.reason).toBe("persist_not_confirmed");
    expect(run(input.respond!(ctx(), { interaction: trust, option: yes.id, allow_persist: true }), [screen("trust"), screen("trust")]).done).toEqual(["keys:enter"]);
  });
});

describe("settings", () => {
  test("the agent mode: Shift+Tab one press at a time until the status line shows it", () => {
    const s = input.set_config!(ctx([{ id: "mode", value: "auto" }]), { id: "mode", value: "default" });
    const { done } = run(s, [inMode("auto"), inMode("auto"), inMode("plan"), inMode("plan"), inMode("default")]);
    expect(done).toEqual(["keys:shift+tab", "keys:shift+tab"]);
  });

  test("the model and the effort are not changed in the running agent (/model and /effort write the user's default): they restart it", () => {
    const step = input.set_config!(ctx([{ id: "effort", value: "low" }]), { id: "effort", value: "medium" }).step(obs(screen("ready")));
    expect(step.type === "abort" && step.abort.reason).toBe("unexpected");
    const model = agy.capabilities["session.config@1"];
    expect(model?.requires).toEqual(["terminal.write", "screen", "input:set_config"]);
  });
});

describe("in the bridge", () => {
  const open = async (world: World, id: string) => {
    const session = await world.open({ id, agent: "agy", agent_version: "1.5.21", terminal: { writable: true, cols: 100, rows: 30, screen: true } });
    await world.output(session, "\x1b]7501;state=idle:app=antigravity\x07");
    await world.screen(session, screen("ready"));
    return session;
  };

  test("a residual queue after the promotion key stays promoted across reattachment", async () => {
    const world = new World({ adapters: [agy] });
    const session = await open(world, "00000000-0000-7000-8000-000000000003");
    const client = await world.connect("phone");
    await client.subscribe(session);
    await world.output(session, "\x1b]7501;state=working:app=antigravity\x07");
    await world.screen(session, screen("working"));
    await client.call("session/prompt", { session, input_id: "a", parts: [{ type: "text", text: "河岸记录" }] });
    const lines = ["▸ 河岸记录 (alt+m to send immediately)", "─".repeat(100), ">", "─".repeat(100), "  Press up to edit queued messages"];
    const queued = { lines, cols: 100, rows: lines.length, cursor: { row: 2, col: 2 } };
    await world.screen(session, queued);
    await client.call("input/send_now", { session, input_id: "a" });
    expect(world.typed(session)).toEndWith("\x1bm");
    const next = world.restart();
    await next.open({ ...world.specs.get(session)!, reattach: { run: client.snapshot(session).session.run!.id } });
    await next.screen(session, queued);
    const desk = await next.connect("desk");
    expect((await desk.subscribe(session)).inputs).toMatchObject([{ id: "a", native: true, state: "sending" }]);
    expect(next.typed(session)).toBe("");
  });

  test("a setting relaunch keeps the same active session unless launching fails", async () => {
    const terminal = { writable: true, cols: 100, rows: 30, screen: true };
    for (const ok of [true, false]) {
      const world = new World({
        adapters: [agy],
        config: {
          lifecycle: { agents: [{ id: "agy", version: "1.5.21", config: [{ id: "mode", category: "mode", label: "Agent mode", value_source: "launch", settable: true, applies: "now" }] }] },
        },
        launch: () => (ok ? { ok, terminal } : { ok, reason: "agent missing" }),
      });
      const session = await world.open({ id: "relaunch", agent: "agy", agent_version: "1.5.21", native_id: "conversation", terminal });
      await world.output(session, "\x1b]7501;state=idle:app=antigravity\x07");
      await world.screen(session, inMode("auto"));
      const phone = await world.connect("phone");
      const first = await phone.subscribe(session);
      expect(first.session.config?.find((option) => option.id === "effort")?.value).toBe("low");
      const request = phone.send({ method: "session/set_config", params: { session, id: "effort", value: "medium" } });
      await world.settle();
      await world.bridge.closeSession(session, "exited");
      await world.settle();
      expect(world.launches.at(-1)?.args).toEqual(["--conversation", "conversation", "--model", "gemini-4-neon-medium", "--mode", "auto"]);
      expect(phone.answers.get(request)?.ok).toBe(ok);
      const after = phone.snapshot(session);
      expect(after.session.state.presence).toBe(ok ? "live" : "exited");
      const updates = await world.store.readEvents(session, first.cursor.epoch, { from: first.cursor.seq + 1 });
      const presences = updates.flatMap(({ event }) => {
        const e = knownEvent(event);
        return e?.type === "session_updated" && e.patch.state ? [e.patch.state.presence] : [];
      });
      expect(presences).toContain("starting");
      if (ok) {
        expect(presences).not.toContain("exited");
        expect(after.session.config?.find((option) => option.id === "effort")?.value).toBe("medium");
      }
    }
  });

  test("agy keeps bypass across screen status, resume and effort relaunch until a switch to plan succeeds", async () => {
    const terminal = { writable: true, cols: 100, rows: 30, screen: true };
    let fail = false;
    const world = new World({
      adapters: [agy],
      config: {
        lifecycle: {
          agents: [
            {
              id: "agy",
              version: "1.5.21",
              config: [{ id: "mode", category: "mode", label: "Agent mode", value: "bypass", value_source: "launch", settable: true, applies: "now" }],
            },
          ],
        },
      },
      launch: () => ({ ok: !fail, terminal }),
    });
    const phone = await world.connect("phone");
    const created = (await phone.call("session/create", { agent: "agy", idempotency_key: "create-bypass", config: { mode: "bypass" } })) as { session: { id: string } };
    const session = created.session.id;
    expect(world.launches.at(-1)?.args).toEqual(["--dangerously-skip-permissions"]);
    await world.hook("agy", { hookEventName: "SessionStart", conversationId: "conv-bypass", lastUserInput: "hi" }, session);
    await world.output(session, "\x1b]7501;state=idle:app=antigravity\x07");
    // Real agy --dangerously-skip-permissions draws `auto ·` on its status line.
    await world.screen(session, inMode("auto"));
    const sub = await phone.subscribe(session);
    expect(sub.session.config?.find((option) => option.id === "mode")).toMatchObject({ value: "bypass", applies: "restart" });

    await world.bridge.closeSession(session, "exited");
    await world.settle();
    fail = true;
    expect(await phone.fails("session/resume", { session, idempotency_key: "failed-plan", config: { mode: "plan" } })).toBe("launch_failed");
    fail = false;
    await phone.call("session/resume", { session, idempotency_key: "resume-bypass" });
    expect(world.launches.at(-1)?.args).toEqual(["--conversation", "conv-bypass", "--dangerously-skip-permissions"]);
    await world.output(session, "\x1b]7501;state=idle:app=antigravity\x07");
    await world.screen(session, inMode("auto"));
    expect(phone.snapshot(session).session.config?.find((option) => option.id === "mode")?.value).toBe("bypass");

    // Changing effort relaunches with --dangerously-skip-permissions preserved.
    const effortReq = phone.send({ method: "session/set_config", params: { session, id: "effort", value: "medium" } });
    await world.settle();
    await world.bridge.closeSession(session, "exited");
    await world.settle();
    expect(world.launches.at(-1)?.args).toEqual(["--conversation", "conv-bypass", "--model", "gemini-4-neon-medium", "--dangerously-skip-permissions"]);
    expect(phone.answers.get(effortReq)?.ok).toBe(true);

    // Switching mode from bypass to plan relaunches with --mode plan (without --dangerously-skip-permissions).
    await world.output(session, "\x1b]7501;state=idle:app=antigravity\x07");
    await world.screen(session, inMode("auto"));
    const modeReq = phone.send({ method: "session/set_config", params: { session, id: "mode", value: "plan" } });
    await world.settle();
    await world.bridge.closeSession(session, "exited");
    await world.settle();
    expect(world.launches.at(-1)?.args).toEqual(["--conversation", "conv-bypass", "--model", "gemini-4-neon-medium", "--mode", "plan"]);
    expect(phone.answers.get(modeReq)?.ok).toBe(true);
  });

  test("keys wait while the local user types; they go once the local user stopped", async () => {
    const world = new World({ adapters: [agy] });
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

  test("a permission request answered by a client: its number, and the terminal's dialog closes", async () => {
    const world = new World({ adapters: [agy] });
    const session = await open(world, "00000000-0000-7000-8000-000000000002");
    const phone = await world.connect("phone");
    await phone.subscribe(session);
    await world.output(session, "\x1b]7501;state=blocked:kind=permission:app=antigravity:msg=QXBwcm92ZSBCYXNoOiB0b3VjaCBhbGxvd2VkLnR4dA==\x07");
    await world.screen(session, screen("permission"));
    const shown = phone.snapshot(session).interactions.find((i) => i.kind === "permission")!;
    expect(shown.answerable).toContain("client");
    expect(shown.options.map((o) => o.kind)).toEqual(["allow_once", "allow_session", "allow_always", "deny"]);
    const yes = shown.options.find((o) => o.kind === "allow_once")!;
    const asked = phone.send({ method: "interaction/respond", params: { session, interaction: shown.id, occurrence: shown.occurrence, option: yes.id } });
    await world.settle();
    expect(world.typed(session)).toEndWith("1");
    await world.output(session, "\x1b]7501;state=working:app=antigravity\x07");
    await world.screen(session, screen("working"));
    expect(phone.answers.get(asked)?.ok).toBe(true);
    expect(phone.snapshot(session).interactions.find((i) => i.id === shown.id)?.resolution?.by.route).toBe("client");
  });
});

test("a changed list invalidates the native position before a stop", () => {
  const task = { id: "conversation/task-2", kind: "shell", command: "second", stoppable: true };
  const context = { ...ctx(), session: { ...ctx().session, state: { background: { tasks: [task, { ...task, id: "conversation/task-3" }] } } } } as InputContext;
  const strategy = input.background_stop!(context, { task });
  const ready = screen("ready");
  expect(acts(strategy.step(obs(ready)))).toEqual(["type:/tasks"]);
  const view = (lines: string[]) => obs({ ...ready, lines }, { screen_changed: true, screen_state: { input: { ready: true, empty: false, text: "/tasks" } } });
  expect(acts(strategy.step(view(["> /tasks", "> /tasks  View background tasks"])))).toEqual(["keys:enter"]);
  const menu = (name: string) => view(["Tasks", "Agent Backgrounded", "> ● [10:21:00] first running", `● [10:21:01] ${name} running`, "Keyboard: ↑/↓ Navigate  k Kill Task"]);
  expect(acts(strategy.step(menu("second")))).toEqual(["keys:down"]);
  expect(strategy.step(menu("second")).type).toBe("wait");
  expect(acts(strategy.step(menu("different")))).toEqual(["keys:escape"]);
  expect(strategy.step(obs(ready, { screen_changed: true }))).toMatchObject({ type: "abort", abort: { reason: "invalid_target" } });
  const duplicate = structuredClone(context);
  duplicate.session.state.background!.tasks!.push({ ...task });
  expect(input.background_stop!(duplicate, { task }).step(obs(ready)).type).toBe("abort");
});

test("the queue setting swaps Enter and Alt+M, and the footer identifies the whole group", () => {
  const settings = agy.settings!;
  const facts = settings.facts('{"queuedMessages":"send-immediately"}');
  const context = { ...ctx(), facts };
  const snapshot = screen("working");
  expect(run(input.prompt!(context, { ...text("A"), queue: true }), [snapshot]).done).toEqual(["paste:A", "keys:alt+m"]);
  expect(run(input.steer!(context, text("B")), [snapshot]).done).toEqual(["paste:B", "keys:enter"]);
  expect(run(input.prompt!(context, text("idle")), [snapshot]).done).toEqual(["paste:idle", "keys:enter"]);
  const lines = [...snapshot.lines];
  lines.splice(lines.findIndex((l) => /^>($| )/.test(l) && !l.includes("Run")) - 1, 0, "▸ A", "▸ B (alt+m to send immediately)");
  expect(parseScreen({ ...snapshot, lines }).queue).toMatchObject({ rows: ["A", "B"], promote: ["alt+m"] });
  expect(settings.facts("invalid")).toEqual({ agy_submit: "queue" });
});

test("an image can be cleared after interruption but Escape cannot safely recall it mid-turn", () => {
  const draft = screen("draft");
  const lines = [...draft.lines];
  const top = lines.findIndex((l) => l.startsWith("> draft")) - 1;
  expect(top).toBeGreaterThan(1);
  lines.splice(top - 2, 2, "  ⎿  Interrupted · What should Antigravity CLI do instead?", "  ▸ 📎 1 media attached (file, 68 B, image/png)  (ctrl+o to expand)");
  const returned = { ...draft, lines };
  const media = { images: 1, plain: ["draft text that stays"], texts: ["draft text that stays /tmp/pic.png"] };
  const cancel = input.editQueue!(ctx(), { action: "cancel", ...media });
  expect(cancel.step(obs(screen("working")))).toMatchObject({ type: "abort", abort: { reason: "input_not_editable" } });
  const release = input.editQueue!(ctx(), { action: "return", ...media });
  expect(release.step(obs(screen("working"))).type).toBe("wait");
  expect(acts(release.step(obs(returned)))).toEqual(["keys:escape"]);
  expect(acts(release.step(obs(draft)))).toEqual(["keys:ctrl+u"]);
  expect(release.step(obs(screen("ready"))).type).toBe("done");
});

// Sanitized composer rows from the live 100-column Chinese queue recording.
test("a wrapped Chinese preview still belongs to the submitted input", () => {
  const lines = [
    "▸ 先别急着合并，把刚才说的三处都改完以后再跑一遍完整的检查，然后把结... (alt+m to send immediately)",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    ">",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "  Press up to edit queued messages                                          auto · Gemini Neon · low",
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
    "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
    "> ↑ 40 more lines",
    "  - part 040 sample words for a very long input",
    "  - part 041 sample words for a very long input",
    "  - part 042 sample words for a very long input",
    "  - part 043 sample words for a very long input",
    "  - part 044 sample words for a very long input",
    "  - part 045 sample words for a very long input",
    "  - part 046 sample words for a very long input",
    "  - part 047 sample words for a very long input",
    "  - part 048 sample words for a very long input",
    "  - part 049 sample words for a very long input",
    "  - part 050 sample words for a very long input",
    "  - part 051 sample words for a very long input",
    "  - part 052 sample words for a very long input",
    "  - part 053 sample words for a very long input",
    "  - part 054 sample words for a very long input",
    "  - part 055 sample words for a very long input",
    "  - part 056 sample words for a very long input",
    "  - part 057 sample words for a very long input",
    "  - part 058 sample words for a very long input",
    "  - part 059 sample words for a very long input",
    "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
    "esc to cancel                                          auto · Gemini Neon · low",
  ];
  const snapshot = { lines, cols: 110, rows: lines.length, cursor: { row: lines.length - 3, col: 56 } };
  const draft = obs(snapshot);
  const full = `test this text${Array.from({ length: 59 }, (_, i) => `\n- part ${String(i + 1).padStart(3, "0")} sample words for a very long input`).join("")}`;
  expect(recalledDraft([full], {}).step(draft).type).toBe("do");
  expect(recalledDraft(["wrong"], {}).step(draft).type).toBe("abort");
});

// agy 1.6.5 replaces the model status with a queue hint during a foreground command.
test("the next input can follow a queue acknowledgement without waiting for the sign-in timeout", () => {
  const lines = [
    "⣾ Running command...",
    "▸ MSG16: remember nothing, just keep this text.... (alt+m to send immediately)",
    "─".repeat(100),
    ">",
    "─".repeat(100),
    "  Press up to edit queued messages                                          auto · Gemini Neon · low",
  ];
  const snapshot = { lines, cols: 100, rows: lines.length, cursor: { row: 3, col: 2 } };
  expect(run(input.prompt!(ctx(), { ...text("next"), queue: true }), [snapshot]).done).toEqual(["paste:next", "keys:enter"]);
  expect(run(input.steer!(ctx(), { ...text("now"), turn: "t1" } as never), [snapshot]).done).toEqual(["paste:now", "keys:alt+m"]);
});

// The 200-line recording repainted after as few as two lines of a batch had been erased.
test("partial redraws do not exhaust the key budget or acknowledge a nonempty composer", () => {
  const lines = Array.from({ length: 200 }, (_, i) => `- MSG200 item ${i}: keep this exact text, it is number ${i}`);
  const edit = recalledDraft([lines.join("\n")], {});
  let keys = 0;
  for (let end = 200; end > 0; end -= 2) {
    const input = { ready: true, empty: false, ...(end > 15 && { clipped: true as const }), text: lines.slice(Math.max(0, end - 15), end).join("\n") };
    const step = edit.step(obs(undefined, { screen_state: { input }, screen_changed: true }));
    expect(["do", "wait"]).toContain(step.type);
    if (step.type === "do") for (const action of step.actions) if (action.type === "keys") keys += action.keys.length;
  }
  expect(keys).toBeLessThanOrEqual(400);
  expect(edit.step(obs(undefined, { screen_state: { input: { ready: true, empty: true } }, screen_changed: true }))).toEqual({ type: "done" });
});
