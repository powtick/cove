/**
 * Input step machines: how a request (a prompt, an answer, an interrupt, …)
 * becomes keys, pastes, hook replies or messages, one observed step at a
 * time. The bridge performs the actions and calls `step` again with what it
 * observed; strategies never see a clock or a socket.
 */
import { type Event, type JsonValue, jsonEqual, type Result } from "@agent-bridge/protocol";
import { type KeyPress, type OscState, type ScreenSnapshot, type StatusReport, screenContains } from "@agent-bridge/term";

import type { HeldHook, HookDecision } from "./hooks.js";
import type { ScreenState } from "./screen.js";

/** Response to an `rpc` action: the result, or the error the agent returned. */
export type RpcOutcome = Result<JsonValue, JsonValue>;

/** What the bridge observed since the last step. */
export interface Observation {
  /** The caller's clock, in milliseconds. */
  readonly now_ms: number;
  /** Latest screen (terminal sessions whose product feeds snapshots). */
  readonly screen?: ScreenSnapshot;
  /** Latest screen as parsed by the adapter. */
  readonly screen_state?: ScreenState;
  /** A terminal keystroke came after the last snapshot. */
  readonly screen_stale?: boolean;
  /** The terminal currently wraps pasted text in mode 2004 delimiters. */
  readonly bracketed_paste?: boolean;
  /** Latest OSC 7501 report. */
  readonly status?: StatusReport;
  /** Events the decoder produced since the previous step. */
  readonly events?: readonly Event[];
  /** Hooks the bridge holds open for this session. */
  readonly held_hooks?: readonly HeldHook[];
  /** Response to the last `rpc` action, once it arrived. */
  readonly rpc?: RpcOutcome;
  /** The previous `wait` or `waitFor` ran out of time. */
  readonly timed_out: boolean;
  /** The client withdrew this input (for example from the queue): stop before typing more. */
  readonly cancelled: boolean;
  /** The screen changed since the previous step. */
  readonly screen_changed?: boolean;
  /** The local user is typing at the terminal. */
  readonly local_active?: boolean;
}

/** A serializable event match: the event type, and dotted paths that must equal the given values. */
export interface EventMatch {
  readonly type: string;
  readonly where?: Readonly<Record<string, JsonValue>>;
}

/** Something to wait for. */
export type Condition =
  | { readonly type: "dialogShown"; readonly dialog?: string }
  | { readonly type: "dialogGone"; readonly dialog: string }
  | { readonly type: "inputReady"; readonly empty?: boolean }
  | { readonly type: "screenContains"; readonly text: string }
  | { readonly type: "screenChanged" }
  | { readonly type: "bracketedPaste" }
  | { readonly type: "status"; readonly state: OscState }
  | { readonly type: "event"; readonly match: EventMatch }
  | { readonly type: "localIdle" }
  | { readonly type: "rpcAnswered" };

