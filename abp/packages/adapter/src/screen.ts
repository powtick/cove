/**
 * Screen parsing (terminal form): what a screen shows, as far as the bridge
 * cares. A parser turns a screen snapshot into a {@link ScreenState}; when
 * the state changes materially the bridge stores it as a `screen` raw
 * record, so decoders can derive interactions from it and replays still work.
 */
import { InteractionKindSchema, jsonEqual, OptionKindSchema, QuestionSchema } from "@agent-bridge/protocol";
import type { ScreenSnapshot, StyleRun } from "@agent-bridge/term";
import * as z from "zod";

import type { Profile } from "./resolve.js";

export const DialogOptionSchema = z
  .object({
    id: z.string().describe("Derived from the normalized option text (see `optionId`), never from its position."),
    label: z.string().describe("Text as shown."),
    keys: z.array(z.string()).describe("Keys that choose it on this screen, in text form (`2`, `down`, `enter`)."),
    kind: OptionKindSchema.optional(),
    persists: z.boolean().optional().describe("Choosing it writes the user's or project's configuration."),
  })
  .describe("One option of an on-screen dialog.");
export type DialogOption = z.infer<typeof DialogOptionSchema>;

export const DialogSchema = z
  .object({
    id: z.string().describe("Fingerprint of this dialog instance (title, option texts, selected row), to tell it from a new one that looks the same."),
    rule: z.string().describe("Rule name and version that matched, for example `permission@3`."),
    kind: InteractionKindSchema,
    title: z.string().optional(),
    prompt: z.string(),
    options: z.array(DialogOptionSchema).describe("In screen order."),
    questions: z.array(QuestionSchema).optional().describe("For question dialogs, when they can be parsed."),
    selected: z.string().optional().describe("Highlighted option id (from inverse video)."),
    expires_in_ms: z.int().nonnegative().optional().describe("A countdown shown on the dialog."),
  })
  .describe("A dialog on screen waiting for an answer.");
export type Dialog = z.infer<typeof DialogSchema>;

export const ScreenObservationSchema = z
  .object({
    version: z.string().optional(),
    title: z.string().optional().describe("The agent's own session name, without terminal decorations."),
    model: z.string().optional(),
    effort: z.string().optional(),
    mode: z.string().optional().describe("Permission mode."),
    branch: z.string().optional(),
    context: z.object({ used_tokens: z.int().optional(), window_tokens: z.int().optional(), percent: z.number().optional() }).optional(),
    limits: z
      .array(z.object({ name: z.string(), used_percent: z.number().optional(), resets_text: z.string().optional() }))
      .optional()
      .describe("Reset times as shown; local times without a zone are not converted."),
    background_count: z.int().nonnegative().optional(),
    activity: z.string().optional().describe("What the agent is doing, in one line."),
    settings: z.record(z.string(), z.string()).optional().describe("Other settings the screen shows, by the adapter's `ConfigOption.id` (a collaboration mode, …)."),
  })
  .describe("Status information read from the screen (some agents show it nowhere else).");
export type ScreenObservation = z.infer<typeof ScreenObservationSchema>;

export const ScreenStateSchema = z
  .object({
    reattached: z.literal(true).optional().describe("The bridge saw this dialog on the first screen of a reattached terminal."),
    dialog: DialogSchema.optional(),
    queue: z
      .object({
        rows: z.array(z.string()),
        steering: z.array(z.string()).optional(),
        edit: z.string().optional(),
        promote: z.array(z.string()).optional(),
        submit: z.string().optional(),
        clipped: z.literal(true).optional().describe("The terminal has no room for the whole queue: the last row may be cut off and more may follow it."),
      })
      .optional()
      .describe("Native queued rows, pending steers and shortcuts as shown by the terminal."),
    input: z
      .object({
        ready: z.boolean().describe("The input box takes text."),
        empty: z.boolean().optional().describe("Nothing typed (placeholder text does not count)."),
        text: z.string().optional().describe("What is typed."),
        clipped: z.literal(true).optional().describe("Only a contiguous slice of the scrolled draft is visible."),
        fragments: z.array(z.string()).min(2).optional().describe("Visible text on either side of each fold in the draft, in screen order, without the fold markers."),
        suggestion: z.string().optional().describe("A next prompt the agent suggests, shown in the empty box but not typed (dim text that is not a placeholder)."),
      })
      .optional(),
    busy: z.boolean().optional().describe("Looks busy; absent when unknown."),
    blocker: z.object({ kind: z.string(), text: z.string() }).optional().describe("A startup screen in the way (trust this folder, review hooks, …) that would swallow input."),
    observed: ScreenObservationSchema.optional(),
  })
  .describe("What a screen shows, parsed. Stored as `screen` raw records when it changes materially.");
