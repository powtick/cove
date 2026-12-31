/**
 * agy's step machines (terminal form, 1.5): how each client request becomes
 * keys and pastes, built from the shared blocks of @agent-bridge/adapter.
 *
 * What the recordings and the lab showed, and these rules rest on:
 *
 * - Text goes in as a bracketed paste; Enter submits it once the input box
 *   shows it. While agy works, Enter queues the text for after the turn and
 *   Alt+M sends it into the running turn (a steer). A pasted image path
 *   alone is attached (`📎 N media attached`) and leaves the box.
 * - A slash command's first Enter may only take the completion menu's
 *   choice: when the command is still in the input box, Enter again.
 * - Esc interrupts while working; on a dialog it cancels it (and the turn).
 *   Idle, Esc twice on an empty box opens the rewind view and Ctrl-C twice
 *   quits: neither is pressed idle.
 * - Dialogs: a permission request and a question take the option's number;
 *   the last option of a question (`Write-in...`) takes typed text; folder
 *   trust and the first-run screens move their selection with the arrows,
 *   Enter answers. Option 3 of a command's permission request saves a rule
 *   to the user's settings (`persists`).
 * - The plan waits for its review after the turn: `/artifact` opens the
 *   panel, `y` approves and `n` rejects; agy then sends `[Approved] <file>`
 *   or `[Rejected] <file>` itself.
 * - Shift+Tab cycles the agent mode (auto → plan → default → accept-edits);
 *   it writes no settings. `/model` and `/effort` write the user's default
 *   model: the model and the effort change by restarting.
 * - `/rewind` opens the rewind view (prompts oldest first, `(current)`
 *   selected at the bottom); ↑ to the prompt, Enter: the conversation goes
 *   back to before it and the prompt comes back into the input box. Files
 *   stay as they are.
 * - `/fork` continues in a new conversation forked from this one.
 */

import {
  type Action,
  answerDialogByOption,
  clearInput,
  cycleUntil,
  dialogOnScreen,
  flat,
  type InputContext,
  type InputFactories,
  type InputStrategy,
  inputReady,
  interruptSafely,
  noDialog,
  type Observation,
  queueDraftMatches,
  type RewindTurn,
  recalledDraft,
  refuse,
  type Step,
  sendKeys,
  sentAsMessage,
  sequence,
  strategy,
  submitCommand,
  type TextInputRequest,
  toPresses,
  typeInput,
  until,
  verifiedInput,
  workingByDefault,
} from "@agent-bridge/adapter";
import type { Answer, Interaction, Question } from "@agent-bridge/protocol";
import { MODES } from "./records.js";
import { attachedMedia, forkedFrom, interrupted, matchesDraft, rewindView } from "./screen.js";
import { stopTask } from "./task-input.js";

/** How long a dialog may stay on screen after its answer was typed: while agy works its spinner keeps the screen changing, and a product reads it every few seconds then. */
const GONE_MS = 10_000;

const paste = (text: string): Action => ({ type: "paste", text, bracketed: true });
const abort = (reason: string, message?: string): Step => ({ type: "abort", abort: message === undefined ? { reason } : { reason, message } });

/** How many images the screen says are attached to the message being written. */
const attachedImages = (obs: Observation): number => attachedMedia(obs.screen);

/**
 * How agy takes an input ({@link typeInput}): once it has signed in, each
 * staged image as its path pasted on its own (agy attaches it, and the
 * screen says so), then Enter or `submit`.
 */
const typing = (submit?: readonly string[]) => ({ before: signedIn(), attachedImages, ...(submit ? { submit } : {}) });

