/**
 * Reusable input strategies. Adapters build their input from these by
 * passing parameters instead of writing step machines by hand.
 */

import type { JsonValue } from "@agent-bridge/protocol";
import { type KeyPress, keys as parseKeys } from "@agent-bridge/term";

import type { TextInputRequest } from "./define.js";
import type { HookDecision } from "./hooks.js";
import { type Abort, type Action, type Condition, conditionMet, dialogStillShown, type InputStrategy, type Observation, type Step } from "./input.js";
import { IMAGE_MARK, inputPieces, stagedImages } from "./pieces.js";

const abort = (reason: string, message?: string): Step => ({ type: "abort", abort: message === undefined ? { reason } : { reason, message } });

/** Waits for `condition`; a timeout that already passed aborts the input. */
function waitOrAbort(condition: Condition, timeoutMs: number, obs: Observation): Step {
  if (conditionMet(condition, obs)) return { type: "done" };
  if (obs.timed_out) return abort("timed_out");
  return { type: "wait", condition, timeout_ms: timeoutMs };
}

/** Key presses from their text form (`ctrl+c`, `enter`, `2`). */
export function toPresses(input: readonly (KeyPress | string)[]): KeyPress[] {
  return input.map((k) => (typeof k === "string" ? parseKeys(k)[0]! : k));
}

/** A strategy from a plain step function, for one-off logic. */
export function strategy(step: (obs: Observation) => Step): InputStrategy {
  return { step };
}

/** Waits until `holds` reads true from the observation; gives up after `timeoutMs` with `reason` (default `timed_out`). */
export function until(holds: (obs: Observation) => boolean, timeoutMs: number, what: string, reason = "timed_out"): InputStrategy {
  let since: number | undefined;
  return strategy((obs) => {
    if (holds(obs)) return { type: "done" };
    since ??= obs.now_ms;
    if (obs.timed_out || obs.now_ms - since >= timeoutMs) return abort(reason, what);
    return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: Math.max(1, timeoutMs - (obs.now_ms - since)) };
  });
}

/** Refuses with `dialog_open` while a dialog or a startup screen (`blocker`) is shown: keys would land on it. */
export function noDialog(): InputStrategy {
  return strategy((obs) => (obs.screen_state?.dialog || obs.screen_state?.blocker ? abort("dialog_open", "a dialog is open") : { type: "done" }));
}

/** Waits for the input box (after a start, a picker, a view), up to `timeoutMs`. */
export function inputReady(timeoutMs: number): InputStrategy {
  return until((obs) => obs.screen_state?.input?.ready === true, timeoutMs, "the input box did not show");
}

/** The dialog of an interaction on screen: waits a moment for it (an OSC report or a hook may come before it is drawn). */
export function dialogOnScreen(kind: string): InputStrategy {
  return until((obs) => obs.screen_state?.dialog?.kind === kind, 5000, "the dialog is not on screen", "dialog_gone");
}

/** Text as the input box shows it, for comparing (whitespace collapsed). */
export const flat = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * A slash command: pasted and submitted; when the command is still in the
 * input box a moment later (the first Enter took the completion menu's
 * choice), Enter again.
 */
export function submitCommand(text: string, options: { refuseDraft?: boolean } = {}): InputStrategy {
  let sentAt: number | undefined;
  let presses = 0;
  const again = strategy((obs) => {
    sentAt ??= obs.now_ms;
    if (flat(obs.screen_state?.input?.text ?? "") !== text || presses >= 2) return { type: "done" };
    if (obs.now_ms - sentAt < 800) return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: Math.max(1, 800 - (obs.now_ms - sentAt)) };
    presses++;
    sentAt = obs.now_ms;
    return { type: "do", actions: [{ type: "keys", keys: toPresses(["enter"]) }] };
  });
  return sequence(pasteAndSubmit(text, options.refuseDraft === false ? { refuseDraft: false } : {}), again);
}

/**
 * Ends an answer's strategy that sent `text` as a message of its own for the
 * client (feedback typed after a rejected plan): `done` with `sent`, which
 * the bridge stores with the answer (`answered`), so the decoder takes the
 * user message that delivers it as the client's.
 */
export function sentAsMessage(text: string): InputStrategy {
  return strategy(() => ({ type: "done", sent: { text } }));
}

/** Performs actions once, then finishes. */
export function doOnce(actions: readonly Action[]): InputStrategy {
  let sent = false;
  return strategy(() => {
    if (sent) return { type: "done" };
    sent = true;
    return { type: "do", actions };
  });
}

