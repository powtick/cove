import { parseKeyPress } from "@agent-bridge/term";
import type { InputStrategy } from "./input.js";
import { IMAGE_MARK, inputMatchText } from "./pieces.js";
import type { ScreenState } from "./screen.js";
import { sendKeys, strategy, toPresses } from "./steps.js";

/** Only interpret shortcuts in an adapter-recognized footer. */
export function queueShortcut(label: string, fallback: string): string {
  const key = label.trim().toLowerCase().replaceAll("⇧", "shift+").replaceAll("←", "left").replaceAll("↑", "up").replaceAll("⌥", "alt+").replaceAll("⌃", "ctrl+");
  return parseKeyPress(key) ? key : fallback;
}

/** A terminal can wrap a path or CJK text at any character. */
export const queueText = (text: string): string => text.replace(/\s+/gu, "");

function matches(row: string, full: string): boolean {
  return queueText(row) === queueText(full) || (!!row.match(IMAGE_MARK) && queueText(inputMatchText(row)) === queueText(inputMatchText(full)));
}

export function queueTextMatches(row: string, text: string): boolean {
  if (matches(row, text)) return true;
  const visible = queueText(row);
  return visible.length > 1 && visible.endsWith("…") && queueText(text).startsWith(visible.slice(0, -1));
}

/** Call only after checking that the corresponding queue rows disappeared. */
export function queueDraftMatches(input: ScreenState["input"], expected: string, mode: "verify" | "clear" | "observe" = "verify"): boolean {
  if (!input?.ready || input.empty !== false || !input.text) return false;
  const visible = queueText(input.text);
  const full = queueText(expected);
  if (!visible) return false;
  if (matches(input.text, expected)) return true;
  if (input.fragments) {
    if (input.fragments.length < 2) return false;
    let offset = 0;
    for (const fragment of input.fragments) {
      const part = queueText(fragment);
      const start = full.indexOf(part, offset);
      if (!part || start < 0) return false;
      offset = start + part.length;
    }
    return true;
  }
  if (input.clipped && full.includes(visible)) return true;
  if (mode === "observe") return !!full && visible.includes(full);
  return mode === "clear" && full.startsWith(visible);
}

// The same redraw allowance as a dialog dismissal. This only bounds a single edit step.
const REDRAW_MS = 2000;
// Ctrl+U removes the current line or the preceding line break. Recheck the screen between batches.
const CLEAR_BATCH = 32;

// CJK scripts and their full-width punctuation occupy two terminal cells.
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6\p{Emoji_Presentation}]/u;

/** Physical rows for a composer with a fixed number of text cells. */
export function wrappedDraft(text: string, cols: number | undefined): string[] {
  const rows: string[] = [];
  let start = 0;
  let offset = 0;
  let col = 0;
  for (const char of text) {
    const width = /\p{Mark}/u.test(char) ? 0 : WIDE.test(char) ? 2 : 1;
    if (char === "\n" || (cols && col && col + width > cols)) {
      rows.push(text.slice(start, offset));
      start = char === "\n" ? offset + 1 : offset;
      col = 0;
    }
    if (char !== "\n") col += width;
    offset += char.length;
  }
  rows.push(text.slice(start));
  return rows;
}

/** Never clear or submit history recalled by a key racing a dequeue. */
export function recalledDraft(texts: readonly string[], options: { edit?: string; submit?: boolean; clear?: string[] }): InputStrategy {
  const expected = texts.join("\n");
  const singleLine = !expected.includes("\n");
  let previous: string | undefined;
  let budget: number | undefined;
  let lastChange: number | undefined;
  let before: number | undefined;
  const edit = strategy((obs) => {
    if (before === undefined) {
      before = obs.screen_state?.queue?.rows.length ?? 0;
      if (options.edit) return sendKeys([options.edit]).step(obs);
    }
    if (options.submit && previous !== undefined) return { type: "done" };
    const state = obs.screen_state;
    const reject = { type: "abort", abort: { reason: "input_not_editable" } } as const;
    if (obs.local_active || state?.dialog || state?.blocker || obs.cancelled || obs.timed_out) return reject;
    const wait = { type: "wait", condition: { type: "screenChanged" }, timeout_ms: REDRAW_MS } as const;
    if ((state?.queue?.rows.length ?? 0) > Math.max(0, before - texts.length)) return wait;
    const input = state?.input;
    if (!input?.ready) return wait;
    if (input.empty === true) return previous === undefined ? wait : { type: "done" };
    if (!queueDraftMatches(input, expected, previous === undefined ? "verify" : "clear")) {
      // A repaint can momentarily splice two lines while earlier deletions
      // drain. Never write into that frame. Require a fresh verified view.
      if (lastChange === undefined) return reject;
      const remaining = REDRAW_MS - (obs.now_ms - lastChange);
      return remaining > 0 ? { ...wait, timeout_ms: remaining } : reject;
    }
    if (options.submit) {
      previous = input.text;
      return sendKeys(["enter"]).step(obs);
    }
    if (previous !== input.text) lastChange = obs.now_ms;
    else if (lastChange !== undefined && obs.now_ms - lastChange >= REDRAW_MS) return reject;
    // Allow one deletion per screen row and separator, even for a scrolled
    // draft. A partial repaint must never replenish the budget.
    budget ??= 2 * wrappedDraft(expected, obs.screen?.cols).length;
    if (budget <= 0 || (previous === input.text && !obs.screen_changed)) {
      previous = input.text;
      return wait;
    }
    const presses = options.clear ?? Array(Math.min(budget, CLEAR_BATCH, singleLine ? 1 : 2 * (input.text?.split("\n").length ?? 1))).fill("ctrl+u");
    budget -= presses.length;
    previous = input.text;
    return { type: "do", actions: [{ type: "keys", keys: toPresses(presses) }] };
  });
  return edit;
}
