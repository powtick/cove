/**
 * Codex's step machines (terminal form, 0.167): how each client request
 * becomes keys and pastes, built from the shared blocks of
 * @agent-bridge/adapter.
 *
 * What the recordings and the lab showed, and these rules rest on:
 *
 * - Text goes in as a bracketed paste, then Enter apart from it: typed
 *   characters followed at once by Enter are taken as a newline. Enter
 *   while the agent works joins the running turn (a steer). A pasted image
 *   path alone becomes `[Image #N]`; a pasted `@path` stays text.
 * - A slash command's first Enter may only take the completion menu's
 *   choice: when the command is still in the input box, Enter again.
 * - Esc interrupts while working; on an approval it also says no (and ends
 *   the turn). Idle, Esc twice opens the transcript view (the rewind), and
 *   Ctrl-C on an empty input box quits: neither is pressed idle.
 * - Approvals have hot keys (`y`, `p`, Esc); `p` saves a rule. Pickers,
 *   the plan menu and startup screens move their selection with the
 *   arrows (digits move it too) and Enter answers. A question takes one
 *   answer per question; the last option takes notes (Tab) as free text.
 * - `/model` → model → reasoning level → `s` applies both to this session
 *   only (Enter would save them as the default); `/permissions` applies a
 *   preset to the session; Shift+Tab toggles plan mode.
 * - Esc Esc → `Browsing transcript` with the last prompt selected (inverse
 *   video), ← goes to earlier prompts, Enter rewinds to before it and puts
 *   it back into the input box. Files are not restored.
 */
import {
  type Action,
  answerDialogByOption,
  clearInput,
  cycleUntil,
  dialogOnScreen,
  type InputFactories,
  type InputStrategy,
  inputReady,
  interruptSafely,
  menuCommand,
  noDialog,
  type Observation,
  pasteAndSubmit,
  type RewindTurn,
  recalledDraft,
  refuse,
  type Step,
  screenSteps,
  sentAsMessage,
  sequence,
  strategy,
  submitCommand,
  type TextInputRequest,
  toPresses,
  typeInput,
  until,
  workingByDefault,
} from "@agent-bridge/adapter";
import type { Answer, Interaction } from "@agent-bridge/protocol";

import { answerPermission } from "./approval.js";
import { effortOfLabel, hasModelEfforts, modelEfforts, modelOfLabel, PERMISSION_PRESETS, PLAN_FEEDBACK } from "./records.js";
import { type Picker, permissionsShown, pickerOf, planModeShown, rewindSelection, rewound, STOPPING_TERMINALS } from "./screen.js";

const abort = (reason: string, message?: string): Step => ({ type: "abort", abort: message === undefined ? { reason } : { reason, message } });
const paste = (text: string): Action => ({ type: "paste", text, bracketed: true });

/** Whether the agent works on a turn now: OSC 7501 working or blocked (an approval it waits on), or a busy screen. */
function working(obs: Observation): boolean {
  return workingByDefault(obs) || obs.status?.state === "blocked";
}

// ------------------------------------------------------------------ answers

/** The question on screen: `Question <n>/<m>`, by position. */
const shownQuestion = (obs: Observation): number | undefined => {
  const title = obs.screen_state?.dialog?.kind === "question" ? obs.screen_state.dialog.title : undefined;
  const m = title === undefined ? undefined : /^Question (\d+)\//.exec(title);
  return m ? Number(m[1]) : undefined;
};

/**
 * Answers a question dialog, one question after the other as the screen
 * shows them: the option's row (arrows, then Enter), or for free text the
 * last option, Tab, the text, then Enter.
 */