/** Options of {@link typeInput}. */
export interface TypeInputOptions {
  /** Keys that send the text. Default `["enter"]`. */
  readonly submit?: readonly (KeyPress | string)[];
  /** How many images the screen shows attached to the text being written. Default: the `[Image #N]` marks in the input box. */
  readonly attachedImages?: (obs: Observation) => number;
  /** What must hold before anything is typed (an agent that takes text only once it is ready). */
  readonly before?: InputStrategy;
}

/**
 * Types an input for an agent whose terminal takes a staged image as its
 * path pasted on its own: the text with its file references and each image
 * apart ({@link inputPieces}), then the submit keys. A pasted image shows a
 * moment later: with images, the keys wait (at most 5 s) until the screen
 * shows them all attached.
 */
export function typeInput(request: TextInputRequest, options: TypeInputOptions = {}): InputStrategy {
  const images = stagedImages(request).length;
  const pieces = inputPieces(request);
  const submit = options.submit ?? ["enter"];
  const attached = options.attachedImages ?? ((obs: Observation) => (obs.screen_state?.input?.text ?? "").split(IMAGE_MARK).length - 1);
  const typing =
    images === 0
      ? [pasteAndSubmit(request.text, { pieces, submit })]
      : [pasteAndSubmit(request.text, { pieces, submit: [] }), until((obs) => attached(obs) >= images, 5000, "the pasted image was not attached"), sendKeys(submit)];
  return sequence(...(options.before ? [options.before] : []), ...typing);
}

/** Presses keys, then finishes. */
export function sendKeys(keys: readonly (KeyPress | string)[]): InputStrategy {
  return doOnce([{ type: "keys", keys: toPresses(keys) }]);
}

/** Options of {@link pasteAndSubmit}. */
export interface PasteAndSubmitOptions {
  /** Keys that submit the text. Default `["enter"]`; none to leave the text in the input box. */
  readonly submit?: readonly (KeyPress | string)[];
  /** Use bracketed paste when the program enabled it. Default `true`. */
  readonly bracketed?: boolean;
  /** Type the text key by key instead of pasting (input boxes without paste support). */
  readonly type?: boolean;
  /** Wait up to this long for the input box to be ready before pasting. Without it the text goes right away. */
  readonly readyTimeoutMs?: number;
  /** Refuse with `dialog_open` while a dialog or a startup screen (`blocker`) is shown. Default `true`. */
  readonly refuseWhileDialog?: boolean;
  /** Refuse with `input_draft` when the input box holds text. Default `true`. */
  readonly refuseDraft?: boolean;
  /** Wait this long between pasting and submitting (agents that take a paste and Enter together as a newline). */
  readonly submitDelayMs?: number;
  /**
   * The text as separate pieces, pasted (or typed) one after another before
   * the submit keys, for agents that treat a paste by its content (a pasted
   * file path alone becomes an attachment). Replaces the one paste of `text`.
   */
  readonly pieces?: readonly Extract<Action, { readonly type: "paste" | "type" }>[];
}

/**
 * Pastes text into the agent's input box and submits it: refuses while a
 * dialog is open or the input box holds a draft, waits for the input box
 * when asked to, then pastes (or types) and submits.
 */
export function pasteAndSubmit(text: string, options: PasteAndSubmitOptions = {}): InputStrategy {
  const submit = toPresses(options.submit ?? ["enter"]);
  let phase: "start" | "waiting" | "sent" = "start";
  return strategy((obs) => {
    if (phase === "sent") return { type: "done" };
    if (obs.cancelled) return abort("cancelled");
    if (options.refuseWhileDialog ?? true) {
      if (obs.screen_state?.dialog) return abort("dialog_open", "a dialog is open");
      // A startup screen in the way (trust this folder, review hooks) would swallow the text.
      if (obs.screen_state?.blocker) return abort("dialog_open", `a startup screen is in the way (${obs.screen_state.blocker.kind})`);
    }
    const input = obs.screen_state?.input;
    if ((options.refuseDraft ?? true) && input?.empty === false) return abort("input_draft", "the input box holds unsent text");
    if (options.readyTimeoutMs !== undefined && !conditionMet({ type: "inputReady" }, obs)) {
      if (phase === "waiting" && obs.timed_out) return abort("timed_out");
      phase = "waiting";
      return { type: "wait", condition: { type: "inputReady" }, timeout_ms: options.readyTimeoutMs };
    }
    phase = "sent";
    const actions: Action[] = options.pieces ? [...options.pieces] : [options.type ? { type: "type", text } : { type: "paste", text, bracketed: options.bracketed ?? true }];
    if (options.submitDelayMs !== undefined) actions.push({ type: "delay", ms: options.submitDelayMs });
    if (submit.length > 0) actions.push({ type: "keys", keys: submit });
    return { type: "do", actions };
  });
}