export type ScreenState = z.infer<typeof ScreenStateSchema>;

/** Turns screen snapshots into {@link ScreenState}s. */
export interface ScreenParser {
  parse(screen: ScreenSnapshot): ScreenState;
}

/** A terminal facet's screen rules. */
export interface ScreenSource {
  /** Rule set version, written into `screen` record labels and diagnostics. */
  readonly rules: string;
  /** When configured, the bridge waits for input.ready after launch, even if other sources already report idle. */
  readonly waitForPrompt?: boolean;
  parser(ctx: { readonly profile: Profile }): ScreenParser;
}

/**
 * Option id from its text: lowercase, whitespace collapsed, leading
 * numbering (`1.`, `2)`) and selection marks (`❯`, `>`) removed, other
 * characters kept. The same option keeps its id however it is numbered.
 */
const OPTION_LEAD = /^[\s❯›>*•·-]*(\d+[.)]\s*)?/u;
const NON_WORD = /[^\p{L}\p{N}]+/gu;

export function optionId(label: string): string {
  return label
    .toLowerCase()
    .replace(OPTION_LEAD, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(NON_WORD, "_")
    .replace(/^_+|_+$/g, "");
}

/** Whether two screen states differ in a way worth a `screen` record (everything but the countdown). */
export function screenStateChanged(a: ScreenState | undefined, b: ScreenState): boolean {
  return !jsonEqual(comparable(a), comparable(b));
}

/** The state with the dialog's countdown left out. */
function comparable(state: ScreenState | undefined): unknown {
  if (!state?.dialog) return state;
  const { expires_in_ms: _countdown, ...shown } = state.dialog;
  return { ...state, dialog: shown };
}

/** One line of a screen with its style runs, for the parsers that read text and emphasis together. */
export interface ScreenLine {
  readonly text: string;
  readonly styles: readonly StyleRun[];
}

/** A screen's lines with their style runs (a line without any has none). */
export function screenLines(screen: ScreenSnapshot): ScreenLine[] {
  return screen.lines.map((text, i) => ({ text, styles: screen.styles?.[i] ?? [] }));
}

/** A short fingerprint of a dialog (FNV-1a, 32 bits): the same dialog shows it, a new one that looks the same does not. */
export function fingerprint(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}

/** A parser that recognises nothing. */
export const nullScreenParser: ScreenParser = {
  parse(_screen: ScreenSnapshot): ScreenState {
    return {};
  },
};

// ------------------------------------------------------------------ dialogs drawn as option rows

/**
 * How an agent draws a dialog's options on screen, and how its screen rules
 * tell one dialog from another, for the helpers below. An adapter defines
 * one for its screen rules.
 */
export interface DialogStyle {
  /** The version of the adapter's screen rules: a dialog's rule is `<rule>@<version>`. */
  readonly version: string;
  /** The mark before the selected row (`>`, `›`). */
  readonly marker: string;
  /** A row is chosen by its number; otherwise by its hot key, or by the arrows from the selected row and Enter. */
  readonly numberKeys?: boolean;
  /** Hot keys a row's label may end with, as `(y)`; `esc` is Esc. */
  readonly hotkeys?: readonly string[];
  /** A second column, two or more spaces after a row's label, describes the row. */
  readonly descriptions?: boolean;
  /** Besides its rule, prompt and options, what a dialog's id is derived from: its title (before the prompt), the selected row (last). */
  readonly identity?: { readonly title?: boolean; readonly selected?: boolean };
}

/** An option row of a dialog on screen. */
export interface ScreenRow {
  /** Its number, in a numbered list. */
  readonly number?: string;
  /** The text, without the numbering, a hot key or a description. */
  readonly label: string;
  readonly description?: string;
  readonly hotkey?: string;
  readonly selected: boolean;
  /** Its position among the rows. */
  readonly index: number;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** The pattern of a numbered row: its indentation, the selected mark, the number, the text (`> 1. Yes`, `  2. Blue`). */
export function numberedRow(style: DialogStyle): RegExp {
  return new RegExp(`^(\\s*)(${escapeRegExp(style.marker)}\\s*)?(\\d+)\\.\\s+(.*\\S)\\s*$`);
}

/**
 * The numbered rows from line `from` up to `to`: a row's text may wrap onto
 * the next lines (indented under it); with the style's `descriptions`, a
 * second column describes it, and its `hotkeys` end its label.
 */
export function numberedRows(style: DialogStyle, texts: readonly string[], from: number, to: number): ScreenRow[] {
  const numbered = numberedRow(style);
  const hotkey = style.hotkeys && style.hotkeys.length > 0 ? new RegExp(`\\s+\\((${style.hotkeys.map(escapeRegExp).join("|")})\\)$`) : undefined;
  const rows: ScreenRow[] = [];
  for (let i = from; i < to; i++) {
    const m = numbered.exec(texts[i]!);
    if (!m) continue;
    let rest = m[4]!;
    const column = texts[i]!.indexOf(rest);
    for (let k = i + 1; k < to; k++) {
      const next = texts[k]!;
      if (next.trim() === "" || numbered.test(next) || next.search(/\S/) < column) break;
      rest = `${rest} ${next.trim()}`;
      i = k;
    }
    const split = style.descriptions ? /^(.*?\S)\s{2,}(\S.*)$/.exec(rest) : null;
    let label = split ? split[1]! : rest;
    const description = split ? split[2]!.replace(/\s+/g, " ") : undefined;
    const hot = hotkey?.exec(label);
    if (hot) label = label.slice(0, hot.index);
    rows.push({ number: m[3]!, label: label.trim(), ...(description ? { description } : {}), ...(hot ? { hotkey: hot[1]! } : {}), selected: m[2] !== undefined, index: rows.length });
  }
  return rows;
}

/** The keys that choose a row: its number (`numberKeys`) or its hot key, else the arrows from the selected row and Enter. */
export function rowKeys(style: DialogStyle, rows: readonly ScreenRow[], row: ScreenRow): string[] {
  if (style.numberKeys && row.number !== undefined) return [row.number];
  if (row.hotkey !== undefined) return [row.hotkey === "esc" ? "escape" : row.hotkey];
  const selected = rows.find((r) => r.selected)?.index ?? 0;
  const moves = Array<string>(Math.abs(row.index - selected)).fill(row.index > selected ? "down" : "up");
  return [...moves, "enter"];
}

/**
 * A dialog found by rule `rule`: its id a fingerprint of the rule, the
 * prompt and the option ids (with the title and the selected row where the
 * style says so), the selected row as `selected`, and `extra`.
 */
export function dialogOf(style: DialogStyle, rule: string, kind: Dialog["kind"], prompt: string, rows: readonly ScreenRow[], options: DialogOption[], extra: Partial<Dialog> = {}): Dialog {
  const selected = rows.find((r) => r.selected);
  const identity = [rule, ...(style.identity?.title ? [extra.title ?? ""] : []), prompt, options.map((o) => o.id).join("|"), ...(style.identity?.selected ? [selected?.label ?? ""] : [])];
  return {
    id: fingerprint(identity.join("|")),
    rule: `${rule}@${style.version}`,
    kind,
    prompt,
    options,
    ...(selected ? { selected: optionId(selected.label) } : {}),
    ...extra,
  };
}

/** The index of the last element that matches, or -1 (es2022 has no `findLastIndex`). */
export function lastIndex<T>(list: readonly T[], match: (value: T, index: number) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) if (match(list[i]!, i)) return i;
  return -1;
}
