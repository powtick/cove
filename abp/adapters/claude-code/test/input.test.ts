/**
 * Claude Code's step machines on screens recorded from Claude Code 2.1.322
 * (`test/screens/`, scrubbed copies from the fixtures), and its replies to
 * held hooks.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  type Action,
  composeInputText,
  type HeldHook,
  type HookReply,
  type InputContext,
  inputMatchText,
  type Observation,
  queueTextMatches,
  recalledDraft,
  type Step,
  type TextInputRequest,
} from "@agent-bridge/adapter";
import { World } from "@agent-bridge/conformance";
import type { Answer, AttachmentParams, Interaction, Question, Turn } from "@agent-bridge/protocol";
import type { ScreenSnapshot, StatusReport } from "@agent-bridge/term";

import { claudeCode, HOLD_BUDGET_MS, holdBudgetMs, input, inputPieces, parseScreen, recordedMatchText, reply, TESTED_VERSIONS } from "../src/index.js";
import { composer, wrappedChinese } from "./recall.js";

const screen = (name: string): ScreenSnapshot => JSON.parse(readFileSync(join(import.meta.dir, "screens", `${name}.json`), "utf8")) as ScreenSnapshot;
/** A recorded screen with one line changed. */
const edited = (name: string, from: RegExp, to: string): ScreenSnapshot => {
  const s = screen(name);
  return { ...s, lines: s.lines.map((l) => l.replace(from, to)), styles: [] };
};

let clock = 0;
/** What the bridge would observe on this screen. */
function obs(snapshot: ScreenSnapshot | undefined, extra: Partial<Observation> = {}): Observation {
  clock += 100;
  return { now_ms: clock, timed_out: false, cancelled: false, ...(snapshot ? { screen: snapshot, screen_state: parseScreen(snapshot) } : {}), ...extra };
}
const status = (state: StatusReport["state"]): Partial<Observation> => ({ status: { state } as StatusReport });

const ctx = (extra: Partial<InputContext> = {}): InputContext =>
  ({ profile: { status: "supported", capabilities: {}, withheld: [], diagnostics: [] }, session: { config: [] } as never, interactions: [], ...extra }) as InputContext;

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
    source: { decoder: "claude-code/terminal", decoder_version: "1", channel: "hook" },
    ...extra,
  };
}

describe("typing", () => {
  test("only the paired paste delimiters are removed for comparison, including adjacent pastes", () => {
    const paste = '\n\n<pasted_content id="94b2">\none\ntwo\nthree\nfour\n</pasted_content id="94b2">\n';
    expect(inputMatchText(paste)).toContain("<pasted_content");
    expect(recordedMatchText(paste.trim())).toBe("one two three four");
    expect(recordedMatchText(`before${paste.trimEnd()}`)).toBe("beforeone two three four");
    expect(recordedMatchText(`${paste.trimStart()}\nafter`)).toBe("one two three fourafter");
    expect(recordedMatchText(`before${paste}\nafter`)).toBe("beforeone two three fourafter");
    expect(recordedMatchText(paste + paste)).toBe("one two three fourone two three four");
    expect(recordedMatchText(paste.trim() + paste.trimEnd())).toBe("one two three fourone two three four");
    expect(recordedMatchText((paste + paste).trim())).toBe("one two three fourone two three four");
  });

  test("malformed or incomplete paste frames leave the entire submission intact", () => {
    const paste = '<pasted_content id="6fde">\ntext\n</pasted_content id="6fde">';
    const incomplete = paste.split("</")[0]!;
    for (const literal of [paste.replace("6fde", "ffff"), paste.replaceAll("6fde", "XX"), paste.replaceAll("6fde", "ABCD"), paste.replaceAll("6fde", "12345"), incomplete]) {
      expect(recordedMatchText(literal)).toBe(inputMatchText(literal));
      expect(recordedMatchText(`\n\n${literal}\n`)).toBe(inputMatchText(literal));
    }
    for (const literal of [`before\n${paste}`, `${paste}\nafter`, `${incomplete}\n\n${paste}`, `${paste}\n\n${incomplete}`]) {
      expect(recordedMatchText(literal)).toBe(inputMatchText(literal));
    }
  });

  test("a prompt is pasted and submitted at once; refused while a dialog is open or the input box holds a draft", () => {
    const s = input.prompt!(ctx(), text("Reply with exactly: pong"));
    expect(acts(s.step(obs(screen("ready"))))).toEqual(["paste:Reply with exactly: pong", "keys:enter"]);
    expect(s.step(obs(screen("ready"))).type).toBe("done");
    const blocked = input.prompt!(ctx(), text("hi")).step(obs(screen("permission")));
    expect(blocked).toEqual({ type: "abort", abort: { reason: "dialog_open", message: "a dialog is open" } });
    const trust = input.prompt!(ctx(), text("hi")).step(obs(screen("trust")));
    expect(trust.type === "abort" && trust.abort.reason).toBe("dialog_open");
    const draft = input.prompt!(ctx(), text("hi")).step(obs(edited("ready", /^❯.*$/, "❯ half typed")));
    expect(draft.type === "abort" && draft.abort.reason).toBe("input_draft");
  });

  test("a staged image is pasted alone (only then is it an image), set apart by a typed space; the record's text matches the typed one", () => {
    const request: TextInputRequest = {
      input_id: "in-2",
      parts: [
        { type: "text", text: "What is wrong here?" },
        { type: "image", ref: "u1", mime: "image/png" },
        { type: "file", path: "src/app.ts" },
      ],
      text: "What is wrong here? /path/to/repo/.uploads/u1.png @src/app.ts",
      attachments: { u1: "/path/to/repo/.uploads/u1.png" },
    };
    expect(inputPieces(request).map((p) => `${p.type}:${p.text}`)).toEqual(["paste:What is wrong here?", "type: ", "paste:/path/to/repo/.uploads/u1.png", "paste: @src/app.ts"]);
    expect(inputMatchText(request.text)).toBe(recordedMatchText("What is wrong here? [Image #3] @src/app.ts"));
    expect(inputPieces(text("plain")).map((p) => p.text)).toEqual(["plain"]);
  });

  test("a Windows attachment path matches its image marker and source line", () => {
    const staged = "C:\\Users\\me\\.bridge\\node\\staged\\s1\\abc.jpg";
    const request: TextInputRequest = {
      input_id: "in-win",
      parts: [
        { type: "text", text: "这是什么图？" },
        { type: "image", ref: "u1", mime: "image/jpeg" },
      ],
      text: `这是什么图？ ${staged}`,
      attachments: { u1: staged },
    };
    expect(inputMatchText(request.text)).toBe(recordedMatchText("这是什么图？ [Image #2]"));
    expect(inputMatchText("D:/photos/cat.png")).toBe("");
    expect(inputMatchText("\\\\server\\share\\cat.png")).toBe("");
    expect(inputMatchText("看看 [Image: source: C:\\Users\\me\\cat.png]")).toBe("看看");
    expect(inputMatchText("see C:\\Users\\me\\cat.png here")).toBe("see here");
  });

  test("ordinary files follow the prompt on Attachment lines without @", () => {
    const params = claudeCode.capabilities?.["input.attachments@1"]?.params as AttachmentParams;
    expect(params).toMatchObject({ images: true, files: true, image_max_bytes: 5 * 1024 * 1024 });
    expect(params.image_formats).toContain("image/png");
    expect(params.max_bytes).toBeUndefined();
    expect(params.file_max_bytes).toBeUndefined();
    expect(params.file_formats).toBeUndefined();
    const mixed: TextInputRequest = {
      input_id: "in-3",
      parts: [
        { type: "text", text: "Check" },
        { type: "image", ref: "u1", mime: "image/png" },
        { type: "attachment", ref: "f1", name: "error.log", mime: "text/plain" },
      ],
      text: "Check /tmp/u1.png\nAttachment: /tmp/staged/error.log",
      attachments: { u1: "/tmp/u1.png", f1: "/tmp/staged/error.log" },
    };
    expect(composeInputText(mixed.parts, mixed.attachments, claudeCode.forms.terminal?.references)).toBe(mixed.text);
    expect(inputPieces(mixed).map((p) => `${p.type}:${p.text}`)).toEqual(["paste:Check", "type: ", "paste:/tmp/u1.png", "paste:\nAttachment: /tmp/staged/error.log"]);
    expect(inputMatchText(mixed.text)).toBe(recordedMatchText("Check [Image #1]\nAttachment: /tmp/staged/error.log"));
  });
});

