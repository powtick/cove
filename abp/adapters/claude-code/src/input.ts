/**
 * Claude Code's step machines (terminal form, 2.1.322): how each client
 * request becomes keys, pastes or a reply to a held hook, built from the
 * shared blocks of @agent-bridge/adapter.
 *
 * What the recordings showed and these rules rest on:
 *
 * - A bracketed paste followed at once by Enter submits, long pastes too.
 *   A pasted file path alone becomes an image (`[Image #N]`); inside other
 *   text it stays text, so staged images are pasted on their own.
 * - A permission dialog and its `PermissionRequest` hook run side by side:
 *   allowing or denying through the held hook closes the dialog (a deny
 *   through the hook does not interrupt the turn, unlike `No` on screen).
 *   Question answers prefer the hook while held. Options that change more
 *   than this one call (always allow, switch to auto mode) are pressed on
 *   the dialog: a hook reply never carries rule updates.
 * - Plan approval and the MCP form are answered on screen.
 * - Esc interrupts while working; Ctrl-C twice quits and Esc twice on an
 *   empty input box opens the rewind view, so neither is ever pressed idle.
 * - The permission mode cycles with Shift+Tab (manual, accept edits, plan,
 *   auto) and only the screen shows the change at once. `/model <name>` and
 *   `/effort <level>` save the user's default; the `/model` picker's `s`
 *   applies its choice to this session only, and ←/→ there set the effort.
 * - `/rewind` opens the rewind view: the user messages, newest at the
 *   bottom above `(current)`; ↑ selects, Enter asks what to restore.
 */

import {
  type Action,
  answerDialogByOption,
  answerViaHook,
  clearInput,
  cycleUntil,
  dialogStillShown,
  type InputFactories,
  type InputStrategy,
  interruptSafely,
  type Observation,
  pasteAndSubmit,
  type RewindTurn,
  recalledDraft,
  refuse,
  type Step,
  sendKeys,
  sequence,
  strategy,
  type TextInputRequest,
  toPresses,
  typeInput,
} from "@agent-bridge/adapter";
import type { Interaction, JsonValue } from "@agent-bridge/protocol";
import { answerQuestions, declineQuestions } from "./question-input.js";
import { BYPASS_CYCLE_MODES, CYCLE_MODES, EFFORT_LEVELS } from "./records.js";
import { PICKER_TEXT } from "./screen.js";
import { messageChild, stoppedMonitorFooter, stopTask } from "./task-input.js";

const abort = (reason: string, message?: string): Step => ({ type: "abort", abort: message === undefined ? { reason } : { reason, message } });

/** Whether the agent works on a turn now: an OSC 7501 report of work or of a dialog, or a busy screen. */
function working(obs: Observation): boolean {
  const state = obs.status?.state;
  return state === "working" || state === "blocked" || obs.screen_state?.busy === true;
}

// ------------------------------------------------------------------ answers

/** The form's buttons are selected (after the last field): `❯ Accept    Decline`. */
const BUTTONS = /^\s*❯\s+Accept\b/;

/**
 * A form on screen: each value typed into its field, in order (↓ to the
 * next); once the buttons are selected, Accept (or Decline next to it), or
 * Esc to cancel. Keys pressed before the buttons show are lost.
 */