function pathValue(value: unknown, path: string): unknown {
  let at = value;
  for (const key of path.split(".")) {
    if (typeof at !== "object" || at === null) return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
}

/** Whether an event matches. Events come from the bridge, already parsed: their fields are read as they are. */
export function eventMatches(event: Event, match: EventMatch): boolean {
  if (event.type !== match.type) return false;
  return Object.entries(match.where ?? {}).every(([path, value]) => jsonEqual(pathValue(event, path), value));
}

/** Whether the condition holds for `obs`. */
export function conditionMet(condition: Condition, obs: Observation): boolean {
  const dialog = obs.screen_state?.dialog;
  switch (condition.type) {
    case "dialogShown":
      return dialog !== undefined && (condition.dialog === undefined || dialog.id === condition.dialog);
    case "dialogGone":
      return dialog === undefined || dialog.id !== condition.dialog;
    case "inputReady": {
      const input = obs.screen_state?.input;
      return input?.ready === true && (condition.empty !== true || input.empty === true);
    }
    case "screenContains":
      return obs.screen !== undefined && screenContains(obs.screen, condition.text);
    case "screenChanged":
      return obs.screen_changed === true;
    case "bracketedPaste":
      return obs.bracketed_paste === true;
    case "status":
      return obs.status?.state === condition.state;
    case "event":
      return (obs.events ?? []).some((e) => eventMatches(e, condition.match));
    case "localIdle":
      return obs.local_active !== true;
    case "rpcAnswered":
      return obs.rpc !== undefined;
  }
}

/** Whether the dialog with fingerprint `dialog` is still on screen. */
export function dialogStillShown(obs: Observation, dialog: string): boolean {
  return conditionMet({ type: "dialogShown", dialog }, obs);
}

/**
 * One thing for the bridge to do:
 *
 * - `paste`: paste text, bracketed when the program enabled bracketed paste and `bracketed` is set;
 * - `type`: type text key by key (for input boxes without bracketed paste), `per_char_ms` apart;
 * - `keys`: press logical keys, encoded for the terminal's modes (legacy or kitty);
 * - `waitFor`: hold the remaining actions until the condition holds; abort with `timed_out` after `timeout_ms`;
 * - `delay`: wait a fixed time (only for a beat the agent needs, such as submitting apart from a paste);
 * - `hook_reply`: answer a held hook (`hook` is its id);
 * - `rpc`: send a JSON-RPC request on the agent connection; the answer arrives as `Observation.rpc`;
 * - `send`: write one message to the agent connection.
 *
 * Every key, paste and typing waits while the local user types.
 */
export type Action =
  | { readonly type: "paste"; readonly text: string; readonly bracketed: boolean }
  | { readonly type: "type"; readonly text: string; readonly per_char_ms?: number }
  | { readonly type: "keys"; readonly keys: readonly KeyPress[] }
  | { readonly type: "waitFor"; readonly condition: Condition; readonly timeout_ms: number }
  | { readonly type: "delay"; readonly ms: number }
  | { readonly type: "hook_reply"; readonly hook: string; readonly decision: HookDecision }
  | { readonly type: "rpc"; readonly method: string; readonly params?: JsonValue }
  | { readonly type: "send"; readonly message: JsonValue };

/**
 * Why a strategy gave up. `reason` travels to the client as the error name:
 * `dialog_gone`, `timed_out`, `unexpected`, `rejected`, `local_input` abort
 * the input; `dialog_open`, `input_draft`, `not_working`, `only_background`
 * mean nothing was typed because a precondition did not hold.
 */
export interface Abort {
  /** Return an untouched prompt to its queue until a fresh, empty composer appears. */
  readonly requeue?: true;
  readonly reason: string;
  readonly message?: string;
}

/**
 * Next step of a strategy:
 *
 * - `do`: perform these actions, then call `step` again. With `draft`,
 *   the actions only prepare an unsubmitted draft. The first non-draft
 *   step after it submits the verified input;
 * - `wait`: call `step` again when the condition holds, or after `timeout_ms` with `timed_out` set;
 * - `done`: finished; `value` becomes the result where the method returns
 *   one; `sent` is what an answer sent as a message of its own (see
 *   {@link sentAsMessage}). `queue` distinguishes a promoted batch from a native enqueue;
 * - `abort`: gave up.
 */
export type Step =
  | { readonly type: "do"; readonly actions: readonly Action[]; readonly draft?: true }
  | { readonly type: "wait"; readonly condition: Condition; readonly timeout_ms: number }
  | { readonly type: "done"; readonly value?: JsonValue; readonly sent?: SentMessage; readonly queue?: "promoted" | "queued" }
  | { readonly type: "abort"; readonly abort: Abort };

/**
 * A message a step machine sent of its own for a client's answer (feedback
 * typed after a rejected plan, where the agent's dialog takes no text): the
 * bridge stores its text with the answer, so the decoder takes the user
 * message that delivers it as the client's.
 */
export interface SentMessage {
  readonly text: string;
}

/**
 * Carries out one request as a state machine. A strategy that answers a
 * dialog checks again that the same dialog is shown before pressing keys,
 * so a stale answer never lands on another prompt.
 */
export interface InputStrategy {
  step(obs: Observation): Step;
}