/** agy folds long pastes into numbered markers. It counts Unicode code points after trimming final line breaks. */
function foldedPaste(visible: string, expected: string): boolean {
  const marker = /^\[Pasted text #\d+ (?:\+(\d+) lines|(\d+) chars)\]$/.exec(visible);
  if (!marker) return false;
  const text = expected.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  const lines = text.split("\n").length;
  return marker[1] ? lines > 15 && Number(marker[1]) === lines : Number(marker[2]) > 1000 && Number(marker[2]) === [...text].length;
}

function message(ctx: InputContext, request: TextInputRequest, submit: readonly string[]): InputStrategy {
  const options = typing(submit);
  if (!ctx.wait_for_prompt) return typeInput(request, options);
  return verifiedInput(request, {
    ...options,
    clear: ["ctrl+u"],
    matchesText: (obs, visible, expected) => {
      if (!obs.screen_state?.input?.clipped && (visible === expected || foldedPaste(visible, expected))) return true;
      return !!obs.screen && matchesDraft(obs.screen, expected);
    },
  });
}

/**
 * agy loads its hooks once it has signed in, a few seconds after it
 * started (the status line then names the model): a message sent before
 * runs without hooks, and the bridge would not see its turn. Text waits for
 * that (at most `SIGNED_IN_MS`, then it goes anyway); a screen that cannot
 * tell (none, a dialog, a draft) does not hold it. A queue footer hides
 * the model name and already proves that the session has started.
 */
const SIGNED_IN_MS = 15_000;
function signedIn(): InputStrategy {
  let since: number | undefined;
  return strategy((obs) => {
    const st = obs.screen_state;
    if (st?.input?.ready !== true || st.input.empty === false || st.dialog || st.blocker || st.queue !== undefined || st.observed?.model !== undefined) return { type: "done" };
    since ??= obs.now_ms;
    if (obs.timed_out || obs.now_ms - since >= SIGNED_IN_MS) return { type: "done" };
    return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: Math.max(1, SIGNED_IN_MS - (obs.now_ms - since)) };
  });
}

/** Whether agy works on a turn now: OSC 7501 working or blocked (a dialog it waits on), or a busy screen. */
function working(obs: Observation): boolean {
  return workingByDefault(obs) || obs.status?.state === "blocked";
}

/**
 * A slash command, once agy has signed in: pasted and submitted; when the
 * command is still in the input box a moment later (the first Enter took
 * the completion menu's choice), Enter again.
 */
const submit = (text: string, options: { refuseDraft?: boolean } = {}): InputStrategy => sequence(signedIn(), submitCommand(text, options));

// ------------------------------------------------------------------ answers

/**
 * The permission request on screen asks about the interaction's call (`Run
 * <command>?`): another call's request is never answered for it.
 */
function sameRequest(interaction: Interaction): InputStrategy {
  return strategy((obs) => {
    const title = obs.screen_state?.dialog?.title;
    const command =
      typeof interaction.subject?.input === "object" && interaction.subject.input !== null && !Array.isArray(interaction.subject.input)
        ? (interaction.subject.input as { CommandLine?: unknown }).CommandLine
        : undefined;
    const shown = title === undefined ? undefined : /^Run (.*)\?$/s.exec(title)?.[1];
    if (typeof command !== "string" || shown === undefined) return { type: "done" };
    const a = flat(shown).slice(0, 40);
    const b = flat(command).slice(0, 40);
    return a.startsWith(b) || b.startsWith(a) ? { type: "done" } : abort("dialog_gone", "the request on screen is for another call");
  });
}

/** The question on screen: `Question <n>/<m>`. */
const shownQuestion = (obs: Observation): number | undefined => {
  const title = obs.screen_state?.dialog?.kind === "question" ? obs.screen_state.dialog.title : undefined;
  const m = title === undefined ? undefined : /^Question (\d+)\//.exec(title);
  return m ? Number(m[1]) : undefined;
};

/**
 * Whether the screen shows question `index` (1-based) of the set with its
 * text and choices, and Escape skips it: agy's `esc Skip` hint above `esc to
 * cancel`. A mismatch gives the abort to return; `undefined` means verified.
 */