function answerForm(interaction: Interaction, values: Readonly<Record<string, JsonValue>>, action: "accept" | "decline" | "cancel"): InputStrategy {
  let dialog: string | undefined;
  let phase: "fields" | "buttons" | "sent" = "fields";
  return strategy((obs) => {
    if (phase === "sent") {
      if (dialog === undefined || !dialogStillShown(obs, dialog)) return { type: "done" };
      if (obs.timed_out) return abort("timed_out", "the form stayed on screen");
      return { type: "wait", condition: { type: "dialogGone", dialog }, timeout_ms: 5000 };
    }
    const shown = obs.screen_state?.dialog;
    if (phase === "buttons") {
      if (!shown || shown.id !== dialog) return abort("dialog_gone", "the form left the screen");
      if (!(obs.screen?.lines ?? []).some((l) => BUTTONS.test(l))) {
        if (obs.timed_out) return abort("timed_out", "the form's buttons were not selected");
        return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 5000 };
      }
      phase = "sent";
      return { type: "do", actions: [{ type: "keys", keys: toPresses(action === "decline" ? ["right", "enter"] : ["enter"]) }] };
    }
    if (shown?.kind !== "form") return abort("dialog_gone", "the form is not on screen");
    dialog = shown.id;
    if (action === "cancel") {
      phase = "sent";
      return { type: "do", actions: [{ type: "keys", keys: toPresses(["escape"]) }] };
    }
    const actions: Action[] = [];
    for (const field of interaction.fields ?? []) {
      const value = values[field.id];
      if (value !== undefined && value !== null) {
        if (typeof value !== "string" && typeof value !== "number") return abort("unexpected", `a ${field.type} field is answered at the terminal`);
        actions.push({ type: "type", text: String(value) });
      }
      actions.push({ type: "keys", keys: toPresses(["down"]) });
    }
    phase = "buttons";
    return { type: "do", actions };
  });
}

/**
 * The answer to an interaction:
 *
 * - a permission: allow once or deny through the held hook (with a reason,
 *   or edited parameters), else by the option's keys on the dialog; options
 *   that change more than this call are always pressed on the dialog;
 * - a question: submit answers through the held hook or the live Ask
 *   picker. Dismiss only with Escape on the verified picker;
 * - a plan approval, a folder trust dialog: the option's keys on screen,
 *   with the feedback typed for the option that takes one;
 * - a form: typed into the form on screen.
 */
const respond: NonNullable<InputFactories["respond"]> = (ctx, request) => {
  const { interaction } = request;
  const option = interaction.options.find((o) => o.id === request.option);
  const keys = (text?: string) =>
    answerDialogByOption({ option: request.option!, ...(request.allow_persist ? { allowPersist: true } : {}), ...(text === undefined ? {} : { text }), goneTimeoutMs: 5000 });
  switch (interaction.kind) {
    case "permission": {
      if (request.edited_input !== undefined)
        return answerViaHook(interaction.id, { kind: "allow", updated_input: request.edited_input }, refuse("unexpected", "approving with edited parameters needs the held hook"));
      if (!option) return refuse("unexpected", `no option ${request.option}`);
      if (option.kind === "allow_once") return answerViaHook(interaction.id, { kind: "allow" }, keys());
      if (option.kind === "deny") return answerViaHook(interaction.id, { kind: "deny", ...(request.reason === undefined ? {} : { reason: request.reason }) }, keys());
      return keys();
    }
    case "question": {
      const answers = request.answers ?? [];
      const route =
        request.action === "decline" || request.action === "cancel"
          ? declineQuestions(ctx, interaction)
          : answerViaHook(interaction.id, { kind: "allow", answers: [...answers] }, answerQuestions(ctx, interaction, answers));
      return strategy((obs) => (obs.local_active ? abort("local_input", "the local user is typing") : route.step(obs)));
    }
    case "plan_approval":
    case "dialog":
      if (!option) return refuse("unexpected", `no option ${request.option}`);
      return keys(option.requires_text ? request.reason : undefined);
    case "form":
      return answerForm(interaction, request.values ?? {}, request.action ?? "accept");
    default:
      return refuse("unexpected", `interactions of kind ${interaction.kind} are answered at the terminal`);
  }
};

// ------------------------------------------------------------------ settings

/** The permission mode the status line shows. */
const shownMode = (obs: Observation): string | undefined => obs.screen_state?.observed?.mode;
/** The effort the `/model` picker or the line above the input box shows. */
const shownEffort = (obs: Observation): string | undefined => obs.screen_state?.observed?.effort;

/** Refuses while a dialog or a startup screen is shown: keys would land on it. */
const noDialog = (): InputStrategy => strategy((obs) => (obs.screen_state?.dialog || obs.screen_state?.blocker ? abort("dialog_open", "a dialog is open") : { type: "done" }));