describe("never a key that does something else when idle", () => {
  test("interrupt: Esc only while working; idle gives not_working without a key", () => {
    const idle = input.interrupt!(ctx(), {});
    expect(idle.step(obs(screen("ready"), status("idle")))).toEqual({ type: "abort", abort: { reason: "not_working", message: "the agent is not working" } });
    const busy = input.interrupt!(ctx(), {});
    expect(acts(busy.step(obs(screen("working"))))).toEqual(["keys:escape"]);
    expect(busy.step(obs(screen("working"))).type).toBe("done");
    // A dialog the agent waits on: Esc denies it and interrupts the turn.
    expect(acts(input.interrupt!(ctx(), {}).step(obs(screen("permission"), status("blocked"))))).toEqual(["keys:escape"]);
  });

  test("exit on an idle agent types /exit; no Esc, no Ctrl-C", () => {
    const s = input.exit!(ctx());
    const steps: string[] = [];
    let step = s.step(obs(screen("ready"), status("idle")));
    for (let i = 0; i < 4 && step.type === "do"; i++) {
      steps.push(...acts(step));
      step = s.step(obs(screen("ready"), status("idle")));
    }
    expect(steps).toEqual(["paste:/exit", "keys:enter"]);
    expect(steps.some((a) => /escape|ctrl\+c/.test(a))).toBe(false);
  });

  test("a rewind opens the view with /rewind, never with Esc Esc; it refuses while the agent works", () => {
    const removed: Turn[] = [{ id: "t2", pos: 2, initiator: { kind: "user" }, status: "completed", started_at: "x" } as Turn];
    const s = input.rewind!(ctx(), { to: "t2", files: "keep", removed: [{ ...removed[0]!, prompt: "Overwrite keep.txt so it contains: two" }] });
    expect(acts(s.step(obs(screen("ready"), status("idle"))))).toEqual(["paste:/rewind", "keys:enter"]);
    const working = input.rewind!(ctx(), { to: "t2", files: "keep", removed: [{ ...removed[0]!, prompt: "x" }] }).step(obs(screen("working"), status("working")));
    expect(working.type === "abort" && working.abort.reason).toBe("not_idle");
  });
});

describe("answers", () => {
  const permissionOptions = parseScreen(screen("permission")).dialog!.options.map((o) => ({ id: o.id, label: o.label, kind: o.kind as never, ...(o.persists ? { persists: true } : {}) }));
  const held = (payload: object): HeldHook => ({ id: "h1", identity: { event: "PermissionRequest", native_id: "n" }, payload: payload as never, interaction: "permission-1" });

  test("a permission: through the held hook when there is one; otherwise the option's keys on the dialog", () => {
    const perm = interaction("permission", permissionOptions);
    const yes = permissionOptions.find((o) => o.kind === "allow_once")!;
    const viaHook = input.respond!(ctx(), { interaction: perm, option: yes.id });
    expect(viaHook.step(obs(screen("permission"), { held_hooks: [held({})] }))).toEqual({ type: "do", actions: [{ type: "hook_reply", hook: "h1", decision: { kind: "allow" } }] });
    const byKeys = input.respond!(ctx(), { interaction: perm, option: yes.id });
    expect(acts(byKeys.step(obs(screen("permission"))))).toEqual(["keys:1"]);
    // The dialog closed: done.
    expect(byKeys.step(obs(screen("ready"))).type).toBe("done");
    // Options that change more than this call are always pressed on the dialog, a hook held or not.
    const always = permissionOptions.find((o) => o.persists)!;
    const persisting = input.respond!(ctx(), { interaction: perm, option: always.id, allow_persist: true });
    expect(acts(persisting.step(obs(screen("permission"), { held_hooks: [held({})] })))).toEqual([
      `keys:${parseScreen(screen("permission"))
        .dialog!.options.find((o) => o.id === always.id)!
        .keys.join(",")}`,
    ]);
  });

  test("a lowercase permission footer still allows a reply by key after the hook expires", () => {
    const dialog = edited("permission", /Esc to cancel · Tab to amend/, "tab to amend · esc to cancel");
    expect(parseScreen(dialog).dialog).toEqual(parseScreen(screen("permission")).dialog);
    const deny = permissionOptions.find((o) => o.kind === "deny")!;
    const reply = input.respond!(ctx(), { interaction: interaction("permission", permissionOptions), option: deny.id });
    expect(acts(reply.step(obs(dialog)))).toEqual(["keys:4"]);
  });

  test("DialogGone: a dialog no longer on screen, or another one, is never answered", () => {
    const perm = interaction("permission", permissionOptions);
    const yes = permissionOptions.find((o) => o.kind === "allow_once")!;
    expect(input.respond!(ctx(), { interaction: perm, option: yes.id }).step(obs(screen("ready")))).toEqual({ type: "abort", abort: { reason: "dialog_gone" } });
    const plan = parseScreen(screen("plan")).dialog!;
    const planInteraction = interaction(
      "plan_approval",
      plan.options.map((o) => ({ id: o.id, label: o.label, kind: o.kind as never })),
    );
    const answer = input.respond!(ctx(), { interaction: planInteraction, option: plan.options[0]!.id });
    // The permission dialog is shown, not the plan: none of its options is the plan's.
    const other = answer.step(obs(screen("permission")));
    expect(other.type).toBe("abort");
  });

  test("a plan approval by keys; the option that takes feedback gets the text typed after it", () => {
    const plan = parseScreen(screen("plan")).dialog!;
    const options = plan.options.map((o) => ({ id: o.id, label: o.label, kind: o.kind as never, ...(o.kind === "deny" ? { requires_text: true } : {}) }));
    const feedback = options.find((o) => o.requires_text)!;
    const s = input.respond!(ctx(), { interaction: interaction("plan_approval", options), option: feedback.id, reason: "Use the word revised." });
    expect(acts(s.step(obs(screen("plan"))))).toEqual([`keys:${plan.options.find((o) => o.id === feedback.id)!.keys[0]}`, "paste:Use the word revised.", "keys:enter"]);
  });

  test("the folder trust dialog: the option that trusts writes configuration and needs allow_persist", () => {
    const trust = parseScreen(screen("trust")).dialog!;
    const options = trust.options.map((o) => ({ id: o.id, label: o.label, kind: o.kind as never, ...(o.persists ? { persists: true } : {}) }));
    const yes = options.find((o) => o.persists)!;
    expect(input.respond!(ctx(), { interaction: interaction("dialog", options), option: yes.id }).step(obs(screen("trust")))).toEqual({ type: "abort", abort: { reason: "persist_not_confirmed" } });
    expect(acts(input.respond!(ctx(), { interaction: interaction("dialog", options), option: yes.id, allow_persist: true }).step(obs(screen("trust"))))).toEqual([
      `keys:${trust.options.find((o) => o.id === yes.id)!.keys.join(",")}`,
    ]);
  });

  test("a form: each value typed into its field; Accept only once the buttons are selected (keys before that are lost)", () => {
    const form = interaction("form", [], {
      fields: [
        { id: "name", label: "Name", type: "string", required: true },
        { id: "count", label: "Count", type: "integer" },
      ],
    });
    const s = input.respond!(ctx(), { interaction: form, values: { name: "Ada", count: 3 } });
    expect(acts(s.step(obs(screen("form"))))).toEqual(["type:Ada", "keys:down", "type:3", "keys:down"]);
    expect(s.step(obs(screen("form"))).type).toBe("wait");
    const filled = edited("form", /^ {2}❯ \* Name: Type something…/, "    ✔ Name: Ada");
    const buttons = { ...filled, lines: filled.lines.map((l) => l.replace(/^ {4}Accept {4}Decline/, "  ❯ Accept    Decline")) };
    expect(acts(s.step(obs(buttons)))).toEqual(["keys:enter"]);
    expect(s.step(obs(screen("ready"))).type).toBe("done");
  });
});