/** Options of {@link answerDialog}. */
export interface AnswerDialogOptions {
  /** Fingerprint of the dialog to answer (`Dialog.id`). */
  readonly dialog: string;
  /** Option id to choose. */
  readonly option: string;
  /** How long to wait for the dialog to close after pressing keys. Default 2000 ms. */
  readonly goneTimeoutMs?: number;
}

/**
 * Answers a dialog: checks the same dialog is still shown, presses the keys
 * of the option, and waits for the dialog to close. Aborts with
 * `dialog_gone` when it changed before the keys were pressed.
 */
export function answerDialog(options: AnswerDialogOptions): InputStrategy {
  return answerDialogByOption({ dialog: options.dialog, option: options.option, ...(options.goneTimeoutMs === undefined ? {} : { goneTimeoutMs: options.goneTimeoutMs }) });
}

/** Options of {@link answerDialogByOption}. */
export interface AnswerDialogByOptionOptions {
  /** Fingerprint of the dialog to answer; absent: whatever dialog is shown. */
  readonly dialog?: string;
  /** Option id to choose. */
  readonly option?: string;
  /** Or: the first option of this kind (`allow_once`, `deny`, …). */
  readonly kind?: string;
  /** The client confirmed an option that writes configuration. */
  readonly allowPersist?: boolean;
  /** Text to type after choosing (an option with `requires_text`), then submit with Enter. */
  readonly text?: string;
  /** How long to wait for the dialog to close. Default 2000 ms. */
  readonly goneTimeoutMs?: number;
}

/**
 * Answers a dialog by option id or kind, never by position. An option that
 * writes configuration (`persists`) is only pressed with `allowPersist`.
 */
export function answerDialogByOption(options: AnswerDialogByOptionOptions): InputStrategy {
  const goneTimeoutMs = options.goneTimeoutMs ?? 2000;
  let dialog = options.dialog;
  let sent = false;
  return strategy((obs) => {
    if (sent) return waitOrAbort({ type: "dialogGone", dialog: dialog! }, goneTimeoutMs, obs);
    const shown = obs.screen_state?.dialog;
    if (!shown || (dialog !== undefined && !dialogStillShown(obs, dialog))) return abort("dialog_gone");
    dialog = shown.id;
    const choice = shown.options.find((o) => (options.option !== undefined ? o.id === options.option : o.kind === options.kind));
    if (!choice) return abort("unexpected", `no option ${options.option ?? options.kind}`);
    if (choice.persists && !options.allowPersist) return abort("persist_not_confirmed");
    sent = true;
    const actions: Action[] = [{ type: "keys", keys: toPresses(choice.keys) }];
    if (options.text !== undefined) actions.push({ type: "paste", text: options.text, bracketed: true }, { type: "keys", keys: toPresses(["enter"]) });
    return { type: "do", actions };
  });
}

/**
 * Answers through a held hook when the bridge holds one for `interaction`;
 * otherwise runs `fallback` (usually keys on the dialog).
 */
export function answerViaHook(interaction: string, decision: HookDecision, fallback: InputStrategy): InputStrategy {
  let chosen: InputStrategy | undefined;
  return strategy((obs) => {
    if (!chosen) {
      const held = obs.held_hooks?.find((h) => h.interaction === interaction);
      chosen = held ? doOnce([{ type: "hook_reply", hook: held.id, decision }]) : fallback;
    }
    return chosen.step(obs);
  });
}

/** Options of {@link clearInput}. */
export interface ClearInputOptions {
  /** Keys that clear (a line of) the input box. Default `ctrl+u`. */
  readonly keys?: readonly (KeyPress | string)[];
  /** How long to wait for the box to change after a press. Default 2000 ms (capped at 700 ms when `maxPresses` allows more than one). */
  readonly timeoutMs?: number;
  /** Press again while text is left (keys that clear one line of a box holding several). Default 1. */
  readonly maxPresses?: number;
}

/**
 * Clears the input box when it holds text (`keys`, default `ctrl+u`), then
 * waits until it is empty. With `maxPresses`, presses again when the box is
 * not empty a short while after a press (keys that clear one line of a box
 * holding several).
 */