/** Waits until a condition read from the observation holds. */
function until(holds: (obs: Observation) => boolean, timeoutMs: number, what: string): InputStrategy {
  let waited = false;
  return strategy((obs) => {
    if (holds(obs)) return { type: "done" };
    if (waited && obs.timed_out) return abort("timed_out", what);
    waited = true;
    return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: timeoutMs };
  });
}

/**
 * The effort for this session only: the `/model` picker, ←/→ until it
 * shows the level, then `s` (Enter would save it as the user's default).
 */
function setEffort(value: string): InputStrategy {
  const target = EFFORT_LEVELS.indexOf(value as (typeof EFFORT_LEVELS)[number]);
  if (target < 0) return refuse("unexpected", `${value} is not an effort level`);
  const picker = (obs: Observation) => obs.screen?.lines.some((l) => l.includes(PICKER_TEXT)) === true;
  return sequence(
    pasteAndSubmit("/model"),
    until(picker, 5000, "the model picker did not open"),
    cycleUntil({
      keys: (current) => [EFFORT_LEVELS.indexOf(current as (typeof EFFORT_LEVELS)[number]) < target ? "right" : "left"],
      read: shownEffort,
      target: value,
      maxPresses: EFFORT_LEVELS.length,
    }),
    strategy((obs) => (picker(obs) ? { type: "done" } : abort("unexpected", "the model picker closed"))),
    // Only this session: the picker's `s`.
    sendKeys(["s"]),
    confirmEffort(value),
  );
}

/**
 * After `s`: a conversation cached at the old effort is asked about first
 * (`Change effort level?`, `Yes, switch to low`), then the answer says so
 * (`… for this session only with low effort`); the mark above the input box
 * shows only for a while.
 */
function confirmEffort(value: string): InputStrategy {
  let confirmed = false;
  let since: number | undefined;
  const ask = new RegExp(`^\\s*(?:❯\\s*)?(\\d+)\\.\\s+Yes, switch to ${value}\\b`);
  return strategy((obs) => {
    const lines = obs.screen?.lines ?? [];
    if (!lines.some((l) => l.includes(PICKER_TEXT)) && (lines.some((l) => l.includes(`with ${value} effort`)) || shownEffort(obs) === value)) return { type: "done" };
    since ??= obs.now_ms;
    const yes = lines.map((l) => ask.exec(l)?.[1]).find((n) => n !== undefined);
    if (yes !== undefined && !confirmed) {
      confirmed = true;
      since = obs.now_ms;
      return { type: "do", actions: [{ type: "keys", keys: toPresses([yes]) }] };
    }
    if (obs.now_ms - since >= 5000) return abort("timed_out", `the effort ${value} did not show`);
    return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 5000 - (obs.now_ms - since) };
  });
}

/** A setting that applies now: the permission mode (Shift+Tab) or the effort (the `/model` picker). The model applies by restarting. */
const setConfig: NonNullable<InputFactories["set_config"]> = (ctx, { id, value }) => {
  const current = ctx.session.config?.find((c) => c.id === id)?.value;
  if (id === "mode") {
    const offered = ctx.session.config?.find((c) => c.id === "mode")?.choices?.map((c) => c.value);
    const allowed: readonly string[] = offered?.includes("bypassPermissions") ? BYPASS_CYCLE_MODES : CYCLE_MODES;
    if (!allowed.includes(value)) return refuse("unexpected", `${value} is not one of the modes Shift+Tab cycles through`);
    // The status line shows the mode; before any screen was seen, the mode the agent reported.
    const read = (obs: Observation) => (obs.screen_state === undefined ? current : shownMode(obs));
    return sequence(noDialog(), cycleUntil({ keys: ["shift+tab"], read, target: value, maxPresses: allowed.length }));
  }
  if (id === "effort") {
    if (current === value) return strategy(() => ({ type: "done" }));
    return sequence(noDialog(), setEffort(value));
  }
  return refuse("unexpected", `${id} is not changed in the running agent`);
};

// ------------------------------------------------------------------ rewind

