/**
 * Claude Code's screen, as far as the bridge cares: the dialog waiting for
 * an answer (found by its text, never by its position), the input box, the
 * status line under it, and the startup screen that would swallow input.
 *
 * The screen only adds what the records and hooks cannot give: the options a
 * dialog shows right now, a dialog no hook announces (the folder trust
 * screen), the input box (`input_draft`), and the permission mode and effort
 * the status lines show. Rules are versioned: a rule that changes gets a new
 * number, written into `screen` record labels.
 */
import {
  type Dialog,
  type DialogOption,
  fingerprint,
  optionId,
  queueShortcut,
  type ScreenLine,
  type ScreenObservation,
  type ScreenParser,
  type ScreenSource,
  type ScreenState,
  screenLines,
} from "@agent-bridge/adapter";
import type { Question } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";

import { EFFORT_ALTERNATION } from "./records.js";

/** Version of the screen rules (Claude Code 2.1.x). 6: quoted, wrapped Ask prompts and the 2.1.353 trust dialog prompt. */
export const SCREEN_RULES = "6";

/** The marks the line above the input box puts before the effort (`◐ medium · /effort`). */
const EFFORT_MARK = "[○◐●◉◈]";
/** The `/model` picker: its footer offers the choice for this session only (`s`). */
const PICKER = /\bs to use this session only\b/;
/** The words of that footer, for the step machines that look for the picker on the raw screen. */
export const PICKER_TEXT = "to use this session only";
/** The picker's effort line: `◐ Medium effort ←/→ to adjust`. */
const PICKER_EFFORT = new RegExp(`${EFFORT_MARK}\\s+(${EFFORT_ALTERNATION}) effort\\b`, "i");
/** The effort line above the input box: `● high · /effort`. */
const EFFORT_LINE = new RegExp(`${EFFORT_MARK}\\s+(${EFFORT_ALTERNATION})\\s+·\\s+/effort`);
/** The buttons of an MCP form, on one line: `Accept    Decline`. */
const FORM_ACCEPT = /\bAccept\b/;
const FORM_DECLINE = /\bDecline\b/;

const RULE = /^\s*─{20,}\s*$/;
const NUMBERED = /^\s*(❯\s*)?(\d+)\.\s+(.*\S)\s*$/;
const BOX_PROMPT = /^❯[  ]?(.*)$/;