function skippable(obs: Observation, questions: readonly Question[], index: number): Step | undefined {
  const dialog = obs.screen_state?.dialog;
  const expected = questions[index - 1];
  const shown = dialog?.questions?.[0];
  if (
    !obs.screen ||
    obs.screen_state?.blocker ||
    !dialog ||
    !expected ||
    !shown ||
    shownQuestion(obs) !== index ||
    dialog.title !== `Question ${index}/${questions.length}` ||
    flat(expected.text) !== flat(shown.text) ||
    expected.mode !== shown.mode ||
    !expected.options?.length ||
    expected.options.length !== shown.options?.length ||
    !expected.options.every((option, i) => option.id === shown.options?.[i]?.id && option.label === shown.options[i]?.label)
  )
    return abort("dialog_gone", "the screen no longer shows the requested question and choices");
  const rows = obs.screen.lines.map((line) => line.trim()).filter(Boolean);
  if (!/^↑\/↓ [Nn]avigate .*· esc [Ss]kip$/.test(rows.at(-2) ?? "") || !/^esc to cancel\b/.test(rows.at(-1) ?? "")) {
    return abort("capability_missing", "the question has no verified Escape shortcut");
  }
  return undefined;
}

/**
 * Dismisses the set as the terminal does: Escape skips the question on
 * screen and shows the next one, and skipping the last one submits the set
 * with nothing answered. Each Escape follows a check of the question it skips.
 */
function declineQuestions(ctx: InputContext, interaction: Interaction): InputStrategy {
  const questions = interaction.questions ?? [];
  let skipped: number | undefined;
  let sentAt = 0;
  return strategy((obs) => {
    if (obs.cancelled) return abort("cancelled");
    if (obs.local_active) return abort("local_input", "the local user is typing");
    const index = shownQuestion(obs);
    if (skipped !== undefined) {
      // After the last question the set is submitted: the picker leaves, or agy works again before the screen is read.
      const closed = !!obs.screen_state && obs.screen_state.dialog?.kind !== "question";
      if (skipped === questions.length && (closed || obs.status?.state === "working")) return { type: "done" };
      // Before it, only the next question counts; a frame between the two is waited out.
      if (index === undefined || index === skipped) {
        if (obs.timed_out || obs.now_ms - sentAt >= GONE_MS) return abort("timed_out", skipped === questions.length ? `question ${skipped} stayed on screen` : `question ${skipped + 1} did not show`);
        return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: GONE_MS - (obs.now_ms - sentAt) };
      }
      if (index !== skipped + 1) return abort("dialog_gone", "the screen no longer shows the next question");
    } else if (ctx.screen_state && ctx.screen_state.dialog?.id !== obs.screen_state?.dialog?.id) {
      return abort("dialog_gone", "the screen no longer shows the requested question and choices");
    }
    const refused = index === undefined ? abort("dialog_gone", "the screen no longer shows the requested question and choices") : skippable(obs, questions, index);
    if (refused) return refused;
    skipped = index;
    sentAt = obs.now_ms;
    return { type: "do", actions: [{ type: "keys", keys: toPresses(["escape"]) }] };
  });
}

/**
 * Answers a question dialog, one question after the other as the screen
 * shows them (`Question 1/2`): a single choice by its number (agy goes on
 * to the next question, or submits after the last one); several choices by
 * their numbers (each toggles its box), then → to the next question or
 * Enter after the last one ("Submit All"); free text as the last option
 * (`Write-in...`), the text, Enter. A question without an answer is skipped
 * with Escape, which also submits the set after the last question.
 */
