import type { TextInputRequest } from "./define.js";
import type { InputStrategy, Observation, Step } from "./input.js";
import { composeInputText, inputPieces, stagedImages, terminalReferences } from "./pieces.js";
import { recalledDraft, wrappedDraft } from "./queue.js";
import { pasteAndSubmit, sendKeys, sequence, strategy, type TypeInputOptions, toPresses } from "./steps.js";

const MAX_PASTES = 3;
const REDRAW_MS = 3000;
const MEDIA_MS = 5000;

interface VerifiedInputOptions extends TypeInputOptions {
  /** Remove one line of unsent text. Must be harmless on an empty input. */
  readonly clear: readonly string[];
  readonly attachedImages: (obs: Observation) => number;
  /** Check the composer's literal text, including any agent-specific wrapping and folds. */
  readonly matchesText: (obs: Observation, visible: string, expected: string) => boolean;
}

/** Only the final submit step registers a delivery candidate. */
export function verifiedInput(request: TextInputRequest, options: VerifiedInputOptions): InputStrategy {
  const images = stagedImages(request).length;
  const text = images
    ? composeInputText(
        request.parts.filter((p) => p.type !== "image"),
        request.attachments,
        terminalReferences,
      )
    : request.text;
  const expected = text.replace(/\r\n?/g, "\n").trim();
  const pieces = inputPieces(request);
  const multiline = pieces.some((piece) => /[\r\n]/.test(piece.text));
  const redraw = images ? MEDIA_MS : REDRAW_MS;
  const paste = pasteAndSubmit(request.text, { pieces, submit: [] });
  const clear = { type: "keys", keys: toPresses(options.clear) } as const;
  const fail: Step = { type: "abort", abort: { reason: "paste_unconfirmed", message: "The expected draft did not appear. No submit key was sent." } };
  const defer: Step = { type: "abort", abort: { reason: "input_not_ready", requeue: true } };
  let attempts = 0;
  let deadline = 0;
  let retryAt = 0;
  let clearing: { edit: InputStrategy; remaining: string } | undefined;

  const prepare = strategy((obs) => {
    if (attempts) return { type: "done" };
    const state = obs.screen_state;
    if (obs.cancelled) return { type: "abort", abort: { reason: "cancelled" } };
    if (obs.screen_stale || state?.dialog || state?.blocker || !state?.input?.ready || !state.input.empty) return defer;
    if (obs.local_active) return { type: "wait", condition: { type: "localIdle" }, timeout_ms: REDRAW_MS };
    // Without mode 2004 a line break becomes a real Enter in the terminal.
    if (multiline && !obs.bracketed_paste) {
      if (obs.timed_out) return { type: "abort", abort: { reason: "paste_unavailable", message: "Multiline input requires bracketed paste." } };
      return { type: "wait", condition: { type: "bracketedPaste" }, timeout_ms: REDRAW_MS };
    }
    const initial = paste.step(obs);
    if (initial.type !== "do") return initial;
    attempts = 1;
    deadline = obs.now_ms + redraw * MAX_PASTES;
    retryAt = obs.now_ms + redraw;
    return { ...initial, draft: true };
  });

  const verify = strategy((obs) => {
    if (obs.cancelled) return { type: "abort", abort: { reason: "cancelled" } };
    const state = obs.screen_state;
    if (obs.local_active || obs.screen_stale || state?.dialog || state?.blocker || obs.now_ms > deadline) return fail;
    const input = state?.input;
    const count = options.attachedImages(obs);
    if (!clearing && input?.ready && input.empty === false && count === images) {
      if (!expected && images > 0 && !input.text) return { type: "done" };
      if (expected && input.text && options.matchesText(obs, input.text, expected)) return { type: "done" };
    }
    if (obs.now_ms >= deadline) return fail;
    const wait = (until: number): Step => ({ type: "wait", condition: { type: "screenChanged" }, timeout_ms: until - obs.now_ms });
    if (obs.now_ms < retryAt) return wait(retryAt);
    if (!input?.ready || images || count || attempts >= MAX_PASTES) return wait(deadline);
    if (multiline && !obs.bracketed_paste) return fail;

    if (input.empty === true) {
      // A stale empty frame may hide an entire paste. Only a single line can
      // be erased in terminal order without having witnessed the deletion.
      if (!clearing && (multiline || wrappedDraft(expected, obs.screen?.cols ? obs.screen.cols - 2 : undefined).length > 1)) return wait(deadline);
      const actions = clearing ? pieces : [clear, ...pieces];
      clearing = undefined;
      attempts++;
      retryAt = Math.min(deadline, obs.now_ms + redraw);
      return { type: "do", draft: true, actions };
    }

    // Reuse the bounded recall editor, with a stricter ownership check before
    // every deletion. A changing prefix may shrink but may never grow.
    const prefix = input.text;
    if (input.clipped || !prefix || !(clearing?.remaining ?? expected).startsWith(prefix)) return fail;
    clearing ??= { edit: recalledDraft([prefix], { clear: [...options.clear] }), remaining: prefix };
    clearing.remaining = prefix;
    const next = clearing.edit.step({ ...obs, timed_out: false });
    if (next.type === "do") return { ...next, draft: true };
    if (next.type === "wait") return wait(Math.min(deadline, obs.now_ms + next.timeout_ms));
    return fail;
  });

  return sequence(...(options.before ? [options.before] : []), prepare, verify, sendKeys(options.submit ?? ["enter"]));
}