describe("settings", () => {
  test("the permission mode: Shift+Tab one press at a time until the status line shows it", () => {
    const s = input.set_config!(ctx(), { id: "mode", value: "acceptEdits" });
    const ready = screen("ready");
    expect(parseScreen(ready).observed?.mode).toBe("default");
    expect(acts(s.step(obs(ready)))).toEqual(["keys:shift+tab"]);
    // Not shown yet: wait, no second press.
    expect(s.step(obs(ready)).type).toBe("wait");
    expect(s.step(obs(screen("accept-edits"))).type).toBe("done");
    const unknown = input.set_config!(ctx(), { id: "mode", value: "bypassPermissions" }).step(obs(ready));
    expect(unknown.type === "abort" && unknown.abort.reason).toBe("unexpected");
    const bypassCtx = ctx({
      session: {
        config: [
          {
            id: "mode",
            category: "mode",
            label: "Permission mode",
            value: "default",
            value_source: "screen",
            choices: ["default", "acceptEdits", "plan", "auto", "bypassPermissions"].map((value) => ({ value })),
            settable: true,
            applies: "now",
          },
        ],
      } as never,
    });
    const toBypass = input.set_config!(bypassCtx, { id: "mode", value: "bypassPermissions" });
    expect(acts(toBypass.step(obs(ready)))).toEqual(["keys:shift+tab"]);
    const bypassScreen: ScreenSnapshot = {
      ...ready,
      lines: ready.lines.map((line) => (line.includes("manual mode on") ? "⏵⏵ bypass permissions on (shift+tab to cycle)" : line)),
    };
    expect(toBypass.step(obs(bypassScreen)).type).toBe("done");
  });

  test("the effort for this session only: the /model picker, then s (Enter would save the default)", () => {
    const picker = (level: string): ScreenSnapshot =>
      ({
        cols: 100,
        rows: 30,
        lines: ["   Select model", `   ◐ ${level} effort ←/→ to adjust`, "", "   Enter to set as default · s to use this session only · Esc to cancel"],
        cursor: { row: 0, col: 0 },
      }) as ScreenSnapshot;
    const s = input.set_config!(
      ctx({ session: { config: [{ id: "effort", category: "effort", label: "Effort", value: "high", value_source: "reported", settable: true, applies: "now" }] } as never }),
      { id: "effort", value: "medium" },
    );
    expect(acts(s.step(obs(screen("ready"))))).toEqual(["paste:/model", "keys:enter"]);
    expect(s.step(obs(screen("ready"))).type).toBe("wait");
    expect(acts(s.step(obs(picker("High"))))).toEqual(["keys:left"]);
    expect(s.step(obs(picker("High"))).type).toBe("wait");
    expect(acts(s.step(obs(picker("Medium"))))).toEqual(["keys:s"]);
    // A conversation cached at the old effort asks first.
    const ask = { cols: 100, rows: 30, lines: ["   Change effort level?", "   ❯ 1. Yes, switch to medium", "     2. No, go back"], cursor: { row: 0, col: 0 } } as ScreenSnapshot;
    expect(acts(s.step(obs(ask)))).toEqual(["keys:1"]);
    // Its answer is on screen; the mark above the input box shows only for a while.
    expect(s.step(obs(edited("ready", /● high · \/effort/, "  ⎿  Set model to x for this session only with medium effort"))).type).toBe("done");
  });
});

describe("rewind", () => {
  test("a split screen waits for the quoted prompt and restore options before choosing", () => {
    const prompt = "太远了 驾车过去10km左右 10km以内的";
    const turn = { id: "t2", pos: 2, initiator: { kind: "user" }, status: "completed", started_at: "x", prompt } as Turn & { prompt: string };
    const s = input.rewind!(ctx(), { to: turn.id, files: "keep", removed: [turn] });
    s.step(obs(screen("ready"), status("idle")));
    const picked = edited("rewind-picked", /Overwrite keep\.txt so it contains: two/, prompt);
    expect(acts(s.step(obs(picked)))).toEqual(["keys:enter"]);
    const heading = "  Restore to the point before you sent this message:";
    const dialog = (...lines: string[]) => obs({ ...screen("rewind-options"), lines: ["  Rewind", heading, ...lines], styles: [] });
    const wait = { type: "wait", condition: { type: "screenChanged" } };
    // A terminal write stops inside the quote. The rest of that row still belongs to the picker.
    expect(s.step(dialog("  │ 太远了 驾  mcp 吗     new task? /clear to save 161.1k tokens"))).toMatchObject(wait);
    expect(s.step(dialog(`  │ ${prompt}`, "  │ (7h ago)", "  ❯ 1. Restore conver"))).toMatchObject(wait);
    const options = ["  ❯ 1. Restore conversation", "    2. Summarize from here", "    3. Summarize up to here", "    4. Never mind"];
    expect(s.step(dialog("  │ 太远了 驾", ...options))).toMatchObject(wait);
    expect(acts(s.step(dialog(`  │ ${prompt}`, "  │ (7h ago)", ...options)))).toEqual(["keys:1"]);
    expect(acts(s.step(obs(screen("rewound"))))).toEqual(["keys:ctrl+u"]);
    expect(s.step(obs(screen("ready"))).type).toBe("done");
  });

  test("selects the turn's prompt in the view, checks the confirmation quotes it, restores code and conversation", () => {
    const prompt = "Overwrite keep.txt so it contains: two";
    const turn = { id: "t2", pos: 2, initiator: { kind: "user" }, status: "completed", started_at: "x", prompt } as Turn & { prompt: string };
    const s = input.rewind!(ctx(), { to: "t2", files: "restore", removed: [turn] });
    expect(acts(s.step(obs(screen("ready"), status("idle"))))).toEqual(["paste:/rewind", "keys:enter"]);
    expect(acts(s.step(obs(screen("rewind-view"))))).toEqual(["keys:up"]);
    expect(acts(s.step(obs(screen("rewind-picked"))))).toEqual(["keys:enter"]);
    expect(acts(s.step(obs(screen("rewind-options"))))).toEqual(["keys:1"]);
    // The input box holds the withdrawn prompt: cleared.
    expect(acts(s.step(obs(screen("rewound"))))).toEqual(["keys:ctrl+u"]);
    expect(s.step(obs(screen("ready"))).type).toBe("done");
  });

  test("the shorter confirmation heading still requires the quoted prompt and a numbered restore option", () => {
    const turn = { id: "t2", pos: 2, initiator: { kind: "user" }, status: "completed", started_at: "x", prompt: "Overwrite keep.txt so it contains: two" } as Turn & { prompt: string };
    const s = input.rewind!(ctx(), { to: turn.id, files: "keep", removed: [turn] });
    s.step(obs(screen("ready"), status("idle")));
    expect(acts(s.step(obs(screen("rewind-picked"))))).toEqual(["keys:enter"]);
    const next = edited("rewind-options", /Confirm you want to restore/, "Restore");
    expect(acts(s.step(obs(next)))).toEqual(["keys:2"]);
  });

  test("a confirmation that never finishes times out without picking an option or cancelling", () => {
    const turn = { id: "t2", pos: 2, initiator: { kind: "user" }, status: "completed", started_at: "x", prompt: "Overwrite keep.txt so it contains: two" } as Turn & { prompt: string };
    const s = input.rewind!(ctx(), { to: turn.id, files: "keep", removed: [turn] });
    s.step(obs(screen("ready"), status("idle")));
    s.step(obs(screen("rewind-picked")));
    const partial = edited("rewind-options", /^\s*│.*/, "");
    expect(s.step(obs(partial))).toMatchObject({ type: "wait", condition: { type: "screenChanged" } });
    expect(s.step(obs(partial, { timed_out: true }))).toMatchObject({ type: "abort", abort: { reason: "timed_out" } });
  });

  test("the confirmation quotes another message: it leaves the view and gives up", () => {
    const turn = { id: "t1", pos: 1, initiator: { kind: "user" }, status: "completed", started_at: "x", prompt: "Create a file named keep.txt containing: one" } as Turn & { prompt: string };
    const s = input.rewind!(ctx(), { to: "t1", files: "keep", removed: [turn] });
    s.step(obs(screen("ready"), status("idle")));
    // A view where the selected row is the wanted one, then a confirmation of another message.
    const picked = edited("rewind-picked", /^ {3}❯ Overwrite keep\.txt so it contains: two/, "   ❯ Create a file named keep.txt containing: one");
    expect(acts(s.step(obs(picked)))).toEqual(["keys:enter"]);
    expect(acts(s.step(obs(screen("rewind-options"))))).toEqual(["keys:escape", "delay", "keys:escape"]);
    const end = s.step(obs(screen("ready")));
    expect(end.type === "abort" && end.abort.reason).toBe("unexpected");
  });
});