function answerQuestions(interaction: Interaction, answers: readonly Answer[]): InputStrategy {
  const questions = interaction.questions ?? [];
  // Skipping every question is a dismissal, never an answer.
  if (!answers.length) return refuse("unexpected", "no answer for any question");
  const steps: InputStrategy[] = [dialogOnScreen("question")];
  questions.forEach((q, index) => {
    const answer = answers.find((a) => a.question === q.id);
    const last = index === questions.length - 1;
    let sentAt: number | undefined;
    steps.push(
      until((obs) => shownQuestion(obs) === index + 1, 5000, `question ${index + 1} is not on screen`, "dialog_gone"),
      strategy((obs) => {
        // Answered: the next question shows, or the dialog leaves (after the last one agy works again; while it works,
        // the screen is read at most every few seconds).
        if (sentAt !== undefined) {
          if (shownQuestion(obs) !== index + 1 || (last && obs.status?.state === "working")) return { type: "done" };
          if (obs.now_ms - sentAt >= GONE_MS) return abort("timed_out", `question ${index + 1} stayed on screen`);
          return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: GONE_MS - (obs.now_ms - sentAt) };
        }
        const dialog = obs.screen_state?.dialog;
        if (!dialog || shownQuestion(obs) !== index + 1) return abort("dialog_gone", "the question left the screen");
        if (!answer) {
          // Skipped, as Escape on this question does at the terminal.
          const refused = skippable(obs, questions, index + 1);
          if (refused) return refused;
          sentAt = obs.now_ms;
          return { type: "do", actions: [{ type: "keys", keys: toPresses(["escape"]) }] };
        }
        const labels = (answer?.options ?? []).map((id) => q.options?.find((o) => o.id === id)?.label);
        if (labels.some((l) => l === undefined)) return abort("unexpected", "an answer names no option of the question");
        const chosen = labels.map((label) => dialog.options.find((o) => o.label === label));
        if (chosen.some((o) => o === undefined)) return abort("unexpected", `an option is not on screen (${labels.join(", ")})`);
        sentAt = obs.now_ms;
        const keys = chosen.flatMap((o) => o!.keys.filter((k) => k !== "enter"));
        if (q.mode === "multi" && chosen.length > 0) return { type: "do", actions: [{ type: "keys", keys: toPresses([...keys, last ? "enter" : "right"]) }] };
        if (chosen.length === 1) return { type: "do", actions: [{ type: "keys", keys: toPresses(chosen[0]!.keys) }] };
        if (chosen.length > 1) return abort("unexpected", "several choices for a question that takes one");
        const writeIn = dialog.options.find((o) => /^Write-in\b/i.test(o.label));
        if (!writeIn || answer?.text === undefined) return abort("unexpected", "no answer for the question");
        return {
          type: "do",
          actions: [
            { type: "keys", keys: toPresses(writeIn.keys.filter((k) => k !== "enter")) },
            { type: "delay", ms: 300 },
            paste(answer.text),
            { type: "delay", ms: 200 },
            { type: "keys", keys: toPresses(["enter"]) },
          ],
        };
      }),
    );
  });
  steps.push(until((obs) => obs.screen_state?.dialog?.kind !== "question" || obs.status?.state === "working", GONE_MS, "the question stayed on screen"));
  return sequence(...steps);
}

/**
 * Feedback on a rejected plan, sent as the next message once agy is free:
 * in plan mode that is how agy is told what to change, and it revises the
 * plan in that new turn. The message is the client's (`sentAsMessage`).
 */
function feedbackAfter(feedback: string): InputStrategy[] {
  return [
    until((obs) => obs.screen_state?.input?.ready === true && obs.status?.state !== "working", 15_000, "the input box did not come back"),
    clearInput({ keys: ["ctrl+u"], maxPresses: 10 }),
    typeInput({ input_id: "", parts: [{ type: "text", text: feedback }], text: feedback }, typing()),
    sentAsMessage(feedback),
  ];
}

/**
 * The plan review: `/artifact` opens the panel (unless it is open), `y`
 * approves and `n` rejects the plan; agy closes the panel once nothing is
 * left to review (Esc closes it otherwise). The panel takes no text.
 */