function answerQuestions(interaction: Interaction, answers: readonly Answer[]): InputStrategy {
  const questions = interaction.questions ?? [];
  const steps: InputStrategy[] = [dialogOnScreen("question")];
  questions.forEach((q, index) => {
    const answer = answers.find((a) => a.question === q.id);
    let sentAt: number | undefined;
    steps.push(
      until((obs) => shownQuestion(obs) === index + 1, 5000, `question ${index + 1} is not on screen`, "dialog_gone"),
      strategy((obs) => {
        // Answered: the next question shows, or the dialog leaves.
        if (sentAt !== undefined) {
          if (shownQuestion(obs) !== index + 1) return { type: "done" };
          if (obs.now_ms - sentAt >= 5000) return abort("timed_out", `question ${index + 1} stayed on screen`);
          return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 5000 - (obs.now_ms - sentAt) };
        }
        const dialog = obs.screen_state?.dialog;
        if (!dialog || shownQuestion(obs) !== index + 1) return abort("dialog_gone", "the question left the screen");
        const label = answer?.options?.[0] === undefined ? undefined : q.options?.find((o) => o.id === answer.options![0])?.label;
        sentAt = obs.now_ms;
        if (label !== undefined) {
          const option = dialog.options.find((o) => o.label === label);
          if (!option) return abort("unexpected", `no option ${label} on screen`);
          return { type: "do", actions: [{ type: "keys", keys: toPresses(option.keys) }] };
        }
        // Free text: the last option ("None of the above") takes notes.
        const other = dialog.options.at(-1);
        if (!other || answer?.text === undefined) return abort("unexpected", "no answer for the question");
        const moves = other.keys.filter((k) => k !== "enter");
        return { type: "do", actions: [{ type: "keys", keys: toPresses([...moves, "tab"]) }, { type: "delay", ms: 200 }, paste(answer.text), { type: "keys", keys: toPresses(["enter"]) }] };
      }),
    );
  });
  steps.push(until((obs) => obs.screen_state?.dialog?.kind !== "question", 5000, "the question stayed on screen"));
  return sequence(...steps);
}

/**
 * The answer to an interaction, always by keys on screen (Codex's
 * permission hook runs before its dialog and is not held):
 *
 * - an approval: the option's hot key (`y` once, `p` saves a rule and needs
 *   `allow_persist`, Esc says no and ends the turn);
 * - a question: each answer typed into the question dialog;
 * - the plan menu: the option's row; telling Codex what to change (an
 *   option of ABP's own, `PLAN_FEEDBACK`) is the menu's row that says no,
 *   then the feedback as the next message, the client's;
 * - a startup screen (trust the folder, trust hooks): the option.
 */
const respond: NonNullable<InputFactories["respond"]> = (_ctx, request) => {
  const { interaction } = request;
  const option = interaction.options.find((o) => o.id === request.option);
  const keys = () => answerDialogByOption({ option: request.option!, ...(request.allow_persist ? { allowPersist: true } : {}), goneTimeoutMs: 5000 });
  switch (interaction.kind) {
    case "permission":
      if (request.edited_input !== undefined) return refuse("unexpected", "Codex cannot approve with changed parameters");
      if (!option) return refuse("unexpected", `no option ${request.option}`);
      return answerPermission(interaction, option.id, request.allow_persist === true);
    case "question":
      if (request.action === "decline" || request.action === "cancel") {
        return refuse("capability_missing", "Escape interrupts the whole turn. Dismiss this question at the terminal.");
      }
      return answerQuestions(interaction, request.answers ?? []);
    case "plan_approval": {
      if (!option) return refuse("unexpected", `no option ${request.option}`);
      if (option.id !== PLAN_FEEDBACK.id) return sequence(dialogOnScreen("plan_approval"), keys());
      if (request.reason === undefined) return refuse("unexpected", "no feedback");
      // The menu takes no text: its row that says no (the screen's own, by its kind), then the feedback as the next message.
      return sequence(dialogOnScreen("plan_approval"), answerDialogByOption({ kind: "deny", goneTimeoutMs: 5000 }), inputReady(10_000), pasteAndSubmit(request.reason), sentAsMessage(request.reason));
    }
    case "dialog":
      if (!option) return refuse("unexpected", `no option ${request.option}`);
      return sequence(dialogOnScreen("dialog"), keys());
    default:
      return refuse("unexpected", `interactions of kind ${interaction.kind} are answered at the terminal`);
  }
};

// ------------------------------------------------------------------ settings

/** The picker on screen with this title. */
const pickerTitled = (title: RegExp) => (obs: Observation) => {
  const picker = pickerOf(obs.screen);
  return picker !== undefined && title.test(picker.title) ? picker : undefined;
};

/**
 * Moves a picker's selection one row at a time until the selected row is
 * the one `wanted` names, then presses `confirm`. The rows of a long list
 * scroll: a row not shown yet is looked for further down, then up.
 */