/** The first line of a prompt, as the rewind view lists it (whitespace collapsed). */
const firstLine = (text: string): string => (text.split("\n").find((l) => l.trim() !== "") ?? "").replace(/\s+/g, " ").trim();

/** Whether a row of the rewind view shows this prompt (long ones are cut short with `…`). */
function rowShows(row: string, prompt: string): boolean {
  const shown = row.replace(/\s+/g, " ").trim();
  if (shown === prompt) return true;
  if (!shown.endsWith("…")) return false;
  const head = shown.slice(0, -1).trimEnd();
  return head.length > 0 && prompt.startsWith(head);
}

/** The rewind view's rows below its heading, and which one is selected. */
function rewindRows(obs: Observation): { rows: string[]; selected?: string } | undefined {
  const lines = obs.screen?.lines ?? [];
  const at = lines.findIndex((l) => /Restore the code and\/or conversation to the point before/.test(l));
  if (at < 0) return undefined;
  const rows = lines.slice(at + 1);
  const selected = rows.map((l) => /^\s*❯\s+(.*\S)\s*$/.exec(l)?.[1]).find((t) => t !== undefined);
  return { rows, ...(selected === undefined ? {} : { selected }) };
}

/** The confirmation of the rewind view: the prompt it quotes and its numbered options. */
function rewindConfirm(obs: Observation): { quoted: string; options: { number: string; label: string }[] } | undefined {
  const lines = obs.screen?.lines ?? [];
  const at = lines.findIndex((l) => /^\s*(?:Confirm you want to restore|Restore) to the point before you sent this message:/.test(l));
  if (at < 0) return undefined;
  const quoted =
    lines
      .slice(at + 1)
      .find((l) => /^\s*│/.test(l))
      ?.replace(/^\s*│\s*/, "")
      .trim() ?? "";
  const options = lines.slice(at + 1).flatMap((l) => {
    const m = /^\s*(?:❯|↓|↑)?\s*(\d+)\.\s+(.*\S)\s*$/.exec(l);
    return m ? [{ number: m[1]!, label: m[2]! }] : [];
  });
  return { quoted, options };
}

/**
 * Goes back to before the first removed turn with `/rewind`: selects that
 * turn's prompt in the view (counting later turns with the same prompt),
 * checks the confirmation quotes it, restores the conversation (and the
 * code, when asked and offered), clears the withdrawn text the input box
 * gets back, and sends the resend if there is one.
 */