describe("answering Ask on screen", () => {
  const recorded = (name: string): ScreenSnapshot =>
    JSON.parse(readFileSync(join(import.meta.dir, "../../../fixtures/claude-code", TESTED_VERSIONS.at(-1)!, "question/screens", `${name}.json`), "utf8"));
  const single = recorded("002-question");
  const multi = recorded("004-multi-question");
  const tabs = recorded("006-two-questions");
  const question = (s: ScreenSnapshot) => parseScreen(s).dialog!.questions![0]!;
  const changed = (s: ScreenSnapshot, from: string, to: string): ScreenSnapshot => ({ ...s, lines: s.lines.map((line) => line.replace(from, to)) });
  /** Moves the cursor. On the write-in, Claude Code 2.1.358 shows the hints of a text field. */
  const focus = (s: ScreenSnapshot, number: string) => {
    const moved = changed(changed(s, "❯ ", "  "), `    ${number}. `, `  ❯ ${number}. `);
    if (!moved.lines.some((line) => /❯ \d\. (?:\[ \] )?Type something else/.test(line))) return moved;
    return {
      ...moved,
      lines: moved.lines.map((line) =>
        line.replace(/(?:←\/→ to switch · )?(?:enter to select|(space to toggle)) ·/, (_, multi) => `enter to ${multi ? "confirm" : "submit"} · ctrl+g to edit in Vim ·`),
      ),
    };
  };
  const respond = (s: ScreenSnapshot, answers: Answer[], questions: Question[] = [question(s)]) =>
    input.respond!(ctx({ screen_state: parseScreen(s) }), { interaction: interaction("question", [], { questions }), answers });
  const blue = [{ question: "q1", options: ["blue"] }];
  const other = [{ question: "q1", text: "海蓝色" }];
  const held: HeldHook = { id: "h", identity: { event: "PermissionRequest", native_id: "n" }, payload: { tool_name: "AskUserQuestion" }, interaction: "question-1" };

  test("a held hook takes precedence over the live picker for answers", () => {
    expect(respond(single, blue).step(obs(single, { held_hooks: [held] }))).toEqual({ type: "do", actions: [{ type: "hook_reply", hook: "h", decision: { kind: "allow", answers: blue } }] });
  });

  test("a held hook accepts write-ins that the screen cannot safely enter", () => {
    const cases: [ScreenSnapshot, Answer][] = [
      [multi, { question: "q1", text: "Other fruit" }],
      [multi, { question: "q1", options: ["apple"], text: "Mango" }],
      [single, { question: "q1", text: "Light\nblue" }],
    ];
    for (const [shown, answer] of cases) {
      const answers = [answer];
      expect(respond(shown, answers).step(obs(shown))).toMatchObject({ type: "abort", abort: { reason: "unexpected" } });
      expect(respond(shown, answers).step(obs(shown, { held_hooks: [held] }))).toEqual({ type: "do", actions: [{ type: "hook_reply", hook: "h", decision: { kind: "allow", answers } }] });
    }
  });

  test("one digit from the live row, even if the card lists it first, and no trailing Enter", () => {
    const q = question(single);
    const reply = respond(single, blue, [{ ...q, options: [...q.options!].reverse() }]);
    expect(acts(reply.step(obs(single)))).toEqual(["keys:2"]);
    expect(reply.step(obs(single)).type).toBe("wait");
    expect(reply.step(obs(focus(single, "2"))).type).toBe("wait");
    expect(reply.step(obs(recorded("003-answered"))).type).toBe("done");
  });

  test("the hook has the full wrapped prompt and the option ids can be non-ASCII", () => {
    const lines = [
      "  Ask · 删哪个转圈",
      "  截图里有两个转圈，",
      "  要删哪个？",
      "  ❯ 1. 图标角上的小转圈",
      "       描述",
      "    2. 「正在…」行的转圈",
      "    3. 两个都删",
      "    4. Type something else",
      "  ↑/↓ to navigate · enter to select · esc to cancel",
    ];
    const shown = { ...single, lines, styles: [] };
    const card = { ...question(shown), text: "截图里有两个转圈，要删哪个？" };
    const answers = [{ question: "q1", options: ["正在_行的转圈"] }];
    expect(acts(respond(shown, answers, [card]).step(obs(shown)))).toEqual(["keys:2"]);
    const stale = changed(shown, "要删哪个", "要留哪个");
    expect(respond(shown, answers, [card]).step(obs(stale))).toMatchObject({ type: "abort", abort: { reason: "dialog_gone" } });
  });

  test("a quoted Ask prompt includes every wrapped line and only loses the leading quote bars", () => {
    const shown = {
      ...single,
      styles: [],
      lines: [
        "  Ask · Display",
        "",
        "  │ The new map has a legend.",
        "  │ Which color should we use for the",
        "  │ walking route?",
        "  ❯ 1. Red",
        "       A warm color",
        "    2. Blue",
        "       A cool color",
        "    3. Green",
        "       Matches the parks",
        "    4. Type something else",
        "",
        "  ↑/↓ to navigate · enter to select · esc to cancel",
      ],
    };
    const text = "The new map has a legend. Which color should we use for the walking route?";
    const card = { ...question(shown), text };
    expect(parseScreen(shown).dialog?.prompt).toBe(text);
    expect(question(shown).text).toBe(text);
    expect(acts(respond(shown, [{ question: "q1", options: ["red"] }], [card]).step(obs(shown)))).toEqual(["keys:1"]);
    expect(acts(respond(shown, blue, [card]).step(obs(shown)))).toEqual(["keys:2"]);
    const split = { ...shown, lines: shown.lines.flatMap((line) => (line.includes("walking") ? ["  │ walk", "  │ ing route?"] : [line])) };
    expect(acts(respond(split, blue, [card]).step(obs(split)))).toEqual(["keys:2"]);
    const stale = changed(shown, "walking", "walk│ing");
    expect(respond(stale, blue, [card]).step(obs(stale))).toMatchObject({ type: "abort", abort: { reason: "dialog_gone" } });
  });

  test("multiple choices toggle only the differing boxes, then confirm the visible Submit row", () => {
    const picked = changed(multi, "[ ] Apple", "[✔] Apple");
    const reply = respond(picked, [{ question: "q1", options: ["apple", "plum"] }]);
    const plum = focus(picked, "3");
    const both = changed(plum, "[ ] Plum", "[✔] Plum");
    const submit = changed(changed(both, "❯ ", "  "), "       Submit", "  ❯    Submit");
    expect(acts(reply.step(obs(picked)))).toEqual(["keys:down"]);
    expect(reply.step(obs(picked)).type).toBe("wait");
    expect(acts(reply.step(obs(focus(picked, "2"))))).toEqual(["keys:down"]);
    expect(acts(reply.step(obs(plum)))).toEqual(["keys: "]);
    expect(reply.step(obs(plum)).type).toBe("wait");
    expect(acts(reply.step(obs(both)))).toEqual(["keys:down"]);
    expect(acts(reply.step(obs(focus(both, "4"))))).toEqual(["keys:down"]);
    expect(acts(reply.step(obs(submit)))).toEqual(["keys:enter"]);
    expect(reply.step(obs(recorded("005-multi-answered"))).type).toBe("done");
  });

  test("uncheck an extra choice and leave the requested one checked", () => {
    const picked = changed(multi, "[ ] Pear", "[✔] Pear");
    const extra = changed(picked, "[ ] Apple", "[✔] Apple");
    const reply = respond(extra, [{ question: "q1", options: ["pear"] }]);
    expect(acts(reply.step(obs(extra)))).toEqual(["keys: "]);
    expect(reply.step(obs(extra)).type).toBe("wait");
    expect(acts(reply.step(obs(picked)))).toEqual(["keys:down"]);
    expect(acts(reply.step(obs(focus(picked, "2"))))).toEqual(["keys:down"]);
  });

  test("the checkbox tab with a separate review uses its numbered toggles and right arrow", () => {
    const legacy = {
      ...multi,
      styles: [],
      lines: [
        "←  ☐ Fruits  ✔ Submit  →",
        "Which fruits do you like?",
        "❯ 1. [ ] Apple",
        "  2. [ ] Pear",
        "  3. [ ] Plum",
        "  4. [ ] Type something",
        "     Submit",
        "  5. Chat about this",
        "Enter to select · ↑/↓ to navigate · Esc to cancel",
      ],
    };
    const reply = respond(legacy, [{ question: "q1", options: ["apple", "plum"] }], [question(multi)]);
    const first = changed(changed(legacy, "☐", "☒"), "[ ] Apple", "[✔] Apple");
    expect(acts(reply.step(obs(legacy)))).toEqual(["keys:1"]);
    expect(acts(reply.step(obs(first)))).toEqual(["keys:3"]);
    expect(acts(reply.step(obs(changed(first, "[ ] Plum", "[✔] Plum"))))).toEqual(["keys:right"]);
    const confirm = {
      ...legacy,
      lines: ["←  ☒ Fruits  ✔ Submit  →", "Review your answers", " ● Which fruits do you like?", "   → Apple, Plum", "Ready to submit your answers?", "❯ 1. Submit answers", "  2. Cancel"],
    };
    expect(acts(reply.step(obs(confirm)))).toEqual(["keys:1"]);
    expect(reply.step(obs(screen("ready"))).type).toBe("done");
  });

  test("a write-in needs the other row, focus and the echoed text before Enter", () => {
    const reply = respond(single, other);
    const field = focus(single, "3");
    expect(acts(reply.step(obs(single)))).toEqual(["keys:3"]);
    expect(reply.step(obs(single)).type).toBe("wait");
    expect(acts(reply.step(obs(field)))).toEqual(["paste:海蓝色"]);
    expect(reply.step(obs(field)).type).toBe("wait");
    expect(acts(reply.step(obs(changed(field, "Type something else", "海蓝色"))))).toEqual(["keys:enter"]);
    expect(reply.step(obs(recorded("003-answered"))).type).toBe("done");
  });

  test("an answer steps off an empty write-in before it presses a number, and fills it where it is", () => {
    const field = focus(single, "3");
    const choice = respond(field, blue);
    expect(acts(choice.step(obs(field)))).toEqual(["keys:up"]);
    expect(choice.step(obs(field)).type).toBe("wait");
    expect(acts(choice.step(obs(focus(single, "2"))))).toEqual(["keys:2"]);
    const box = focus(multi, "4");
    expect(acts(respond(box, [{ question: "q1", options: ["plum"] }]).step(obs(box)))).toEqual(["keys:up"]);
    const text = respond(field, other);
    expect(acts(text.step(obs(field)))).toEqual(["paste:海蓝色"]);
    expect(acts(text.step(obs(changed(field, "Type something else", "海蓝色"))))).toEqual(["keys:enter"]);
  });

  test("a long write-in is compared across its wrapped lines, one of which may look like a choice", () => {
    const text = "先停掉这个分支，再做两件事： 1. 整理清单 2. 等我回来 please keep it short";
    const wrapped = (...rows: string[]) => {
      const field = focus(single, "3");
      const at = field.lines.findIndex((line) => line.includes("❯ 3. "));
      return { ...field, lines: [...field.lines.slice(0, at), `  ❯ 3. ${rows[0]}`, ...rows.slice(1).map((row) => `       ${row}`), ...field.lines.slice(at + 1)] };
    };
    const typed = (...rows: string[]) => {
      const reply = respond(single, [{ question: "q1", text }]);
      reply.step(obs(single));
      expect(acts(reply.step(obs(focus(single, "3"))))).toEqual([`paste:${text}`]);
      return reply.step(obs(wrapped(...rows)));
    };
    expect(acts(typed("先停掉这个分支，再做两", "件事：", "1. 整理清单", "2. 等我回来 please keep", "it short"))).toEqual(["keys:enter"]);
    expect(typed("先停掉这个分支，再做两", "件事：", "1. 整理清单")).toMatchObject({ type: "abort", abort: { reason: "dialog_gone" } });
    expect(typed("先停掉这个分支，再做两", "件事：", "1. 整理清单", "2. 等我回来 please keep", "it short too")).toMatchObject({ type: "abort", abort: { reason: "dialog_gone" } });
  });

  const pet = {
    ...question(single),
    id: "q2",
    header: "Pet",
    text: "Which pet do you prefer?",
    options: [
      { id: "cat", label: "Cat" },
      { id: "dog", label: "Dog" },
    ],
  };
  const questions = [question(single), pet];
  const answers = [{ question: "q2", options: ["dog"] }, ...blue];
  const tab = (header: string, body: string[]): ScreenSnapshot => {
    const title = "  Ask  Color   Pet   Submit";
    return { ...tabs, lines: [title, "", ...body], styles: [[{ start: title.indexOf(header), length: header.length, inverse: true }]] };
  };
  const second = tab("Pet", [pet.text, "  ❯ 1. Cat", "    2. Dog", "    3. Type something else", "↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel"]);
  const review = tab("Submit", ["Which color do you prefer?", "→ Blue", "Which pet do you prefer?", "→ Dog", "❯ 1. Submit answers", "  2. Cancel"]);

  const decline = (s: ScreenSnapshot, card = [question(single)], action: "decline" | "cancel" = "decline") =>
    input.respond!(ctx({ screen_state: parseScreen(s) }), { interaction: interaction("question", [], { questions: card }), action });

  test.each(["decline", "cancel"] as const)("%s requires the same verified picker even with a held hook", (action) => {
    const showing = (s: ScreenSnapshot) => obs(s, { held_hooks: [held] });
    const strategy = decline(single, undefined, action);
    expect(acts(strategy.step(showing(single)))).toEqual(["keys:escape"]);
    expect(strategy.step(showing(single)).type).toBe("wait");
    expect(strategy.step(showing(screen("ready")))).toEqual({ type: "done" });
    for (const s of [screen("ready"), changed(single, "prefer", "dislike"), changed(single, "2. Blue", "2. Green")]) {
      expect(decline(s, undefined, action).step(showing(s))).toMatchObject({ type: "abort", abort: { reason: "dialog_gone" } });
    }
    const field = focus(single, "3");
    expect(acts(decline(field, undefined, action).step(showing(field)))).toEqual(["keys:escape"]);
  });

  test("decline escapes once on the verified active tab and waits for the picker to close", () => {
    for (const [s, card] of [
      [single, [question(single)]],
      [multi, [question(multi)]],
      [second, questions],
    ] as const) {
      const reply = decline(s, [...card]);
      expect(acts(reply.step(obs(s)))).toEqual(["keys:escape"]);
      expect(reply.step(obs(s)).type).toBe("wait");
      expect(reply.step(obs(focus(s, "2"))).type).toBe("wait");
      expect(reply.step(obs(screen("ready"))).type).toBe("done");
    }
  });

  test("decline closes the set from an empty write-in and leaves a filled one alone", () => {
    for (const [s, card] of [
      [focus(single, "3"), [question(single)]],
      [focus(multi, "4"), [question(multi)]],
      [focus(second, "3"), questions],
    ] as const) {
      expect(parseScreen(s).dialog?.kind).toBe("question");
      expect(acts(decline(s, [...card]).step(obs(s)))).toEqual(["keys:escape"]);
    }
    const ticked = changed(multi, "[ ] Type something else", "[✔] Type something else");
    expect(decline(ticked, [question(multi)]).step(obs(ticked))).toMatchObject({ type: "abort", abort: { reason: "input_draft" } });
    const typed = changed(focus(single, "3"), "Type something else", "local draft");
    expect(decline(typed).step(obs(typed)).type).toBe("abort");
  });

  test("decline sends no keys if the picker, question, choices or tab do not match", () => {
    for (const s of [screen("ready"), tabs, changed(single, "Ask · Color", "Ask · Other"), changed(single, "prefer", "dislike"), changed(single, "2. Blue", "2. Green")]) {
      expect(decline(s).step(obs(s))).toMatchObject({ type: "abort", abort: { reason: "dialog_gone" } });
    }
    expect(decline(single).step(obs(focus(single, "2")))).toMatchObject({ type: "abort", abort: { reason: "dialog_gone" } });
    expect(decline(single).step(obs(single, { local_active: true }))).toMatchObject({ type: "abort", abort: { reason: "local_input" } });
  });

  test("refuse repeated prompts within one question set before pressing a key", () => {
    const color = question(single);
    const repeated = { ...color, id: pet.id, header: pet.header };
    const reply = respond(tabs, [...blue, { question: pet.id, options: ["red"] }], [color, repeated]);
    expect(reply.step(obs(tabs))).toMatchObject({ type: "abort", abort: { reason: "unexpected" } });
  });

  test("refuse legacy multi-question tabs even with distinct prompts because the active tab is unknown", () => {
    const legacy = {
      ...tabs,
      styles: [],
      lines: ["←  ☐ Color  ☐ Pet  ✔ Submit  →", "Which color do you prefer?", "❯ 1. Red", "  2. Blue", "  3. Type something", "Enter to select · ↑/↓ to navigate · Esc to cancel"],
    };
    expect(respond(legacy, answers, questions).step(obs(legacy))).toMatchObject({ type: "abort", abort: { reason: "dialog_gone" } });
  });

  test("answer each tab by question id, check the summary, then submit once", () => {
    const reply = respond(tabs, answers, questions);
    expect(acts(reply.step(obs(tabs)))).toEqual(["keys:2"]);
    expect(reply.step(obs(tabs)).type).toBe("wait");
    expect(acts(reply.step(obs(second)))).toEqual(["keys:2"]);
    expect(acts(reply.step(obs(review)))).toEqual(["keys:1"]);
    expect(reply.step(obs(review)).type).toBe("wait");
    expect(reply.step(obs(recorded("007-two-answered"))).type).toBe("done");
  });

  // The Submit tab as 2.1.348 shows it: one row per question, `Not answered` for a skipped one, the bar marking answered tabs.
  const summary = (bar: string, rows: string[]): ScreenSnapshot => ({
    ...tabs,
    lines: [bar, "", ...rows.map((row) => `  ${row}`), "", "  ❯ 1. Submit answers", "    2. Cancel", "", "  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel"],
    styles: [[{ start: bar.indexOf("Submit"), length: "Submit".length, inverse: true }]],
  });

  test("submit after the one-row summary that 2.1.348 shows", () => {
    const reply = respond(tabs, answers, questions);
    expect(acts(reply.step(obs(tabs)))).toEqual(["keys:2"]);
    expect(acts(reply.step(obs(second)))).toEqual(["keys:2"]);
    expect(acts(reply.step(obs(summary("  Ask  Color ✔   Pet ✔   Submit", ["Color:  Blue", "Pet:    Dog"]))))).toEqual(["keys:1"]);
  });

  test("skip a question with →, then submit once the summary lists it as Not answered", () => {
    const reply = respond(tabs, [{ question: "q2", options: ["dog"] }], questions);
    expect(acts(reply.step(obs(tabs)))).toEqual(["keys:right"]);
    expect(acts(reply.step(obs(second)))).toEqual(["keys:2"]);
    expect(acts(reply.step(obs(summary("  Ask  Color   Pet ✔   Submit", ["Color:  Not answered", "Pet:    Dog"]))))).toEqual(["keys:1"]);
    expect(reply.step(obs(screen("ready"))).type).toBe("done");
    // The skipped question answered after all (at the terminal), or the old summary that cannot show a skip: nothing is submitted.
    for (const wrong of [summary("  Ask  Color ✔   Pet ✔   Submit", ["Color:  Red", "Pet:    Dog"]), review]) {
      const other = respond(tabs, [{ question: "q2", options: ["dog"] }], questions);
      other.step(obs(tabs));
      other.step(obs(second));
      expect(other.step(obs(wrong))).toMatchObject({ type: "abort", abort: { reason: "dialog_gone" } });
    }
  });

  test("a skip never passes over a choice or a write-in made at the terminal", () => {
    const answered: ScreenSnapshot = { ...tabs, lines: tabs.lines.map((line) => line.replace("Ask  Color   Pet", "Ask  Color ✔   Pet")) };
    expect(respond(tabs, [{ question: "q2", options: ["dog"] }], questions).step(obs(answered))).toMatchObject({ type: "abort", abort: { reason: "dialog_gone" } });
    const typed = changed(focus(tabs, "3"), "Type something else", "local draft");
    expect(respond(typed, [{ question: "q2", options: ["dog"] }], questions).step(obs(typed))).toMatchObject({ type: "abort", abort: { reason: "dialog_gone" } });
    // Every question of a single-question card needs its answer.
    expect(respond(single, []).step(obs(single))).toMatchObject({ type: "abort", abort: { reason: "unexpected" } });
  });

  test("return to the first tab, then fill the second using the write-in field", () => {
    const reply = respond(second, [...blue, { question: "q2", text: "a parrot" }], questions);
    expect(acts(reply.step(obs(second)))).toEqual(["keys:left"]);
    expect(acts(reply.step(obs(tabs)))).toEqual(["keys:2"]);
    expect(acts(reply.step(obs(second)))).toEqual(["keys:3"]);
    const field = focus(second, "3");
    expect(acts(reply.step(obs(changed(field, "Type something else", ""))))).toEqual(["paste:a parrot"]);
    expect(acts(reply.step(obs(changed(field, "Type something else", "a parrot"))))).toEqual(["keys:enter"]);
    const summary = changed(review, "Dog", "a parrot");
    expect(acts(reply.step(obs({ ...summary, lines: [...summary.lines, second.lines.at(-1)!] })))).toEqual(["keys:1"]);
  });

  test("never submit a different set of answers or mistake a missing review for success", () => {
    for (const wrong of [changed(review, "Dog", "Cat"), screen("ready")]) {
      const reply = respond(tabs, answers, questions);
      reply.step(obs(tabs));
      reply.step(obs(second));
      expect(reply.step(obs(wrong))).toMatchObject({ type: "abort", abort: { reason: "dialog_gone" } });
    }
  });

  test("refuse stale dialogs, ambiguous options and a screen-only card for just one of several tabs", () => {
    for (const stale of [
      screen("ready"),
      screen("permission"),
      tabs,
      focus(single, "2"),
      changed(single, "Ask · Color", "Ask · Other"),
      changed(single, "Red", "Blue"),
      changed(single, "2. Blue", "1. Blue"),
    ]) {
      expect(respond(single, blue).step(obs(stale))).toMatchObject({ type: "abort", abort: { reason: "dialog_gone" } });
    }
    expect(respond(tabs, blue).step(obs(tabs)).type).toBe("abort");
    expect(respond(single, blue).step(obs(single, { local_active: true }))).toMatchObject({ type: "abort", abort: { reason: "local_input" } });
    expect(respond(single, [{ question: "q1", text: "a\rb" }]).step(obs(single)).type).toBe("abort");
    expect(respond(single, [{ question: "q1", options: ["blue"], text: "instead" }]).step(obs(single)).type).toBe("abort");
    expect(respond(multi, other).step(obs(multi))).toMatchObject({ type: "abort", abort: { reason: "unexpected" } });
    const edited = respond(single, other);
    edited.step(obs(single));
    edited.step(obs(focus(single, "3")));
    expect(edited.step(obs(changed(focus(single, "3"), "Type something else", "local draft"))).type).toBe("abort");
  });

  test("stop before pasting if a local key, a lost dialog or a timeout intervenes", () => {
    for (const [next, reason] of [
      [obs(focus(single, "3"), { local_active: true }), "local_input"],
      [obs(screen("ready")), "dialog_gone"],
      [obs(single, { timed_out: true }), "timed_out"],
    ] as const) {
      const reply = respond(single, other);
      expect(acts(reply.step(obs(single)))).toEqual(["keys:3"]);
      expect(reply.step(next)).toMatchObject({ type: "abort", abort: { reason } });
    }
  });
});