function pickRow(title: RegExp, wanted: (row: Picker["rows"][number]) => boolean, confirm: readonly string[] | ((picker: Picker) => readonly string[] | undefined), what: string): InputStrategy {
  let presses = 0;
  let lastSelected: string | undefined;
  let pressedAt: number | undefined;
  let direction: "down" | "up" = "down";
  let turned = false;
  let sent = false;
  let missingSince: number | undefined;
  return strategy((obs) => {
    if (sent) return { type: "done" };
    const picker = pickerTitled(title)(obs);
    if (!picker) {
      missingSince ??= obs.now_ms;
      const remaining = 5000 - (obs.now_ms - missingSince);
      if (remaining <= 0) return abort("dialog_gone", `the picker for ${what} is not open`);
      return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: remaining };
    }
    missingSince = undefined;
    const selected = picker.rows.find((r) => r.selected);
    if (pressedAt !== undefined && selected?.label === lastSelected) {
      if (obs.now_ms - pressedAt >= 2000) {
        // The end of the list: the other way.
        if (turned) return abort("unexpected", `${what} is not in the picker`);
        turned = true;
        direction = direction === "down" ? "up" : "down";
      } else return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 2000 - (obs.now_ms - pressedAt) };
    }
    pressedAt = undefined;
    if (selected && wanted(selected)) {
      const keys = typeof confirm === "function" ? confirm(picker) : confirm;
      if (!keys) return abort("unexpected", `no safe confirmation key for ${what}`);
      sent = true;
      return { type: "do", actions: [{ type: "keys", keys: toPresses(keys) }] };
    }
    if (presses >= 40) return abort("unexpected", `${what} is not in the picker`);
    // A row shown above or below: straight there.
    const at = picker.rows.findIndex((r) => wanted(r));
    const from = picker.rows.findIndex((r) => r.selected);
    if (at >= 0 && from >= 0) direction = at > from ? "down" : "up";
    presses++;
    pressedAt = obs.now_ms;
    lastSelected = selected?.label;
    return { type: "do", actions: [{ type: "keys", keys: toPresses([direction]) }] };
  });
}

// Only a selection footer allows Enter to navigate. A reasoning footer could save the user's defaults.
const selectMenu = (p: Picker) => (p.enter === "select" ? ["enter"] : undefined);
const MODEL_PICKER = /^Select Model and Effort$/;
const LEVEL_PICKER = /^Select Reasoning Level\b/;
const ADVANCED_LEVEL_PICKER = /^Advanced Reasoning$/;
const MORE_EFFORT = /^More reasoning(?:…|\.\.\.)$/;
const PERMISSIONS_PICKER = /^Update Model Permissions$/;
const FULL_ACCESS_CONFIRMATION = /^Enable full access\?$/;

/** The status line's model and effort, or the `/model` answer: `Model changed to <model> <effort> for this session only`. */
function confirmModel(model: string | undefined, effort: string | undefined): InputStrategy {
  const said = (obs: Observation) => {
    const line = (obs.screen?.lines ?? []).filter((l) => /Model changed to \S+ \S+ for this session only/.test(l)).at(-1);
    const m = line === undefined ? undefined : /Model changed to (\S+) (\S+) for this session only/.exec(line);
    const observed = obs.screen_state?.observed;
    // A previous acknowledgement can still be in the transcript. The live status takes precedence.
    const shownModel = observed?.model ?? m?.[1];
    const shownEffort = observed?.effort ?? (m?.[2] === undefined ? undefined : effortOfLabel(m[2]));
    return obs.screen_state?.input?.ready === true && (model === undefined || shownModel === model) && (effort === undefined || shownEffort === effort);
  };
  return until(said, 5000, `the ${model ?? effort} did not show`);
}

/**
 * The model and the effort for this session only: `/model`, the model's
 * row (the current one to change only the effort), then the reasoning
 * level's row and its confirmation key: `s` when the picker offers that,
 * or Enter when it offers only `enter session`.
 */