function rewind(removed: readonly RewindTurn[], files: "restore" | "keep", resend: TextInputRequest | undefined): InputStrategy {
  const prompts = removed.filter((t) => t.initiator.kind === "user" && t.prompt !== undefined).map((t) => firstLine(t.prompt!));
  const target = prompts[0];
  if (target === undefined || firstLine(removed[0]?.prompt ?? "") !== target) return refuse("unexpected", "the turn to go back to has no prompt to find it by");
  let later = prompts.slice(1).filter((p) => p === target).length;
  let phase: "open" | "view" | "select" | "confirm" | "chosen" | "cancelled" = "open";
  let presses = 0;
  let pressedAt: number | undefined;
  let lastSelected: string | undefined;
  const select = strategy((obs) => {
    // Every phase returns; `view` falls through to `select` once the view shows.
    if (phase === "open") {
      phase = "view";
      return {
        type: "do",
        actions: [
          { type: "paste", text: "/rewind", bracketed: true },
          { type: "keys", keys: toPresses(["enter"]) },
        ],
      };
    }
    if (phase === "view") {
      if (!rewindRows(obs))
        return obs.timed_out
          ? abort("timed_out", "the rewind view did not open")
          : { type: "wait", condition: { type: "screenContains", text: "Restore the code and/or conversation" }, timeout_ms: 5000 };
      phase = "select";
    }
    if (phase === "select") {
      const view = rewindRows(obs);
      if (!view) return abort("dialog_gone", "the rewind view closed");
      if (pressedAt !== undefined && view.selected === lastSelected) {
        if (obs.now_ms - pressedAt >= 3000) return abort("timed_out", "the rewind view did not move");
        return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 3000 - (obs.now_ms - pressedAt) };
      }
      pressedAt = undefined;
      if (view.selected !== undefined && rowShows(view.selected, target)) {
        if (later === 0) {
          phase = "confirm";
          return { type: "do", actions: [{ type: "keys", keys: toPresses(["enter"]) }] };
        }
        later--;
      }
      if (presses >= removed.length * 3 + 10) return abort("unexpected", "the turn is not in the rewind view");
      presses++;
      pressedAt = obs.now_ms;
      lastSelected = view.selected;
      return { type: "do", actions: [{ type: "keys", keys: toPresses(["up"]) }] };
    }
    if (phase === "confirm") {
      const confirm = rewindConfirm(obs);
      if (!confirm)
        return obs.timed_out
          ? abort("timed_out", "the rewind view asked nothing")
          : { type: "wait", condition: { type: "screenContains", text: "to the point before you sent this message:" }, timeout_ms: 5000 };
      const both = confirm.options.find((o) => /^Restore code and conversation$/i.test(o.label));
      const conversation = confirm.options.find((o) => /^Restore conversation$/i.test(o.label));
      // Restoring files only where the agent offers it (no file changed: the conversation alone is the same).
      const choice = files === "restore" && both ? both : conversation;
      // The title can arrive in the middle of a paint, with the picker's text still on the quote line.
      // Wait for the complete action label below it. A visible prefix without an ellipsis is still being drawn.
      const quote = confirm.quoted.replace(/\s+/g, " ");
      const incomplete = !quote || (target.startsWith(quote) && quote !== target);
      if (incomplete || (!choice && !confirm.options.some((o) => /^Never mind$/i.test(o.label))))
        return obs.timed_out ? abort("timed_out", "the rewind confirmation did not finish drawing") : { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 5000 };
      if (!rowShows(quote, target)) {
        // Another message was selected: leave the view (back to the list, then out of it).
        phase = "cancelled";
        return {
          type: "do",
          actions: [
            { type: "keys", keys: toPresses(["escape"]) },
            { type: "delay", ms: 300 },
            { type: "keys", keys: toPresses(["escape"]) },
          ],
        };
      }
      if (!choice) return abort("unexpected", "the rewind view offers no way to restore the conversation");
      phase = "chosen";
      return { type: "do", actions: [{ type: "keys", keys: toPresses([choice.number]) }] };
    }
    if (phase === "cancelled") return abort("unexpected", `the rewind view selected another message than "${target}"`);
    // chosen
    if (rewindConfirm(obs) || rewindRows(obs)) return obs.timed_out ? abort("timed_out", "the rewind view stayed open") : { type: "wait", condition: { type: "inputReady" }, timeout_ms: 5000 };
    if (obs.screen_state?.input?.ready !== true && !obs.timed_out) return { type: "wait", condition: { type: "inputReady" }, timeout_ms: 5000 };
    return { type: "done" };
  });
  // The input box takes `/rewind` only once it is there (a fork's new process is still starting).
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
  // The withdrawn prompt comes back into the input box: the client has it as `returns_text`.
  const steps = [checks, select, clearInput({ maxPresses: 30 })];
  if (resend) steps.push(typeInput(resend));
  return sequence(...steps);
}

/** What a rewind does with files, and the prompt it gives back. */
export function rewindPlan(removed: readonly RewindTurn[]): { files: ("restore" | "keep")[]; returns_text?: string } {
  const prompt = removed[0]?.prompt;
  return { files: ["keep", "restore"], ...(prompt === undefined ? {} : { returns_text: prompt }) };
}

// ------------------------------------------------------------------ exit

