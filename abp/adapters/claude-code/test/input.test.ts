/**
 * Claude Code's step machines on screens recorded from Claude Code 2.1.322
 * (`test/screens/`, scrubbed copies from the fixtures), and its replies to
 * held hooks.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { type Action, composeInputText, type HeldHook, type HookReply, type InputContext, inputMatchText, type Observation, type Step, type TextInputRequest } from "@agent-bridge/adapter";
import { World } from "@agent-bridge/conformance";
import type { AttachmentParams, Interaction, Turn } from "@agent-bridge/protocol";
import type { ScreenSnapshot, StatusReport } from "@agent-bridge/term";

import { claudeCode, HOLD_BUDGET_MS, holdBudgetMs, input, inputPieces, parseScreen, recordedMatchText, reply } from "../src/index.js";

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
    expect(receipt.state).toBe("sending");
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

  test("keys never wait forever: a local user who keeps typing makes the input give up with local_input", async () => {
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
    expect(phone.snapshot(session).inputs).toMatchObject([{ id: "in-1", state: "failed", retryable: true, error: { name: "local_input" } }]);
    expect(phone.snapshot(session).session.queue_paused?.input_id).toBe("in-1");
    expect(world.diagnostics()).toContain("step_aborted");
  });
});