function reviewPlan(approve: boolean): InputStrategy {
  const panel = (obs: Observation) => obs.screen_state?.dialog?.kind === "plan_approval";
  // `/artifact` opens the panel, unless it is open already.
  let opening: InputStrategy | undefined;
  const open = strategy((obs) => {
    if (!opening) {
      if (panel(obs)) return { type: "done" };
      opening = submit("/artifact");
    }
    return opening.step(obs);
  });
  // Esc closes a panel left open, never once agy goes on (Esc then interrupts the turn the answer started).
  let closed = false;
  const close = strategy((obs) => {
    if (!panel(obs) || closed || obs.status?.state === "working" || obs.screen_state?.busy === true) return { type: "done" };
    closed = true;
    return { type: "do", actions: [{ type: "keys", keys: toPresses(["escape"]) }] };
  });
  let pressed = false;
  const press = strategy((obs) => {
    if (pressed) return { type: "done" };
    if (!panel(obs)) return abort("dialog_gone", "the review panel closed");
    pressed = true;
    return { type: "do", actions: [{ type: "keys", keys: toPresses([approve ? "y" : "n"]) }] };
  });
  // The panel answers at once: it closes, or shows the next artifact.
  let waited: number | undefined;
  const settled = strategy((obs) => {
    waited ??= obs.now_ms;
    if (!panel(obs) || obs.status?.state === "working" || obs.now_ms - waited >= 3000) return { type: "done" };
    return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: Math.max(1, 3000 - (obs.now_ms - waited)) };
  });
  return sequence(open, until(panel, 5000, "the review panel did not open", "dialog_gone"), press, settled, close);
}

/**
 * The answer to an interaction, always by keys on screen (agy has no
 * permission hook to hold):
 *
 * - a permission request: the option's number, after checking it asks
 *   about the same call; a no ends the turn (the dialog takes no reason);
 * - a question: each answer typed into the question dialog;
 * - the plan review: `y` or `n` in the review panel; telling agy what to
 *   change (`requires_text`, an option of ABP's own) is `n`, then the
 *   feedback as the next message;
 * - a startup screen (trust this folder, the first-run screens): the option.
 */
const respond: NonNullable<InputFactories["respond"]> = (ctx, request) => {
  const { interaction } = request;
  const option = interaction.options.find((o) => o.id === request.option);
  const keys = () => answerDialogByOption({ option: request.option!, ...(request.allow_persist ? { allowPersist: true } : {}), goneTimeoutMs: GONE_MS });
  switch (interaction.kind) {
    case "permission": {
      if (request.edited_input !== undefined) return refuse("unexpected", "agy cannot approve with changed parameters");
      if (!option) return refuse("unexpected", `no option ${request.option}`);
      return sequence(dialogOnScreen("permission"), sameRequest(interaction), keys());
    }
    case "question":
      if (request.action === "decline" || request.action === "cancel") return declineQuestions(ctx, interaction);
      return answerQuestions(interaction, request.answers ?? []);
    case "plan_approval":
      if (!option) return refuse("unexpected", `no option ${request.option}`);
      if (!option.requires_text) return reviewPlan(option.kind.startsWith("allow"));
      if (request.reason === undefined) return refuse("unexpected", "no feedback");
      return sequence(reviewPlan(false), ...feedbackAfter(request.reason));
    case "dialog":
      if (!option) return refuse("unexpected", `no option ${request.option}`);
      return sequence(dialogOnScreen("dialog"), keys());
    default:
      return refuse("unexpected", `interactions of kind ${interaction.kind} are answered at the terminal`);
  }
};

// ------------------------------------------------------------------ settings

/** The agent mode: Shift+Tab until the status line shows it (it writes no settings). */
function setMode(value: string): InputStrategy {
  if (!(MODES as readonly string[]).includes(value)) return refuse("unexpected", `${value} is not an agent mode`);
  return sequence(noDialog(), inputReady(10_000), cycleUntil({ keys: ["shift+tab"], read: (obs) => obs.screen_state?.observed?.mode, target: value, maxPresses: MODES.length }));
}

/** A setting that applies now: the agent mode. The model and the effort restart agy (`/model` and `/effort` write the default). */
const setConfig: NonNullable<InputFactories["set_config"]> = (ctx, { id, value }) => {
  const current = (ctx.session.config ?? []).find((c) => c.id === id)?.value;
  if (current === value) return strategy(() => ({ type: "done" }));
  if (id === "mode") return setMode(value);
  return refuse("unexpected", `${id} is not changed in the running agent`);
};

// ------------------------------------------------------------------ rewind and fork