/** Leaves Claude Code with `/exit`: interrupts a running turn first, clears a draft, and stops background work when it asks. */
function exit(): InputStrategy {
  let interrupted = false;
  const settle = strategy((obs) => {
    if (!working(obs)) return { type: "done" };
    if (interrupted) return obs.timed_out ? { type: "done" } : { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 5000 };
    interrupted = true;
    return { type: "do", actions: [{ type: "keys", keys: toPresses(["escape"]) }] };
  });
  let asked = false;
  let stopped = false;
  const background = strategy((obs) => {
    if (stopped) return { type: "done" };
    const lines = obs.screen?.lines ?? [];
    const shown = lines.some((l) => /Background work is running/.test(l));
    const stop = shown ? lines.map((l) => /^\s*(?:❯\s*)?(\d+)\.\s+Exit and stop/.exec(l)?.[1]).find((n) => n !== undefined) : undefined;
    if (stop) {
      stopped = true;
      return { type: "do", actions: [{ type: "keys", keys: toPresses([stop]) }] };
    }
    if (asked && (obs.timed_out || shown)) return { type: "done" };
    asked = true;
    return { type: "wait", condition: { type: "screenContains", text: "Background work is running" }, timeout_ms: 3000 };
  });
  return sequence(settle, clearInput({ maxPresses: 30 }), pasteAndSubmit("/exit", { refuseWhileDialog: false, refuseDraft: false }), background);
}

// ------------------------------------------------------------------ actions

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
    case "review":
      return "/review";
    default:
      return undefined;
  }
}

/** A child can remain foregrounded after delivery. Esc would interrupt it. */
function inParent(input: InputStrategy): InputStrategy {
  return strategy((obs) => {
    const lines = obs.screen?.lines ?? [];
    if (stoppedMonitorFooter(lines) || lines.some((l) => /^\s*◯ main\s*$/.test(l) || /x to stop ·|↑\/↓ to navigate · enter to view/i.test(l)))
      return abort("unexpected", "the task view is still open");
    return input.step(obs);
  });
}

// Allow the first queue footer to settle across spinner redraws before giving up on the chord.
const QUEUE_FOOTER_MS = 1000;

/** Claude Code's step machines. `fork` is not one: it forks at launch (`--resume … --fork-session`). */
export const input: InputFactories = {
  agent_message: messageChild,
  background_stop: stopTask,
  prompt: (_ctx, request) => inParent(typeInput(request)),
  steer: (ctx, request) => {
    const prior = ctx.screen_state?.queue?.rows.length ?? 0;
    let started: number | undefined;
    let sent = false;
    return inParent(
      sequence(
        typeInput(request),
        strategy((obs) => {
          if (sent) return { type: "done", queue: "promoted" };
          if (obs.cancelled || obs.local_active || obs.screen_state?.dialog || obs.screen_state?.blocker) return { type: "done" };
          const queue = obs.screen_state?.queue;
          if (queue?.promote && queue.rows.length > prior && obs.screen_state?.input?.empty) {
            sent = true;
            return { type: "do", actions: [{ type: "keys", keys: toPresses(queue.promote) }] };
          }
          started ??= obs.now_ms;
          const left = QUEUE_FOOTER_MS - (obs.now_ms - started);
          if (queue && queue.rows.length > prior) return { type: "done", queue: "queued" };
          if (obs.timed_out || left <= 0) return { type: "done" };
          return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: left };
        }),
      ),
    );
  },
  editQueue: (ctx, { action, texts }) =>
    inParent(
      action === "promote"
        ? ctx.screen_state?.queue?.promote
          ? sendKeys(ctx.screen_state.queue.promote)
          : refuse("input_not_editable", "the terminal offers no promotion shortcut")
        : recalledDraft(texts, { edit: "up" }),
    ),
  // Esc, only while the agent works or waits on a dialog (Esc twice on an idle, empty input box opens the rewind view).
  interrupt: () => inParent(interruptSafely({ keys: ["escape"], working })),
  respond,
  set_config: (ctx, request) => inParent(setConfig(ctx, request)),
  command: (_ctx, { name, args }) => inParent(pasteAndSubmit(`/${name}${args === undefined || args === "" ? "" : ` ${args}`}`)),
  action: (_ctx, { action, params }) => {
    const text = actionText(action.kind, params);
    return text === undefined ? refuse("unexpected", `no way to ${action.kind}`) : inParent(pasteAndSubmit(text));
  },
  rewind: (_ctx, { files, resend, removed }) => inParent(rewind(removed, files, resend)),
  exit: () => exit(),
};
