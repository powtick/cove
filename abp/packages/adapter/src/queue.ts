import { parseKeyPress } from "@agent-bridge/term";
import type { InputStrategy } from "./input.js";
import { IMAGE_MARK, inputMatchText, isAbsolutePath } from "./pieces.js";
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

/** A typed text without its whitespace, and where its absolute paths begin and end there. */
interface Typed {
  readonly text: string;
  readonly paths: ReadonlyMap<number, number>;
}

function typed(input: string): Typed {
  const paths = new Map<number, number>();
  let text = "";
  for (const word of input.split(/\s+/u)) {
    if (isAbsolutePath(word)) paths.set(text.length, text.length + word.length);
    text += word;
  }
  return { text, paths };
}

/** Where a piece seen on screen ends in the typed text when it begins at `at`, or -1. An image stands as `[Image #N]` in the place of its path. */
function endOf(piece: string, { text, paths }: Typed, at: number): number {
  if (text.startsWith(piece, at)) return at + piece.length;
  const [first = "", ...rest] = piece.split(/\[Image#\d+\]/u);
  if (!rest.length || !text.startsWith(first, at)) return -1;
  let end = at + first.length;
  for (const part of rest) {
    const after = paths.get(end);
    if (after === undefined || !text.startsWith(part, after)) return -1;
    end = after + part.length;
  }
  return end;
}

/** The end of the first place from `from` on that shows the piece, or -1. */
function find(piece: string, full: Typed, from = 0): number {
  const head = piece.split("[Image#", 1)[0];
  for (const start of head ? occurrences(full.text, head, from) : full.paths.keys()) {
    const end = start < from ? -1 : endOf(piece, full, start);
    if (end >= 0) return end;
  }
  return -1;
}

function* occurrences(text: string, part: string, from: number): Generator<number> {
  for (let at = text.indexOf(part, from); at >= 0; at = text.indexOf(part, at + 1)) yield at;
}

export function queueTextMatches(row: string, text: string): boolean {
  if (matches(row, text)) return true;
  const visible = queueText(row);
  return visible.length > 1 && visible.endsWith("…") && endOf(visible.slice(0, -1), typed(text), 0) >= 0;
}

const contains = (visible: string, part: string): boolean => !!part && visible.includes(part);

/** Call only after checking that the corresponding queue rows disappeared. */
export function queueDraftMatches(input: ScreenState["input"], expected: string, mode: "verify" | "clear" | "observe" = "verify"): boolean {
  if (!input?.ready || input.empty !== false || !input.text) return false;
  const visible = queueText(input.text);
  const full = typed(expected);
  if (!visible) return false;
  if (matches(input.text, expected)) return true;
  if (input.fragments) {
    if (input.fragments.length < 2) return false;
    let offset = 0;
    for (const fragment of input.fragments) {
      const part = queueText(fragment);
      offset = part ? find(part, full, offset) : -1;
      if (offset < 0) return false;
    }
    return true;
  }
  if (input.clipped && find(visible, full) >= 0) return true;
  if (mode === "observe") return contains(visible, full.text) || (!!input.text.match(IMAGE_MARK) && contains(queueText(inputMatchText(input.text)), queueText(inputMatchText(expected))));
  return mode === "clear" && endOf(visible, full, 0) >= 0;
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