/** Whether the selected prompt is this one (a very long one may be cut short with `...`). */
function shows(selected: string, prompt: string): boolean {
  const s = flat(selected);
  const p = flat(prompt);
  if (s === p) return true;
  const head = s.replace(/(…|\.\.\.)$/, "").trimEnd();
  return s !== head && head.length > 0 && p.startsWith(head);
}

/** The input box takes keys: no dialog, agy idle, nothing typed (a fork's new process waits for its box). */
function idleAndEmpty(): InputStrategy {
  let waited = false;
  return strategy((obs) => {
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
}

/**
 * Goes back to before the first removed turn: `/rewind` opens the view with
 * `(current)` selected; ↑ until the selection is that turn's prompt
 * (counting later turns with the same prompt); Enter. The prompt comes back
 * into the input box: cleared, then the resend if any.
 */
function rewind(removed: readonly RewindTurn[], resend: TextInputRequest | undefined): InputStrategy {
  const prompts = removed.filter((t) => t.initiator.kind === "user" && t.prompt !== undefined).map((t) => t.prompt!);
  const target = prompts[0];
  if (target === undefined || removed[0]?.prompt !== target) return refuse("unexpected", "the turn to go back to has no prompt to find it by");
  let later = prompts.slice(1).filter((p) => flat(p) === flat(target)).length;
  let phase: "view" | "select" | "chosen" = "view";
  let presses = 0;
  let pressedAt: number | undefined;
  let lastSelected: number | undefined;
  const select = strategy((obs) => {
    if (phase === "view") {
      if (!rewindView(obs.screen))
        return obs.timed_out ? abort("timed_out", "the rewind view did not open") : { type: "wait", condition: { type: "screenContains", text: "Rewind Conversation" }, timeout_ms: 5000 };
      phase = "select";
    }
    if (phase === "select") {
      const view = rewindView(obs.screen);
      if (!view) return abort("dialog_gone", "the rewind view closed");
      if (pressedAt !== undefined && view.selected === lastSelected) {
        if (obs.now_ms - pressedAt >= 3000) return abort("unexpected", "the rewind view did not move (the turn is not in it)");
        return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 3000 - (obs.now_ms - pressedAt) };
      }
      pressedAt = undefined;
      const selected = view.selected >= 0 && view.selected < view.prompts.length ? view.prompts[view.selected] : undefined;
      if (selected !== undefined && shows(selected, target)) {
        if (later === 0) {
          phase = "chosen";
          return { type: "do", actions: [{ type: "keys", keys: toPresses(["enter"]) }] };
        }
        later--;
      }
      if (presses >= removed.length * 3 + view.prompts.length + 5) return abort("unexpected", "the turn is not in the rewind view");
      presses++;
      pressedAt = obs.now_ms;
      lastSelected = view.selected;
      return { type: "do", actions: [{ type: "keys", keys: toPresses(["up"]) }] };
    }
    // chosen: the view closes and the prompt is back in the input box.
    if (rewindView(obs.screen) || obs.screen_state?.input?.ready !== true) {
      if (obs.timed_out) return abort("timed_out", "the rewind did not show");
      return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 5000 };
    }
    return { type: "done" };
  });
  const steps = [idleAndEmpty(), submit("/rewind"), select, clearInput({ keys: ["ctrl+u"], maxPresses: 30 })];
  if (resend) steps.push(typeInput(resend, typing()));
  return sequence(...steps);
}

/** What a rewind does: the conversation only (files stay); the prompt comes back. */
export function rewindPlan(removed: readonly RewindTurn[]): { files: ("restore" | "keep")[]; returns_text?: string } {
  const prompt = removed[0]?.prompt;
  return { files: ["keep"], ...(prompt === undefined ? {} : { returns_text: prompt }) };
}

/** `/fork`: agy goes on in a new conversation forked from this one (`Forked conversation.` on screen). */
function fork(): InputStrategy {
  return sequence(
    idleAndEmpty(),
    submit("/fork"),
    until((obs) => forkedFrom(obs.screen) !== undefined || (obs.screen?.lines ?? []).some((l) => /Forked conversation\./.test(l)), 10_000, "agy did not say it forked"),
  );
}