/** Permission modes as the status line names them. */
const MODE_NAMES: readonly [RegExp, string][] = [
  [/\bmanual mode on\b/, "default"],
  [/\baccept edits on\b/, "acceptEdits"],
  [/\bplan mode on\b/, "plan"],
  [/\bauto mode on\b/, "auto"],
  [/\bbypass permissions on\b/, "bypassPermissions"],
  [/\bdon't ask mode on\b/i, "dontAsk"],
];

/** Whether the code points `[start, start + length)` of a line are dim. */
function dimAt(line: ScreenLine, start: number): boolean {
  return line.styles.some((r) => r.dim === true && start >= r.start && start < r.start + r.length);
}

/**
 * Numbered options from `from` on: label, number, whether selected. With
 * `wrapped`, lines indented under a label continue it (a long option wraps
 * at the terminal's width); otherwise they describe it.
 */
function numberedOptions(lines: readonly ScreenLine[], from: number, to: number, wrapped = false): { label: string; number: string; selected: boolean; checked?: boolean; row: number }[] {
  const out: { label: string; number: string; selected: boolean; checked?: boolean; row: number }[] = [];
  for (let i = from; i < to; i++) {
    const match = NUMBERED.exec(lines[i]!.text);
    if (!match) continue;
    let label = match[3]!;
    if (wrapped) {
      const column = lines[i]!.text.indexOf(label);
      for (let k = i + 1; k < to; k++) {
        const next = lines[k]!.text;
        // A key hint under an option ("shift+tab to …") is not part of its label.
        if (next.trim() === "" || NUMBERED.test(next) || next.search(/\S/) < column || /\b(shift|ctrl|alt)\+|\b(Esc|Enter|Tab) to\b/i.test(next)) break;
        label = `${label} ${next.trim()}`;
        i = k;
      }
    }
    let checked: boolean | undefined;
    const box = /^\[([ ✔✓x])\]\s*(.*)$/.exec(label);
    if (box) {
      checked = box[1] !== " ";
      label = box[2]!;
    }
    out.push({
      label: label
        .replace(/\s+·\s+.*$/, "")
        .replace(/\s{2,}.*$/, "")
        .trim(),
      number: match[2]!,
      selected: match[1] !== undefined,
      ...(checked === undefined ? {} : { checked }),
      row: i,
    });
  }
  return out;
}

/** What choosing a permission option means. */
function permissionKind(label: string): Pick<DialogOption, "kind" | "persists"> {
  const l = label.toLowerCase();
  if (/^no\b/.test(l)) return { kind: "deny" };
  if (/don't ask again|always allow/.test(l)) return { kind: "allow_always", persists: true };
  if (/during this session|switch to auto mode|allow all edits/.test(l)) return { kind: "allow_session" };
  if (/^yes\b/.test(l)) return { kind: "allow_once" };
  return { kind: "other" };
}

/** The project trust gate and the session-only gate for an additional directory. */
function trustDialog(texts: string[]): { dialog: Dialog; blocker: NonNullable<ScreenState["blocker"]> } | undefined {
  const directory = texts.findIndex((t) => /^\s*Adding a new directory:/.test(t));
  const project = texts.findIndex((t) => /Is this a project you created or one you trust\?|Do you trust the files in this folder\?|^\s*Trust this folder\?/.test(t));
  const start = Math.max(directory, project);
  if (start < 0) return undefined;
  const adding = directory > project;
  const labels = adding ? ["No, start without it", "Yes, add it"] : ["No, exit", "Yes, I trust this folder"];
  const rows = texts
    .slice(start + 1)
    .map((t, i) => ({ label: t.trim().replace(/^❯\s*/, ""), selected: t.trimStart().startsWith("❯"), index: start + 1 + i }))
    .filter((row) => labels.includes(row.label));
  const selected = rows.findIndex((row) => row.selected);
  if (rows.length !== 2 || selected < 0 || rows[0]!.label === rows[1]!.label) return undefined;
  const prompt = adding
    ? texts
        .slice(start, rows[0]!.index)
        .map((t) => t.trim())
        .filter(Boolean)
        .join(" ")
    : texts[start]!.trim();
  if (adding && !prompt.includes("Is this a directory you created or one you trust?")) return undefined;
  const options: DialogOption[] = rows.map(({ label }, i) => {
    const keys = i === selected ? ["enter"] : [i > selected ? "down" : "up", "enter"];
    if (label === "Yes, I trust this folder") return { id: optionId(label), label, keys, kind: "allow_always", persists: true };
    return { id: optionId(label), label, keys, kind: adding ? (label === "Yes, add it" ? "allow_session" : "deny") : "cancel" };
  });
  return {
    dialog: {
      id: fingerprint(`trust|${prompt}|${options[selected]!.id}`),
      rule: `trust@${SCREEN_RULES}`,
      kind: "dialog",
      title: adding ? "Add this directory?" : "Trust this folder?",
      prompt,
      options,
      selected: options[selected]!.id,
    },
    blocker: { kind: "trust", text: prompt },
  };
}

/** A single heading or the inverse-video tab of the question on screen. */
function questionHeader(line: ScreenLine): string {
  if (/^\s*Ask\s{2,}/.test(line.text)) {
    const tab = line.styles.find((style) => style.inverse);
    return tab
      ? [...line.text]
          .slice(tab.start, tab.start + tab.length)
          .join("")
          .trim()
      : "";
  }
  return line.text
    .replace(/^\s*(?:☐|☒|←|Ask ·)\s*/, "")
    .replace(/\s+✔\s+Submit.*$/, "")
    .replace(/\s*→\s*$/, "")
    .trim();
}

/** The key hints under the picker. They change while the cursor is on the write-in, which is a text field of its own. */
const PICKER_FOOTER =
  /Enter to select · (?:↑\/↓|Tab\/Arrow keys) to navigate|↑\/↓ to navigate · (?:(?:←\/→ to switch · )?(?:enter to select|space to toggle)|enter to (?:submit|confirm)(?: · ctrl\+g to edit in [^·]+)?) · esc to cancel/i;

/** The write path also needs the actual checkbox, write-in and tab rows, which stay out of the recorded dialog. */
export function questionPicker(lines: readonly ScreenLine[], texts = lines.map((l) => l.text)) {
  const footer = texts.findIndex((text) => PICKER_FOOTER.test(text));
  if (footer < 0) return;
  const headerAt = texts.findIndex((t, i) => i < footer && /^\s*(?:[☐☒←]\s|Ask · |Ask\s{2,}.+\s+Submit\s*$)/.test(t));
  if (headerAt < 0) return;
  const options = numberedOptions(lines, headerAt + 1, footer);
  const writeIns = options.filter((o) => /^Type something(?: else)?\.?$/.test(o.label));
  const choices = options.filter((o) => !writeIns.includes(o) && o.label !== "Chat about this" && o.label !== "Submit");
  const multi = options.some((o) => o.checked !== undefined);
  // Keep the wrap boundaries for comparison with the original hook text.
  const promptLines = texts
    .slice(headerAt + 1, options[0]?.row ?? footer)
    .map((line) => line.replace(/^\s*│(?: |$)/, "").trim())
    .filter(Boolean);
  const text = promptLines.join(" ");
  const header = questionHeader(lines[headerAt]!);
  const question: Question = {
    id: "q1",
    ...(header ? { header } : {}),
    text,
    mode: multi ? "multi" : "single",
    options: choices.map((o) => ({ id: optionId(o.label), label: o.label })),
    allow_other: options.some((o) => /^Type something/.test(o.label)),
  };
  const dialogOptions: DialogOption[] = choices.map((o) => ({ id: optionId(o.label), label: o.label, keys: [o.number], kind: "other" }));
  const selected = options.find((o) => o.selected);
  const dialog: Dialog = {
    id: fingerprint(`question|${text}|${dialogOptions.map((o) => o.id).join("|")}|${options.map((o) => (o.checked ? "1" : "0")).join("")}|${selected?.label ?? ""}`),
    rule: `question@${SCREEN_RULES}`,
    kind: "question",
    title: header || "Question",
    prompt: text,
    options: dialogOptions,
    questions: [question],
    ...(selected ? { selected: optionId(selected.label) } : {}),
  };
  return { dialog, headerAt, footer, options, writeIns, promptLines };
}

/** Finds the dialog on a screen, if one is there. */
function findDialog(lines: readonly ScreenLine[]): { dialog: Dialog; blocker?: ScreenState["blocker"] } | undefined {
  const texts = lines.map((l) => l.text);
  const find = (re: RegExp) => texts.findIndex((t) => re.test(t));
  const trust = trustDialog(texts);
  if (trust) return trust;

  // Plan approval: "… ready to execute. Would you like to proceed?" and its numbered options.
  const plan = find(/Would you like to proceed\?/);
  if (plan >= 0) {
    const options = numberedOptions(lines, plan + 1, Math.min(lines.length, plan + 12), true);
    if (options.length > 0) {
      // Approving options name the mode that follows; any other (also feedback typed into it) sends the plan back.
      const dialogOptions: DialogOption[] = options.map((o) => {
        const l = o.label.toLowerCase();
        const approve = /^yes\b/.test(l);
        return { id: optionId(o.label), label: o.label, keys: [o.number], kind: approve ? "allow_once" : "deny" };
      });
      const selected = options.find((o) => o.selected);
      return {
        dialog: {
          id: fingerprint(`plan|${dialogOptions.map((o) => o.id).join("|")}|${selected?.label ?? ""}`),
          rule: `plan_approval@${SCREEN_RULES}`,
          kind: "plan_approval",
          title: "Approve the plan?",
          prompt: texts[plan]!.trim(),
          options: dialogOptions,
          ...(selected ? { selected: optionId(selected.label) } : {}),
        },
      };
    }
  }

  // Check the question controls first. A question may itself start with "Do you want to".
  const picker = questionPicker(lines, texts);
  if (picker) return { dialog: picker.dialog };

  // Permission: "Do you want to …?" with numbered options and "Esc to cancel".
  const ask = find(/^\s*Do you want to .+\?\s*$/);
  if (ask >= 0 && texts.slice(ask).some((t) => /esc to cancel/i.test(t))) {
    const options = numberedOptions(lines, ask + 1, Math.min(lines.length, ask + 14), true);
    if (options.length > 0) {
      const dialogOptions: DialogOption[] = options.map((o) => ({ id: optionId(o.label), label: o.label, keys: [o.number], ...permissionKind(o.label) }));
      const selected = options.find((o) => o.selected);
      const title = texts
        .slice(Math.max(0, ask - 8), ask)
        .map((t) => t.trim())
        .find((t) => /^(Bash command|Edit file|Create file|Write|Read file|Fetch|Web search|Tool use|MCP tool)/.test(t));
      return {
        dialog: {
          id: fingerprint(`permission|${texts[ask]!.trim()}|${dialogOptions.map((o) => o.id).join("|")}|${selected?.label ?? ""}`),
          rule: `permission@${SCREEN_RULES}`,
          kind: "permission",
          ...(title ? { title } : {}),
          prompt: texts[ask]!.trim(),
          options: dialogOptions,
          ...(selected ? { selected: optionId(selected.label) } : {}),
        },
      };
    }
  }

  // An MCP server's form: its fields one under the other, then the Accept and Decline buttons on one line.
  const form = find(/MCP server [“"].+[”"] requests your input/);
  if (form >= 0) {
    const buttons = texts.slice(form + 1).find((t) => FORM_ACCEPT.test(t) && FORM_DECLINE.test(t)) ?? "";
    const options: DialogOption[] = ["Accept", "Decline"]
      .filter((label) => (label === "Accept" ? FORM_ACCEPT : FORM_DECLINE).test(buttons))
      .map((label) => ({ id: optionId(label), label, keys: [], kind: label === "Accept" ? "allow_once" : "deny" }));
    return { dialog: { id: fingerprint(`form|${texts[form]!.trim()}`), rule: `form@${SCREEN_RULES}`, kind: "form", prompt: texts[form]!.trim(), options } };
  }
  return undefined;
}

/** The rows of the full-width rules (the input box sits between the last two). */
function ruleRows(lines: readonly ScreenLine[]): number[] {
  return lines.flatMap((l, i) => (RULE.test(l.text) ? [i] : []));
}

/** The input box: the line after the last but one full-width rule, starting with `❯`. */
function findInput(lines: readonly ScreenLine[], rules: readonly number[]): ScreenState["input"] {
  if (rules.length === 1 && rules[0]! > 0 && lines.slice(0, rules[0]).every((l) => /^ {2}|^$/.test(l.text))) {
    const text = lines
      .slice(0, rules[0])
      .map((l) => l.text.trimEnd())
      .join("\n")
      .trim();
    if (text) return { ready: true, empty: false, text, clipped: true };
  }
  if (rules.length < 2) return undefined;
  const top = rules.at(-2)!;
  const bottom = rules.at(-1)!;
  const first = lines[top + 1];
  if (!first || bottom <= top + 1) return undefined;
  const match = BOX_PROMPT.exec(first.text);
  if (!match) return undefined;
  const startCol = first.text.length - match[1]!.length;
  // Dim text in an empty box is a placeholder (`Try "…"`) or a suggested next prompt, not typed text.
  const dim = dimAt(first, startCol) || dimAt(first, startCol + 1);
  const typedFirst = dim || /Press up to edit queued messages/i.test(match[1]!) ? "" : match[1]!;
  const rest = lines.slice(top + 2, bottom).map((l) => (dimAt(l, 0) ? "" : l.text.replace(/^ {2}/, "")));
  const text = [typedFirst, ...rest].join("\n").replace(/\s+$/u, "");
  const shown = dim ? match[1]!.trim() : "";
  // Both are dim and look the same; only their words tell them apart. That is a rule of this screen
  // version (rules 1, Claude Code 2.1), as finding dialogs by their text is: the placeholder of an
  // empty session reads `Try "…"`, a suggested prompt after a turn does not.
  const suggestion = text === "" && shown !== "" && !/^Try "/.test(shown) ? shown : undefined;
  return { ready: true, empty: text === "", ...(text === "" ? {} : { text }), ...(suggestion === undefined ? {} : { suggestion }) };
}

/** What the lines around the input box show: the permission mode, the effort, whether it works. */
function observe(lines: readonly ScreenLine[], rules: readonly number[]): { observed?: ScreenObservation; busy?: boolean } {
  if (rules.length < 2) return {};
  const below = lines
    .slice(rules.at(-1)! + 1)
    .map((l) => l.text)
    .join(" ");
  const above = lines
    .slice(Math.max(0, rules.at(-2)! - 2), rules.at(-2)!)
    .map((l) => l.text)
    .join(" ");
  const mode = MODE_NAMES.find(([re]) => re.test(below))?.[1];
  const effort = EFFORT_LINE.exec(above)?.[1];
  const observed: ScreenObservation = { ...(mode ? { mode } : {}), ...(effort ? { effort } : {}) };
  const busy = below.trim() === "" ? undefined : /esc to interrupt/.test(below);
  return { ...(Object.keys(observed).length > 0 ? { observed } : {}), ...(busy === undefined ? {} : { busy }) };
}

/** The `/model` picker, open: it takes no text, and shows the effort it would set. */
function modelPicker(lines: readonly ScreenLine[]): ScreenState | undefined {
  if (!lines.some((l) => PICKER.test(l.text))) return undefined;
  const effort = lines.map((l) => PICKER_EFFORT.exec(l.text)?.[1]?.toLowerCase()).find((e) => e !== undefined);
  return { input: { ready: false }, ...(effort ? { observed: { effort } } : {}) };
}

/** Parses one screen. */
export function parseScreen(screen: ScreenSnapshot): ScreenState {
  const lines = screenLines(screen);
  const picker = modelPicker(lines);
  if (picker) return picker;
  const found = findDialog(lines);
  if (found) return { dialog: found.dialog, input: { ready: false }, ...(found.blocker ? { blocker: found.blocker } : {}) };
  const rules = ruleRows(lines);
  const input = findInput(lines, rules);
  if (input?.text) {
    // 2.1.357 folds the middle of a large recalled group, even within a word.
    const fragments = input.text.replaceAll("\n", "").split(/\[\.\.\.Truncated text #\d+ \+\d+ lines?\.\.\.\]/);
    if (fragments.length > 1) input.fragments = fragments;
  }
  const queue = input && !input.clipped && nativeQueue(screen.lines, rules.at(-2)!);
  return { ...(input ? { input } : { input: { ready: false } }), ...(queue ? { queue } : {}), ...observe(lines, rules) };
}

/** Claude Code's screen rules. */
export const screen: ScreenSource = {
  waitForPrompt: true,
  rules: SCREEN_RULES,
  parser: (): ScreenParser => ({ parse: parseScreen }),
};

function nativeQueue(lines: readonly string[], top: number): ScreenState["queue"] {
  let end = top - 1;
  while (end >= 0 && !/^\s*⎿\s+Queued(?:\s*·|\s*$)/.test(lines[end]!)) end--;
  if (end < 0 || (!lines.slice(top).some((line) => /Press up to edit queued messages/i.test(line)) && top - end > 4)) return;
  const chord = /Queued\s*·\s*(.+?) to send now/i.exec(lines[end]!)?.[1];
  const promote = chord?.split(/\s+/).map((key) => queueShortcut(key, ""));
  const rows: string[] = [];
  let continuation = "";
  for (let i = end - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (/^❯\s/.test(line)) {
      rows.unshift(line.slice(2) + continuation);
      continuation = "";
    } else if (!line.trim() && rows.length && /^\s*… \+\d+ lines?\s*$/.test(lines[i - 1] ?? "")) continue;
    else if (/^\s*… \+\d+ lines?\s*$/.test(line)) continuation = "…";
    else if (/^ {2}(?!⎿)/.test(line)) continuation = `\n${line.slice(2)}${continuation}`;
    else break;
  }
  if (rows.length) return { rows, edit: "up", ...(promote ? { promote: promote.every(Boolean) ? promote : ["ctrl+x", "ctrl+s"] } : {}) };
}