function setModel(current: { effort?: string }, model: string | undefined, effort: string | undefined): InputStrategy {
  const levelOf = effort ?? current.effort;
  const advanced = levelOf === "max" || levelOf === "ultra";
  const more = (row: { label: string }) => MORE_EFFORT.test(row.label);
  const requested = (row: { label: string }) => effortOfLabel(row.label) === levelOf;
  // The first partial draw may contain Low but not the More reasoning row yet.
  const readLevel = pickerTitled(LEVEL_PICKER);
  const findAdvanced = until((obs) => readLevel(obs)?.rows.some((row) => more(row) || requested(row)) === true, 5000, `the effort ${levelOf} is not offered`, "unexpected");
  let selectLevel: InputStrategy | undefined;
  const levels = strategy((obs) => {
    if (selectLevel) return selectLevel.step(obs);
    const picker = readLevel(obs);
    if (advanced && !picker?.rows.some((row) => more(row) || requested(row))) {
      const wait = findAdvanced.step(obs);
      if (wait.type !== "abort" || effort !== undefined) return wait;
    }
    if (!picker) return abort("dialog_gone", "the reasoning picker is no longer on screen");
    const session = (p: Picker) => (p.sessionKey ? [p.sessionKey] : undefined);
    if (advanced && picker.rows.some(more)) {
      selectLevel = sequence(
        pickRow(LEVEL_PICKER, more, selectMenu, "more reasoning levels"),
        until((next) => pickerTitled(ADVANCED_LEVEL_PICKER)(next)?.rows.some(requested) === true, 5000, "the advanced reasoning levels did not show"),
        pickRow(ADVANCED_LEVEL_PICKER, requested, session, `the effort ${levelOf}`),
      );
    } else if (levelOf !== undefined && (effort !== undefined || picker.rows.some(requested))) {
      selectLevel = pickRow(LEVEL_PICKER, requested, session, `the effort ${levelOf}`);
    } else {
      const fallback = picker.rows.find((row) => row.default)?.label;
      selectLevel = pickRow(LEVEL_PICKER, (row) => (fallback === undefined ? row.selected : row.label === fallback), session, "the model's default effort");
    }
    return selectLevel.step(obs);
  });
  return sequence(
    noDialog(),
    submitCommand("/model"),
    until((obs) => pickerTitled(MODEL_PICKER)(obs) !== undefined, 5000, "the model picker did not open"),
    pickRow(MODEL_PICKER, (row) => (model === undefined ? row.current : modelOfLabel(row.label) === model), selectMenu, model === undefined ? "the current model" : `the model ${model}`),
    until((obs) => pickerTitled(LEVEL_PICKER)(obs) !== undefined, 5000, "the reasoning levels did not show"),
    levels,
    confirmModel(model, effort),
  );
}

/** A permission preset: `/permissions`, its row, Enter; the screen then says which was requested. */
function setPermissions(value: string): InputStrategy {
  const preset = PERMISSION_PRESETS.find((p) => p.value === value);
  if (!preset) return refuse("unexpected", `${value} is not a permission preset`);
  const applied = (obs: Observation) => obs.screen_state?.input?.ready === true && permissionsShown(obs.screen?.lines ?? []) === value;
  const confirmation = pickerTitled(FULL_ACCESS_CONFIRMATION);
  const confirmFullAccess = pickRow(FULL_ACCESS_CONFIRMATION, (row) => /^Yes, continue anyway$/i.test(row.label), ["enter"], "the confirmation for full access");
  return sequence(
    noDialog(),
    submitCommand("/permissions"),
    until((obs) => pickerTitled(PERMISSIONS_PICKER)(obs) !== undefined, 5000, "the permissions picker did not open"),
    pickRow(PERMISSIONS_PICKER, (row) => row.label.toLowerCase() === preset.label.toLowerCase(), ["enter"], preset.label),
    ...(value === "full-access"
      ? [
          until((obs) => applied(obs) || confirmation(obs) !== undefined, 5000, "the full access confirmation did not show"),
          strategy((obs) => (applied(obs) ? { type: "done" } : confirmFullAccess.step(obs))),
        ]
      : []),
    until(applied, 5000, `${preset.label} did not show`),
  );
}