export function clearInput(options: ClearInputOptions = {}): InputStrategy {
  const max = Math.max(1, options.maxPresses ?? 1);
  const timeoutMs = options.timeoutMs ?? 2000;
  // With more presses allowed, each waits only a moment before the next one.
  const each = max > 1 ? Math.min(timeoutMs, 700) : timeoutMs;
  let presses = 0;
  return strategy((obs) => {
    const input = obs.screen_state?.input;
    if (input?.empty !== false) return { type: "done" };
    if (presses > 0 && !obs.timed_out) return { type: "wait", condition: { type: "inputReady", empty: true }, timeout_ms: each };
    if (presses >= max) return abort("timed_out", "the input box did not empty");
    presses++;
    return { type: "do", actions: [{ type: "keys", keys: toPresses(options.keys ?? ["ctrl+u"]) }] };
  });
}

/** Options of {@link cycleUntil}. */
export interface CycleUntilOptions {
  /** The keys that move a setting to its next value (`shift+tab` for a mode cycle), or the keys for a move from the current value (`left` or `right` on a scale). */
  readonly keys: readonly (KeyPress | string)[] | ((current: string) => readonly (KeyPress | string)[]);
  /** Reads the current value from what was observed (usually the parsed screen); `undefined` when it cannot be told. */
  readonly read: (obs: Observation) => string | undefined;
  /** The value wanted. */
  readonly target: string;
  /** At most this many presses (the length of the cycle). */
  readonly maxPresses: number;
  /** How long to wait for the value to change after a press. Default 3000 ms. */
  readonly timeoutMs?: number;
}

/**
 * Presses keys that cycle a setting until it reads `target`: one press at a
 * time, waiting for the value to change before the next, so a slow screen
 * never makes it overshoot. Done at once when the value already is the
 * target; aborts with `unexpected` after `maxPresses`, with `timed_out` when
 * the value does not change, and with `unexpected` when it cannot be read or is not reached.
 */
export function cycleUntil(options: CycleUntilOptions): InputStrategy {
  const timeoutMs = options.timeoutMs ?? 3000;
  // A fixed key list is parsed once; a function's keys are parsed per press.
  const fixed = typeof options.keys === "function" ? undefined : toPresses(options.keys);
  let presses = 0;
  let last: string | undefined;
  let pressedAt: number | undefined;
  return strategy((obs) => {
    const value = options.read(obs);
    if (value === options.target) return { type: "done" };
    if (pressedAt !== undefined) {
      // Wait for the press to show before the next one.
      if (value === last || value === undefined) {
        if (obs.timed_out || obs.now_ms - pressedAt >= timeoutMs) return abort("timed_out", `${options.target} did not show up`);
        return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: Math.max(1, timeoutMs - (obs.now_ms - pressedAt)) };
      }
      pressedAt = undefined;
    }
    if (value === undefined) return abort("unexpected", "the current value cannot be read");
    if (presses >= options.maxPresses) return abort("unexpected", `${options.target} is not one of the values the keys cycle through`);
    presses++;
    last = value;
    pressedAt = obs.now_ms;
    const keys = fixed ?? toPresses((options.keys as (current: string) => readonly (KeyPress | string)[])(value));
    return { type: "do", actions: [{ type: "keys", keys }] };
  });
}

/** The default sign that the agent works: an OSC 7501 `working` report, or a busy screen. */
export function workingByDefault(obs: Observation): boolean {
  return obs.status?.state === "working" || obs.screen_state?.busy === true;
}

/** Options of {@link interruptSafely}. */
export interface InterruptOptions {
  /** The keys that interrupt. Default `escape`. */
  readonly keys?: readonly (KeyPress | string)[];
  /**
   * What counts as working, for an agent whose turn shows otherwise too (a
   * dialog it waits on, reported as OSC `blocked`). Default
   * {@link workingByDefault}.
   */
  readonly working?: (obs: Observation) => boolean;
}

/**
 * Interrupts only when the agent is working: some keys do something else
 * when idle (ctrl+c may quit, a double escape may open a rewind picker).
 */
export function interruptSafely(options: InterruptOptions = {}): InputStrategy {
  const working = options.working ?? workingByDefault;
  let sent = false;
  return strategy((obs) => {
    if (sent) return { type: "done" };
    if (!working(obs)) return abort("not_working", "the agent is not working");
    sent = true;
    return { type: "do", actions: [{ type: "keys", keys: toPresses(options.keys ?? ["escape"]) }] };
  });
}

/**
 * Waits until the decoder emits the user message of `inputId`; finishes
 * with `{ delivered }` (false after `timeoutMs`, which leaves the input
 * `unknown` rather than failed).
 */