describe("held hooks", () => {
  const hook = (payload: object, role?: "subagent"): HeldHook => ({ id: "h", identity: { event: "PermissionRequest", native_id: "n", ...(role ? { role } : {}) }, payload: payload as never });

  test("the main agent's permission requests are held below the hook's 600 s; plan approval and sub-agents never", () => {
    expect(HOLD_BUDGET_MS).toBeLessThan(600_000);
    expect(holdBudgetMs(hook({ tool_name: "Bash" }))).toBe(HOLD_BUDGET_MS);
    expect(holdBudgetMs(hook({ tool_name: "AskUserQuestion" }))).toBe(HOLD_BUDGET_MS);
    expect(holdBudgetMs(hook({ tool_name: "ExitPlanMode" }))).toBeUndefined();
    expect(holdBudgetMs(hook({ tool_name: "Bash" }, "subagent"))).toBeUndefined();
    expect(holdBudgetMs({ id: "h", identity: { event: "Elicitation", native_id: "n" }, payload: {} })).toBeUndefined();
  });

  test("replies: allow, deny with its reason, edited input, answers by question text with labels joined", () => {
    const decision = (behavior: Record<string, unknown>) => ({ status: 200, body: { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: behavior } } }) as unknown as HookReply;
    expect(reply(hook({ tool_name: "Bash" }), { kind: "none" })).toEqual({ status: 200 });
    expect(reply(hook({ tool_name: "Bash" }), { kind: "allow" })).toEqual(decision({ behavior: "allow" }));
    expect(reply(hook({ tool_name: "Bash" }), { kind: "deny", reason: "not now" })).toEqual(decision({ behavior: "deny", message: "not now" }));
    expect(reply(hook({ tool_name: "Bash" }), { kind: "allow", updated_input: { command: "touch edited.txt" } })).toEqual(
      decision({ behavior: "allow", updatedInput: { command: "touch edited.txt" } }),
    );
    const questions = [
      { question: "Which fruits do you like?", header: "Fruits", options: [{ label: "Apple" }, { label: "Pear" }, { label: "Plum" }], multiSelect: true },
      { question: "Anything else?", header: "More", options: [{ label: "No" }], multiSelect: false },
    ];
    expect(
      reply(hook({ tool_name: "AskUserQuestion", tool_input: { questions } }), {
        kind: "allow",
        answers: [
          { question: "q1", options: ["apple", "plum"] },
          { question: "q2", text: "Cherries" },
        ],
      }),
    ).toEqual(decision({ behavior: "allow", updatedInput: { questions, answers: { "Which fruits do you like?": "Apple, Plum", "Anything else?": "Cherries" } } }));
  });
});