/** Plan mode on or off: Shift+Tab until the status line shows it (a reasoning level picker it may open keeps the level, `s`). */
function setCollaboration(value: string): InputStrategy {
  if (value !== "plan" && value !== "default") return refuse("unexpected", `${value} is not a collaboration mode`);
  const read = (obs: Observation) => {
    if (pickerTitled(LEVEL_PICKER)(obs)) return undefined;
    const plan = planModeShown(obs.screen?.lines ?? []);
    return plan === undefined ? undefined : plan ? "plan" : "default";
  };
  const picker = strategy((obs) => {
    const level = pickerTitled(LEVEL_PICKER)(obs);
    if (!level) return { type: "done" };
    if (!level.sessionKey) return abort("unexpected", "no session-only key for the plan reasoning level");
    return { type: "do", actions: [{ type: "keys", keys: toPresses([level.sessionKey]) }] };
  });
  return sequence(
    noDialog(),
    inputReady(10_000),
    cycleUntil({ keys: ["shift+tab"], read: (obs) => read(obs) ?? (pickerTitled(LEVEL_PICKER)(obs) ? "picker" : undefined), target: value, maxPresses: 3 }),
    picker,
    inputReady(5000),
  );
}

/** A setting that applies now. */
const setConfig: NonNullable<InputFactories["set_config"]> = (ctx, { id, value }) => {
  const config = ctx.session.config ?? [];
  const current = (key: string) => config.find((c) => c.id === key)?.value;
  if (current(id) === value) return strategy(() => ({ type: "done" }));
  const idle = (change: InputStrategy) =>
    sequence(
      strategy((obs) => (working(obs) ? abort("not_idle", "Wait for the current turn to finish before changing this setting") : { type: "done" })),
      change,
    );
  switch (id) {
    case "mode":
      return idle(setPermissions(value));
    case "collaboration":
      return idle(setCollaboration(value));
    case "model": {
      const effort = current("effort");
      // Luna's submenu still has Max. Do not enter it looking for Ultra when switching from Astra.
      const unavailable = hasModelEfforts(ctx.profile.agent_version) && effort === "ultra" && !modelEfforts(value).includes(effort);
      return idle(setModel(effort && !unavailable ? { effort } : {}, value, undefined));
    }
    case "effort":
      if (!effortOfLabel(value)) return refuse("unexpected", `${value} is not an effort level`);
      return idle(setModel({}, undefined, value));
    default:
      return refuse("unexpected", `${id} is not changed in the running agent`);
  }
};

// ------------------------------------------------------------------ rewind

/** A prompt as the transcript view shows it (whitespace collapsed). */
const flat = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The retained warning count the footer shows (`⚠ 4 warnings · f2 to view`). */
function warningCount(lines: readonly string[] | undefined): number | undefined {
  for (const line of lines ?? []) {
    const count = /⚠\s+(\d+)\s+warnings?\b/.exec(line)?.[1];
    if (count !== undefined) return Number(count);
  }
  return undefined;
}

/** Whether the selected prompt is this one (a very long one may be cut short with `…`). */
function shows(selected: string, prompt: string): boolean {
  const s = flat(selected);
  const p = flat(prompt);
  if (s === p) return true;
  const head = s.replace(/…$/, "").trimEnd();
  return s.endsWith("…") && head.length > 0 && p.startsWith(head);
}

/**
 * Goes back to before the first removed turn: Esc Esc opens the transcript
 * view with the last prompt selected; ← until the selection is that turn's
 * prompt (counting later turns with the same prompt); Enter. The withdrawn
 * prompt comes back into the input box: cleared, then the resend if any.
 */