export function awaitDelivery(inputId: string, timeoutMs: number): InputStrategy {
  const match = { type: "item_added", where: { "item.body.input_id": inputId } };
  let waited = false;
  return strategy((obs) => {
    if (conditionMet({ type: "event", match }, obs)) return { type: "done", value: { delivered: true } };
    if (waited && obs.timed_out) return { type: "done", value: { delivered: false } };
    waited = true;
    return { type: "wait", condition: { type: "event", match }, timeout_ms: timeoutMs };
  });
}

/** Options of {@link rpcRequest}. */
export interface RpcRequestOptions {
  readonly method: string;
  readonly params?: JsonValue;
  /** How long to wait for the response. Default 30 000 ms. */
  readonly timeoutMs?: number;
}

/** Sends a JSON-RPC request on the agent connection and finishes with its result; an error aborts with `rejected`. */
export function rpcRequest(options: RpcRequestOptions): InputStrategy {
  let sent = false;
  return strategy((obs) => {
    if (!sent) {
      sent = true;
      const action: Action = options.params === undefined ? { type: "rpc", method: options.method } : { type: "rpc", method: options.method, params: options.params };
      return { type: "do", actions: [action] };
    }
    if (obs.rpc) return obs.rpc.ok ? { type: "done", value: obs.rpc.value } : abort("rejected", JSON.stringify(obs.rpc.error));
    return waitOrAbort({ type: "rpcAnswered" }, options.timeoutMs ?? 30_000, obs);
  });
}

/** Writes one message to the agent connection, then finishes. */
export function sendMessage(message: JsonValue): InputStrategy {
  return doOnce([{ type: "send", message }]);
}

/** Runs strategies one after another; finishes with the last one's value; the first abort ends it. */
export function sequence(...strategies: InputStrategy[]): InputStrategy {
  let index = 0;
  return strategy((obs) => {
    for (;;) {
      const current = strategies[index];
      if (!current) return { type: "done" };
      const step = current.step(obs);
      if (step.type !== "done" || index === strategies.length - 1) return step;
      index++;
      // The next strategy starts fresh: no timeout, no answer, no events, no change seen yet.
      const { rpc: _answered, ...rest } = obs;
      obs = { ...rest, timed_out: false, events: [], screen_changed: false };
    }
  });
}

/** A strategy that gives up at once. */
export function refuse(reason: Abort["reason"], message?: string): InputStrategy {
  return strategy(() => abort(reason, message));
}

/**
 * One write per confirmed view. A repaint that doesn't identify the next
 * view can't authorize another key or extend the deadline. Each adapter
 * recognizes its own views and decides what to do on a mismatch.
 */
export function screenSteps(read: (lines: string[], obs: Observation) => Action | Extract<Step, { type: "done" | "abort" }> | undefined): InputStrategy {
  const timeoutMs = 5_000;
  let deadline: number | undefined;
  let wrote = false;
  return strategy((obs) => {
    if (obs.cancelled) return abort("cancelled");
    if (obs.timed_out || (deadline !== undefined && obs.now_ms >= deadline)) return abort("timed_out");
    if (obs.local_active) return abort("local_input");
    if (obs.screen_state?.blocker || obs.screen_state?.dialog) return abort("dialog_open");
    const lines = obs.screen?.lines;
    if (!lines) return abort("unexpected", "no screen");
    deadline ??= obs.now_ms + timeoutMs;
    if (!wrote || obs.screen_changed) {
      const step = read(lines.map(flat), obs);
      if (step) {
        if (step.type === "done" || step.type === "abort") return step;
        wrote = true;
        deadline = obs.now_ms + timeoutMs;
        return { type: "do", actions: [step] };
      }
    }
    return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: deadline - obs.now_ms };
  });
}

/** Only an empty, ready prompt can accept a menu command. */
export function menuCommand(obs: Observation, text: string): Action | Extract<Step, { type: "abort" }> {
  const input = obs.screen_state?.input;
  if (input?.empty === false) return { type: "abort", abort: { reason: "input_draft" } };
  if (!input?.ready || !input.empty) return { type: "abort", abort: { reason: "unexpected", message: "no empty prompt" } };
  return { type: "type", text };
}

/** Navigate only when both the selection and the target are unique. */
export function menuKey(rows: readonly { selected: boolean; target: boolean }[], choose: string): string | undefined {
  const selected = rows.findIndex((r) => r.selected);
  const wanted = rows.findIndex((r) => r.target);
  if (selected < 0 || wanted < 0 || rows.filter((r) => r.target).length !== 1 || rows.filter((r) => r.selected).length !== 1) return undefined;
  return selected === wanted ? choose : selected < wanted ? "down" : "up";
}