describe("in the bridge", () => {
  test.each([
    ["yes_add_it", "down,enter"],
    ["no_start_without_it", "enter"],
  ])("the additional directory trust card answers %s and holds a queued prompt", async (option, keys) => {
    const world = new World({ adapters: [claudeCode] });
    const session = await world.open({ id: "s-trust", agent: "claude-code", agent_version: "2.1.322", terminal: { writable: true, cols: 100, rows: 30, screen: true } });
    const snapshot = screen("add-directory");
    await world.screen(session, snapshot);
    const phone = await world.connect("phone");
    const view = await phone.subscribe(session);
    const parsed = parseScreen(snapshot);
    expect(parsed.blocker?.kind).toBe("trust");
    expect(parsed.input?.ready).toBe(false);
    const card = view.interactions.find((i) => i.kind === "dialog");
    expect(card?.prompt).toContain("/path/to/staged/session");
    expect(card?.answerable).toContain("client");
    expect(card?.options.map((o) => [o.id, o.kind, o.persists === true])).toEqual([
      ["no_start_without_it", "deny", false],
      ["yes_add_it", "allow_session", false],
    ]);
    expect(acts(input.respond!(ctx(), { interaction: card!, option }).step(obs(snapshot)))).toEqual([`keys:${keys}`]);
    await phone.call("session/prompt", { session, input_id: "later", parts: [{ type: "text", text: "queued prompt" }] });
    expect(world.typed(session)).not.toContain("queued prompt");
    const answer = phone.send({ method: "interaction/respond", params: { session, interaction: card!.id, occurrence: card!.occurrence, option } });
    await world.settle();
    await world.screen(session, screen("ready"));
    await world.output(session, "\x1b]7501;state=idle:app=claude-code\x07");
    expect(phone.answers.get(answer)?.ok).toBe(true);
    expect(phone.snapshot(session).interactions.find((i) => i.id === card!.id)?.resolution?.option).toBe(option);
    expect(world.typed(session)).toContain("queued prompt");
  });

  test("keys wait while the local user types; they go once the local user stopped", async () => {
    const world = new World({ adapters: [claudeCode] });
    const session = await world.open({ id: "00000000-0000-7000-8000-000000000001", agent: "claude-code", agent_version: "2.1.322", terminal: { writable: true, cols: 100, rows: 30, screen: true } });
    await world.output(session, "\x1b]7501;state=idle:app=claude-code\x07");
    await world.screen(session, screen("ready"));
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

  test("a client's answer by keys that fails: the dialog is shown again as a new occurrence, and the terminal's answer then settles it", async () => {
    const world = new World({ adapters: [claudeCode] });
    const session = await world.open({ id: "00000000-0000-7000-8000-000000000003", agent: "claude-code", agent_version: "2.1.322", terminal: { writable: true, cols: 100, rows: 30, screen: true } });
    await world.output(session, "\x1b]7501;state=idle:app=claude-code\x07");
    await world.screen(session, screen("ready"));
    const phone = await world.connect("phone");
    await phone.subscribe(session);
    await world.output(session, "\x1b]7501;state=blocked:app=claude-code:kind=permission\x07");
    await world.screen(session, screen("permission"));
    const shown = phone.snapshot(session).interactions.find((i) => i.kind === "permission")!;
    expect(shown.answerable).toContain("client");
    const asked = phone.send({ method: "interaction/respond", params: { session, interaction: shown.id, occurrence: shown.occurrence, option: "yes" } });
    await world.settle();
    expect(world.typed(session)).toContain("1");
    // The dialog never leaves: the answer gives up.
    await world.advance(6_000);
    const answer = phone.answers.get(asked);
    expect(answer?.ok === false && answer.error.data?.name).toBe("timed_out");
    const again = phone.snapshot(session).interactions.find((i) => i.id === shown.id)!;
    expect([again.state, again.occurrence !== shown.occurrence]).toEqual(["pending", true]);
    // The person at the terminal answers: nothing waits for the failed answer any more.
    await world.screen(session, screen("ready"));
    const settled = phone.snapshot(session).interactions.find((i) => i.id === shown.id)!;
    expect([settled.state, settled.resolution?.by.route]).toEqual(["resolved", "terminal"]);
  });

  test("local typing keeps a prompt queued until the composer becomes free", async () => {
    const world = new World({ adapters: [claudeCode] });
    const session = await world.open({ id: "00000000-0000-7000-8000-000000000002", agent: "claude-code", agent_version: "2.1.322", terminal: { writable: true, cols: 100, rows: 30, screen: true } });
    await world.output(session, "\x1b]7501;state=idle:app=claude-code\x07");
    await world.screen(session, screen("ready"));
    const phone = await world.connect("phone");
    await phone.subscribe(session);
    await world.bridge.onLocalInput(session);
    await phone.call("session/prompt", { session, input_id: "in-1", parts: [{ type: "text", text: "never typed" }] });
    for (let i = 0; i < 12; i++) {
      await world.bridge.onLocalInput(session);
      await world.advance(1_000);
    }
    expect(world.typed(session)).not.toContain("never typed");
    expect(phone.snapshot(session).inputs).toMatchObject([{ id: "in-1", state: "queued" }]);
    expect(phone.snapshot(session).session.queue_paused).toBeUndefined();
    await world.advance(2000);
    expect(world.typed(session)).toContain("never typed");
  });
});

// Sanitized composer rows from the live 100-column Chinese queue recording.
test("a wrapped Chinese preview still belongs to the submitted input", () => {
  const lines = [
    "❯ 先别急着合并，把刚才说的三处都改完以后再跑一遍完整的检查，然后把结果写进报告里，最后告诉我有没有",
    "  失败的项目，如果有就把日志的最后几行贴出来，不用解释原因，也不用再做别的事情，只要回复收到两个字",
    "  就可以了。",
    "  ⎿  Queued · ctrl+x ctrl+s to send now",
    "",
    "● Imagining… (12s · ↓ 107 tokens)",
    "",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "❯ Press up to edit queued messages",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "  ⏸ manual mode on · esc to interrupt",
  ];
  const state = parseScreen({ lines, cols: 100, rows: lines.length, cursor: { row: lines.length - 2, col: 2 } });
  expect(
    queueTextMatches(
      state.queue!.rows[0]!,
      "先别急着合并，把刚才说的三处都改完以后再跑一遍完整的检查，然后把结果写进报告里，最后告诉我有没有失败的项目，如果有就把日志的最后几行贴出来，不用解释原因，也不用再做别的事情，只要回复收到两个字就可以了。",
    ),
  ).toBe(true);
});

// 2.1.357 leaves a blank line between two elided previews.
test("folded queue rows retain each visible prefix and its elision", () => {
  const lines = [
    "❯ MSG16: remember nothing, just keep this text.",
    "  - MSG16 item 1: keep this exact text, it is number 1",
    "  - MSG16 item 2: keep this exact text, it is number 2",
    "  … +13 lines",
    "",
    "❯ MSG60: remember nothing, just keep this text.",
    "  - MSG60 item 1: keep this exact text, it is number 1",
    "  - MSG60 item 2: keep this exact text, it is number 2",
    "  … +57 lines",
    "  ⎿  Queued · ctrl+x ctrl+s to send now",
    "",
    "● Doodling… (36s · ↓ 107 tokens)",
    "  ⎿  Tip: Use /btw to ask a side question without interrupting Claude",
    "",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "❯ Press up to edit queued messages",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
  ];
  const state = parseScreen({ lines, cols: 100, rows: lines.length, cursor: { row: 15, col: 2 } });
  expect(state.queue?.rows).toHaveLength(2);
  for (const [i, n] of [16, 60].entries()) {
    const full = `MSG${n}: remember nothing, just keep this text.` + Array.from({ length: n - 1 }, (_, k) => `\n- MSG${n} item ${k + 1}: keep this exact text, it is number ${k + 1}`).join("");
    expect(queueTextMatches(state.queue!.rows[i]!, full)).toBe(true);
  }
});

test("a composer scrolled beyond the first line clears only its matching visible slice", () => {
  const lines = ["  - line 58", "  - line 59", "────────────────────────────────────────────────────────────────────────────────────────────────────", "  ⏸ manual mode on · esc to interrupt"];
  const snapshot = { lines, cols: 100, rows: lines.length, cursor: { row: lines.length - 3, col: 56 } };
  const draft = obs(snapshot);
  const full = "- line 57\n- line 58\n- line 59";
  expect(recalledDraft([full], {}).step(draft).type).toBe("do");
  expect(recalledDraft(["wrong"], {}).step(draft).type).toBe("abort");
});

test("one wrapped Chinese line clears all three recorded rows before recall succeeds", () => {
  const rows = wrappedChinese;
  const edit = recalledDraft([rows.join("")], { edit: "up" });
  expect(acts(edit.step(obs(composer([]))))).toEqual(["keys:up"]);
  for (let n = rows.length; n > 0; n--) {
    const draft = composer(rows.slice(0, n));
    expect(acts(edit.step(obs(draft, { screen_changed: true })))).toEqual(["keys:ctrl+u"]);
    expect(edit.step(obs(draft)).type).toBe("wait");
  }
  expect(edit.step(obs(composer([])))).toEqual({ type: "done" });
});

// Claude Code 2.1.357, coord-recall at 55.25s. The fold starts and ends mid-word.
test("a folded group needs both recorded fragments in order throughout clearing", () => {
  const message = (n: number) => [
    `MSG${n}: remember nothing, just keep this text.`,
    ...Array.from({ length: n - 1 }, (_, k) => `- MSG${n} item ${k + 1}: keep this exact text, it is number ${k + 1}`),
  ];
  const first = message(16);
  const last = message(200);
  const texts = [first.join("\n"), last.join("\n")];
  const left = "- MSG16 item 9: keep this exac";
  const right = "ep this exact text, it is";
  const fold = "[...Truncated text #3 +198 lines...]";
  const rows = [...first.slice(0, 9), left + fold + right, "number 191", ...last.slice(192)];
  const draft = obs(composer(rows));
  const edit = recalledDraft(texts, {});
  expect(edit.step(draft).type).toBe("do");
  expect(edit.step(obs(composer([`${left}${fold}foreign text`]))).type).toBe("wait");
  expect(edit.step(obs(composer(rows.slice(0, -2)))).type).toBe("do");
  expect(edit.step(obs(composer(first.slice(0, 3)))).type).toBe("do");
  expect(edit.step(obs(composer([])))).toEqual({ type: "done" });

  for (const changed of [`foreign${fold}${right}`, `${left}${fold}foreign`, `${last[199]}${fold}${first[0]}`, `${fold}${right}`, `${left}${fold}`, `${left}…${right}`]) {
    expect(recalledDraft(texts, {}).step(obs(composer([changed]))).type).toBe("abort");
  }
  // The same literal characters in a different terminal carry no folding evidence.
  const raw = { ready: true, empty: false, text: rows.join("\n") };
  expect(recalledDraft(texts, {}).step(obs(undefined, { screen_state: { input: raw } })).type).toBe("abort");
});