function rewind(removed: readonly RewindTurn[], resend: TextInputRequest | undefined): InputStrategy {
  const prompts = removed.filter((t) => t.initiator.kind === "user" && t.prompt !== undefined).map((t) => t.prompt!);
  const target = prompts[0];
  if (target === undefined || removed[0]?.prompt !== target) return refuse("unexpected", "the turn to go back to has no prompt to find it by");
  let later = prompts.slice(1).filter((p) => flat(p) === flat(target)).length;
  let phase: "first" | "second" | "view" | "select" | "chosen" = "first";
  let presses = 0;
  let pressedAt: number | undefined;
  let lastSelected: string | undefined;
  // While permissions update, Codex adds one retained warning to the footer and shows no edit hint yet.
  let warningsAtStart: number | undefined;
  let escPresses = 0;
  let escAt = 0;
  const ESC_RETRY_MS = 700;
  const select = strategy((obs) => {
    if (phase === "first") {
      phase = "second";
      warningsAtStart = warningCount(obs.screen?.lines);
      escPresses = 1;
      escAt = obs.now_ms;
      return { type: "do", actions: [{ type: "keys", keys: toPresses(["escape"]) }] };
    }
    if (phase === "second") {
      // The hint says `esc again` (or `esc esc`) to edit the previous message.
      if (!(obs.screen?.lines ?? []).some((l) => /esc (again|esc) to edit/.test(l))) {
        const warnings = warningCount(obs.screen?.lines);
        const warning = warnings !== undefined && (warningsAtStart === undefined || warnings > warningsAtStart);
        if (!warning) {
          if (obs.timed_out) return abort("timed_out", "the first Esc showed nothing");
          return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 3000 };
        }
        const elapsed = obs.now_ms - escAt;
        if (elapsed >= ESC_RETRY_MS) {
          if (escPresses >= 6) return abort("timed_out", "the first Esc showed nothing");
          escPresses++;
          escAt = obs.now_ms;
          return { type: "do", actions: [{ type: "keys", keys: toPresses(["escape"]) }] };
        }
        return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: Math.max(1, ESC_RETRY_MS - elapsed) };
      }
      phase = "view";
      return { type: "do", actions: [{ type: "keys", keys: toPresses(["escape"]) }] };
    }
    if (phase === "view") {
      if (!rewindSelection(obs.screen))
        return obs.timed_out ? abort("timed_out", "the transcript view did not open") : { type: "wait", condition: { type: "screenContains", text: "Browsing transcript" }, timeout_ms: 3000 };
      phase = "select";
    }
    if (phase === "select") {
      const view = rewindSelection(obs.screen);
      if (!view) return abort("dialog_gone", "the transcript view closed");
      if (pressedAt !== undefined && view.selected === lastSelected) {
        if (obs.now_ms - pressedAt >= 3000) return abort("unexpected", "the transcript view did not move (the turn is not in it)");
        return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 3000 - (obs.now_ms - pressedAt) };
      }
      pressedAt = undefined;
      if (view.selected !== undefined && shows(view.selected, target)) {
        if (later === 0) {
          phase = "chosen";
          return { type: "do", actions: [{ type: "keys", keys: toPresses(["enter"]) }] };
        }
        later--;
      }
      if (presses >= removed.length * 3 + 10) return abort("unexpected", "the turn is not in the transcript view");
      presses++;
      pressedAt = obs.now_ms;
      lastSelected = view.selected;
      return { type: "do", actions: [{ type: "keys", keys: toPresses(["left"]) }] };
    }
    // chosen: the view closes, the conversation went back, the prompt is in the input box.
    // Reopening the input can span SessionEnd and the next SessionStart.
    if (rewindSelection(obs.screen) || !rewound(obs.screen) || obs.screen_state?.input?.ready !== true) {
      if (obs.timed_out) return abort("timed_out", "the rewind did not show");
      return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 30_000 };
    }
    return { type: "done" };
  });
  // The input box takes Esc only once it is there (a fork's new process is still starting).
  let waited = false;
  const checks = strategy((obs) => {
    if (obs.screen_state?.dialog || obs.screen_state?.blocker) return abort("dialog_open", "a dialog is open");
    if (working(obs)) return abort("not_idle", "the agent is working");
    if (obs.screen_state?.input?.ready !== true) {
      if (waited && obs.timed_out) return abort("timed_out", "the input box did not show");
      waited = true;
      return { type: "wait", condition: { type: "inputReady" }, timeout_ms: 30_000 };
    }
    if (obs.screen_state.input.empty === false) return abort("input_draft", "the input box holds unsent text");
    return { type: "done" };
  });
  // Codex reloads the conversation for a moment after going back (OSC 7501 working): the resend waits for it.
  let reloading: number | undefined;
  const settled = strategy((obs) => {
    reloading ??= obs.now_ms;
    if (obs.status?.state !== "working" || obs.now_ms - reloading >= 10_000) return { type: "done" };
    return { type: "wait", condition: { type: "status", state: "idle" }, timeout_ms: Math.max(1, 10_000 - (obs.now_ms - reloading)) };
  });
  const steps = [checks, select, settled, clearInput({ maxPresses: 30 })];
  if (resend) steps.push(typeInput(resend));
  return sequence(...steps);
}