// ------------------------------------------------------------------ exit and actions

/** Leaves agy with `/exit`: interrupts a running turn first and clears a draft. */
function exit(ctx: InputContext): InputStrategy {
  let interruptedAt: number | undefined;
  const settle = strategy((obs) => {
    // agy keeps OSC working while a schedule is armed, even after the foreground Stop.
    const screen = obs.screen_state;
    const onlyBackground = screen?.busy === false && screen.input?.ready && screen.observed?.background_count && !ctx.session.state?.turn;
    if (onlyBackground || !working(obs) || interrupted(obs.screen)) return { type: "done" };
    if (interruptedAt !== undefined) return obs.timed_out || obs.now_ms - interruptedAt >= 5000 ? { type: "done" } : { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 5000 };
    interruptedAt = obs.now_ms;
    return { type: "do", actions: [{ type: "keys", keys: toPresses(["escape"]) }] };
  });
  // A view over the input box (the review panel, a picker) closes with Esc.
  const views = strategy((obs) => (obs.screen_state?.dialog && !obs.screen_state.blocker ? { type: "do", actions: [{ type: "keys", keys: toPresses(["escape"]) }] } : { type: "done" }));
  return sequence(settle, views, clearInput({ keys: ["ctrl+u"], maxPresses: 30 }), submitCommand("/exit", { refuseDraft: false }));
}

/** What each agent action types. */
function actionText(kind: string): string | undefined {
  switch (kind) {
    case "compact":
      return "/compact";
    case "clear":
      return "/clear";
    default:
      return undefined;
  }
}

/** Only idle Escape removes media. During a turn it would interrupt the agent. */
function returnedMedia(images: number, texts: string[]): InputStrategy {
  const expected = flat(texts.join("\n"));
  let removed = false;
  const release = strategy((obs) => {
    const state = obs.screen_state;
    if (obs.cancelled || obs.local_active || state?.dialog || state?.blocker || obs.timed_out) return abort("input_not_editable", "the returned media changed");
    const count = attachedImages(obs);
    if (removed && !count) return { type: "done" };
    if (!removed && state?.input?.ready && !state.busy && interrupted(obs.screen) && count === images && (expected ? queueDraftMatches(state.input, expected) : !state.input.text)) {
      removed = true;
      return { type: "do", actions: [{ type: "keys", keys: toPresses(["escape"]) }] };
    }
    return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: GONE_MS };
  });
  return expected ? sequence(release, recalledDraft(texts, {})) : release;
}

/** agy's step machines. */
export const input: InputFactories = {
  background_stop: stopTask,
  prompt: (ctx, request) => message(ctx, request, request.queue && ctx.facts?.agy_submit === "steer" ? ["alt+m"] : ["enter"]),
  steer: (ctx, request) => message(ctx, request, ctx.screen_state?.queue?.promote ?? [ctx.facts?.agy_submit === "steer" ? "enter" : "alt+m"]),
  editQueue: (ctx, { action, texts, images, plain }) => {
    if (action === "promote") return sendKeys(ctx.screen_state?.queue?.promote ?? [ctx.facts?.agy_submit === "steer" ? "enter" : "alt+m"]);
    if (images) return action === "return" && plain ? returnedMedia(images, plain) : refuse("input_not_editable", "clearing attached media would interrupt this turn");
    return recalledDraft(texts, action === "cancel" ? { edit: "up" } : {});
  },
  interrupt: () => interruptSafely({ keys: ["escape"], working }),
  respond,
  set_config: setConfig,
  command: (_ctx, { name, args }) => submit(`/${name}${args === undefined || args === "" ? "" : ` ${args}`}`),
  action: (_ctx, { action }) => {
    const text = actionText(action.kind);
    return text === undefined ? refuse("unexpected", `no way to ${action.kind}`) : submit(text);
  },
  rewind: (_ctx, { resend, removed }) => rewind(removed, resend),
  fork: () => fork(),
  exit,
};
