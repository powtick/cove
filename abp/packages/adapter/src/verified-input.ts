import type { TextInputRequest } from "./define.js";
import type { InputStrategy, Observation, Step } from "./input.js";
import { composeInputText, inputPieces, stagedImages, terminalReferences } from "./pieces.js";
import { queueDraftMatches, queueText } from "./queue.js";
import { inputReady, noDialog, pasteAndSubmit, sendKeys, sequence, strategy, type TypeInputOptions, toPresses } from "./steps.js";

const MAX_PASTES = 3;
const REDRAW_MS = 3000;
const MEDIA_MS = 5000;

interface VerifiedInputOptions extends TypeInputOptions {
  /** Remove a line of unsent text. Must be harmless on an empty input. */
  readonly clear: readonly string[];
  readonly attachedImages: (obs: Observation) => number;
  /** Some agents replace a long paste with its character or line count. */
  readonly foldedPaste?: (visible: string, expected: string) => boolean;
}

/**
 * For composers that display pasted text and list attached images separately.
 * Only the final submit step registers a delivery candidate. Never repaste
 * attached media or clear text outside a recognized prefix of our draft.
 */
export function verifiedInput(request: TextInputRequest, options: VerifiedInputOptions): InputStrategy {
  const images = stagedImages(request).length;
  const expected = images
    ? composeInputText(
        request.parts.filter((p) => p.type !== "image"),
        request.attachments,
        terminalReferences,
      )
    : request.text;
  const full = queueText(expected);
  const pieces = inputPieces(request);
  const redraw = images ? MEDIA_MS : REDRAW_MS;
  const paste = pasteAndSubmit(request.text, { pieces, submit: [], readyTimeoutMs: redraw });
  const clear = { type: "keys", keys: toPresses(options.clear) } as const;
  let attempts = 0;
  let deadline = 0;
  let retryAt = 0;
  let clearing = false;
  const fail: Step = { type: "abort", abort: { reason: "paste_unconfirmed", message: "The expected draft did not appear. No submit key was sent." } };
  const verify = strategy((obs) => {
    if (obs.cancelled) return { type: "abort", abort: { reason: "cancelled" } };
    const state = obs.screen_state;
    const input = state?.input;
    if (!attempts) {
      const initial = paste.step(obs);
      if (initial.type !== "do") return initial;
      attempts = 1;
      deadline = obs.now_ms + redraw * MAX_PASTES;
      retryAt = obs.now_ms + redraw;
      return { ...initial, draft: true };
    }
    if (obs.local_active || state?.dialog || state?.blocker || obs.now_ms > deadline) return fail;
    const count = options.attachedImages(obs);
    if (!clearing && input?.ready && input.empty === false && count === images) {
      if (!full && images > 0 && !input.text) return { type: "done" };
      if (full && input.text) {
        // A vertically scrolled composer must show the end of the paste.
        const suffix = !input.clipped || full.endsWith(queueText(input.text));
        if ((suffix && queueDraftMatches(input, expected)) || options.foldedPaste?.(input.text, expected)) return { type: "done" };
      }
    }
    if (obs.now_ms >= deadline) return fail;
    const wait = (until: number): Step => ({ type: "wait", condition: { type: "screenChanged" }, timeout_ms: until - obs.now_ms });
    if (obs.now_ms < retryAt) return wait(retryAt);
    if (!input?.ready) return wait(deadline);
    if (count !== 0 || attempts >= MAX_PASTES) return fail;
    if (input.empty === true) {
      // An empty frame may predate a delayed paste. Clear in terminal order
      // before replacing it, then check the actual result again.
      const actions = clearing ? pieces : [clear, ...pieces];
      clearing = false;
      attempts++;
      retryAt = Math.min(deadline, obs.now_ms + redraw);
      return { type: "do", draft: true, actions };
    }
    if (clearing) return wait(deadline);
    if (images || input.clipped || !queueDraftMatches(input, expected, "clear")) return fail;
    clearing = true;
    return { type: "do", draft: true, actions: [clear] };
  });
  return sequence(noDialog(), inputReady(15_000), ...(options.before ? [options.before] : []), verify, sendKeys(options.submit ?? ["enter"]));
}