/** What a rewind does: the conversation only (files stay); the prompt comes back. */
export function rewindPlan(removed: readonly RewindTurn[]): { files: ("restore" | "keep")[]; returns_text?: string } {
  const prompt = removed[0]?.prompt;
  return { files: ["keep"], ...(prompt === undefined ? {} : { returns_text: prompt }) };
}

// ------------------------------------------------------------------ exit and actions

/** Leaves Codex with `/exit`: interrupts a running turn first and clears a draft. Background terminals are stopped with it. */
function exit(): InputStrategy {
  let interrupted = false;
  const settle = strategy((obs) => {
    if (!working(obs)) return { type: "done" };
    if (interrupted) return obs.timed_out ? { type: "done" } : { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 5000 };
    interrupted = true;
    return { type: "do", actions: [{ type: "keys", keys: toPresses(["escape"]) }] };
  });
  return sequence(settle, clearInput({ maxPresses: 30 }), submitCommand("/exit", { refuseDraft: false }));
}

/** `/review` asks what to review: the uncommitted changes. */
function review(): InputStrategy {
  const PRESET = /^Select a review preset$/;
  const choose = pickRow(PRESET, (row) => /uncommitted changes/i.test(row.label), ["enter"], "the uncommitted changes");
  return sequence(
    noDialog(),
    submitCommand("/review"),
    until((obs) => pickerTitled(PRESET)(obs) !== undefined, 5000, "the review presets did not show"),
    choose,
  );
}

/** What each agent action types. */
function actionText(kind: string, params: Readonly<Record<string, string>> | undefined): string | undefined {
  switch (kind) {
    case "set_goal":
      return params?.text ? `/goal ${params.text}` : undefined;
    case "clear_goal":
      return "/goal clear";
    case "compact":
      return "/compact";
    case "clear":
      return "/clear";
    default:
      return undefined;
  }
}

/** Codex's step machines. `fork` is not one: it forks at launch (`codex fork`). */
export const input: InputFactories = {
  background_stop: (_ctx, request) => {
    if (!("all" in request)) return refuse("task_not_stoppable");
    let phase: "start" | "command" | "submitted" = "start";
    return screenSteps((lines, obs) => {
      if (phase === "start") {
        if (!lines.some((l) => l.includes("/stop to close"))) return { type: "abort", abort: { reason: "task_not_stoppable" } };
        phase = "command";
        return menuCommand(obs, "/stop");
      }
      if (phase === "command") {
        if (obs.screen_state?.input?.text !== "/stop" || !lines.some((l) => /^[›»] \/stop stop all background terminals$/.test(l))) return;
        phase = "submitted";
        return { type: "keys", keys: toPresses(["enter"]) };
      }
      if (obs.screen_state?.observed?.activity === STOPPING_TERMINALS && obs.screen_state?.input?.empty) return { type: "done" };
      return;
    });
  },
  prompt: (ctx, request) => typeInput(request, request.queue ? { submit: [ctx.screen_state?.queue?.submit ?? "tab"] } : {}),
  editQueue: (ctx, { action, texts }) => recalledDraft(texts, { ...(action === "return" ? {} : { edit: ctx.screen_state?.queue?.edit ?? "shift+left" }), submit: action === "promote" }),
  steer: (_ctx, request) => typeInput(request),
  // Esc, only while the agent works (idle, Esc twice opens the transcript view).
  interrupt: () => interruptSafely({ keys: ["escape"], working }),
  respond,
  set_config: setConfig,
  command: (_ctx, { name, args }) => submitCommand(`/${name}${args === undefined || args === "" ? "" : ` ${args}`}`),
  action: (_ctx, { action, params }) => {
    if (action.kind === "review") return review();
    const text = actionText(action.kind, params);
    return text === undefined ? refuse("unexpected", `no way to ${action.kind}`) : submitCommand(text);
  },
  rewind: (_ctx, { resend, removed }) => rewind(removed, resend),
  exit: () => exit(),
};
