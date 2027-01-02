/**
 * The Codex screen parser locates dialogs by their text and reads the input
 * box and status line. It marks the prompt unavailable during folder trust,
 * hook review and the startup draft that takes image paths as plain text.
 *
 * The screen adds what records and hooks cannot give: the options a dialog
 * shows right now (approvals are not recorded at all), dialogs no hook
 * announces (the plan menu, an MCP server's request, startup screens), the
 * input box (`input_draft`), the thread name in the window title, and the
 * model, effort and plan mode the status line shows. A changed rule gets
 * a new version number in the `screen` record labels.
 */
import {
  type Dialog,
  type DialogOption,
  type DialogStyle,
  dialogOf,
  lastIndex,
  numberedRow,
  numberedRows,
  optionId,
  queueShortcut,
  rowKeys,
  type ScreenLine,
  type ScreenObservation,
  type ScreenParser,
  type ScreenRow,
  type ScreenSource,
  type ScreenState,
  screenLines,
} from "@agent-bridge/adapter";
import type { Question } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";

import { effortOfLabel, hasAdvancedReasoning, modelOfLabel, presetOfLabel } from "./records.js";

/** Screen rules version 6 recognizes the Ultra composer, Persistent effort and the weekly limit banner. */
export const SCREEN_RULES = "6";

/**
 * Codex's dialogs: `›` marks the selected row, which a hot key (`(y)`) or
 * the arrows and Enter choose; a second column describes a row; a dialog is
 * told apart by its selected row too.
 */
const STYLE: DialogStyle = { version: SCREEN_RULES, marker: "›", hotkeys: ["y", "n", "p", "a", "esc"], descriptions: true, identity: { selected: true } };
/** A numbered option row: `› 1. Yes, proceed (y)`, `  2. Blue               Choose blue.` */
const NUMBERED = numberedRow(STYLE);

/** Whether code point `at` of a line has a style. */
function styled(line: ScreenLine, at: number, style: "dim" | "inverse"): boolean {
  return line.styles.some((r) => r[style] === true && at >= r.start && at < r.start + r.length);
}

/** What choosing a permission option means. */
function permissionKind(label: string): Pick<DialogOption, "kind" | "persists"> {
  const l = label.toLowerCase();
  if (/^(no|cancel)\b/.test(l)) return { kind: /^cancel\b/.test(l) ? "cancel" : "deny" };
  if (/don't ask again|always allow|remember this choice for future/.test(l)) return { kind: "allow_always", persists: true };
  if (/for this session|during this session/.test(l)) return { kind: "allow_session" };
  if (/^(yes|allow)\b/.test(l)) return { kind: "allow_once" };
  return { kind: "other" };
}

type Found = { dialog: Dialog; blocker?: ScreenState["blocker"] };

/** A dialog whose numbered options follow its prompt line and end at its footer. */
function optionsBetween(lines: readonly ScreenLine[], from: number, footer: RegExp): { rows: ScreenRow[]; footer: number } | undefined {
  const end = lines.findIndex((l, i) => i > from && footer.test(l.text));
  if (end < 0) return undefined;
  const rows = numberedRows(
    STYLE,
    lines.map((l) => l.text),
    from + 1,
    end,
  );
  return rows.length > 0 ? { rows, footer: end } : undefined;
}

const COMMAND_QUESTION = /^.{0,12}?(Would you like to .+\?)\s*$/;
const APPROVAL_FOOTER = /^\s*Press enter to confirm or esc to cancel\s*$/i;

/** Use one footer, heading, and the rows between them. A question quoted in the transcript is not an approval. */
function commandApproval(texts: readonly string[]): Found | undefined {
  const footer = lastIndex(texts, (text) => APPROVAL_FOOTER.test(text));
  if (footer < 0) return undefined;
  const ask = lastIndex(texts, (text, i) => i < footer && COMMAND_QUESTION.test(text));
  if (ask < 0) return undefined;
  const first = texts.findIndex((text, i) => i > ask && i < footer && NUMBERED.test(text));
  if (first < 0) return undefined;
  const rows = numberedRows(STYLE, texts, first, footer);
  if (!rows.some((row) => row.selected)) return undefined;
  const options: DialogOption[] = rows.map((row) => ({
    id: optionId(row.label),
    label: row.label,
    keys: rowKeys(STYLE, rows, row),
    ...permissionKind(row.label),
  }));
  if (!options.some((o) => o.kind?.startsWith("allow")) || !options.some((o) => o.kind === "deny" || o.kind === "cancel")) return undefined;
  const prompt = COMMAND_QUESTION.exec(texts[ask]!)![1]!;
  const commandAt = texts.findIndex((text, i) => i > ask && i < first && /^\s*\$ /.test(text));
  const parts: string[] = [];
  if (commandAt >= 0) {
    const line = texts[commandAt]!;
    const dollar = line.indexOf("$ ");
    parts.push(line.slice(dollar + 2).trim());
    for (const next of texts.slice(commandAt + 1, first)) {
      if (!next.trim() || next.search(/\S/) < dollar) break;
      parts.push(next.trim());
    }
  }
  const command = parts.join(" ").trim();
  return { dialog: dialogOf(STYLE, "permission", "permission", prompt, rows, options, { title: command ? `Run ${command}?` : prompt }) };
}

/** Finds the dialog on a screen, if one is there. */
function findDialog(lines: readonly ScreenLine[]): Found | undefined {
  const texts = lines.map((l) => l.text);
  const find = (re: RegExp) => texts.findIndex((t) => re.test(t));

  // Folder trust: a startup screen in the way; the selection moves with the arrows (or digits), Enter answers.
  const trust = find(/^\s*Trust this folder\?/);
  if (trust >= 0) {
    const found = optionsBetween(lines, trust, /enter continue|esc back/);
    if (found) {
      const options: DialogOption[] = found.rows.map((r) => ({
        id: optionId(r.label),
        label: r.label,
        keys: rowKeys(STYLE, found.rows, r),
        ...(/^trust\b/i.test(r.label) ? { kind: "allow_always" as const, persists: true } : { kind: "cancel" as const }),
      }));
      const prompt = "Trust this folder?";
      return { dialog: dialogOf(STYLE, "trust", "dialog", prompt, found.rows, options, { title: "Trust this folder?" }), blocker: { kind: "trust", text: texts[trust]!.trim() } };
    }
  }

  // Hooks to review before they run: a startup screen in the way; trusting them writes the configuration.
  const hooks = find(/^\s*Hooks need review\s*$/);
  if (hooks >= 0) {
    const found = optionsBetween(lines, hooks, /enter confirm|esc skip/);
    if (found) {
      const options: DialogOption[] = found.rows.map((r) => ({
        id: optionId(r.label),
        label: r.label,
        keys: rowKeys(STYLE, found.rows, r),
        ...(/^trust all\b/i.test(r.label) ? { kind: "allow_always" as const, persists: true } : /^continue without/i.test(r.label) ? { kind: "deny" as const } : { kind: "other" as const }),
      }));
      return { dialog: dialogOf(STYLE, "hooks", "dialog", "Hooks need review", found.rows, options, { title: "Review hooks?" }), blocker: { kind: "hooks", text: "Hooks need review" } };
    }
  }

  // The menu at the end of a plan.
  const plan = find(/^\s*Implement this plan\?\s*$/);
  if (plan >= 0) {
    const found = optionsBetween(lines, plan, /enter select|esc back/);
    if (found) {
      const options: DialogOption[] = found.rows.map((r) => ({ id: optionId(r.label), label: r.label, keys: rowKeys(STYLE, found.rows, r), kind: /^yes\b/i.test(r.label) ? "allow_once" : "deny" }));
      return { dialog: dialogOf(STYLE, "plan_approval", "plan_approval", "Implement this plan?", found.rows, options, { title: "Implement this plan?" }) };
    }
  }

  // A running command's approval can have a few cells from the previous draw ahead of its heading.
  const approval = commandApproval(texts);
  if (approval) return approval;

  // An MCP tool call to approve: `Allow the <server> MCP server to run tool "<tool>"?`.
  const mcp = find(/^\s*Allow the .+ MCP server to run tool .+\?\s*$/);
  if (mcp >= 0) {
    const found = optionsBetween(lines, mcp, /enter to submit|esc to cancel/);
    if (found) {
      const options: DialogOption[] = found.rows.map((r) => ({ id: optionId(r.label), label: r.label, keys: rowKeys(STYLE, found.rows, r), ...permissionKind(r.label) }));
      const prompt = texts[mcp]!.trim();
      return { dialog: dialogOf(STYLE, "mcp_tool", "permission", prompt, found.rows, options, { title: prompt }) };
    }
  }

  // An MCP server asks for input (an elicitation): `<server> needs your approval.`, shown as yes or no without fields.
  const elicit = find(/^\s*\S.* needs your approval\.\s*$/);
  if (elicit >= 0) {
    const found = optionsBetween(lines, elicit, /Press enter to confirm or esc to cancel/);
    if (found) {
      const options: DialogOption[] = found.rows.map((r) => ({
        id: optionId(r.label),
        label: r.label,
        keys: rowKeys(STYLE, found.rows, r),
        kind: /^yes\b/i.test(r.label) ? "allow_once" : /^cancel\b/i.test(r.label) ? "cancel" : "deny",
      }));
      const firstRow = texts.findIndex((t, i) => i > elicit && NUMBERED.test(t));
      const message = texts
        .slice(elicit + 1, firstRow)
        .map((t) => t.trim())
        .filter((t) => t !== "" && !/^Server:/.test(t))
        .join(" ");
      return { dialog: dialogOf(STYLE, "form", "form", message || texts[elicit]!.trim(), found.rows, options, { title: texts[elicit]!.trim() }) };
    }
  }

  // A question of `request_user_input`: `Question 1/2 (2 unanswered)`, the question, numbered options.
  const question = find(/^\s*Question (\d+)\/(\d+)\b/);
  if (question >= 0) {
    const found = optionsBetween(lines, question, /enter to submit|esc to interrupt/);
    if (found) {
      const position = /Question (\d+)\/(\d+)/.exec(texts[question]!)!;
      const text = texts
        .slice(
          question + 1,
          lines.findIndex((l, i) => i > question && NUMBERED.test(l.text)),
        )
        .map((t) => t.trim())
        .filter((t) => t !== "")
        .join(" ");
      const choices = found.rows.filter((r) => !/^None of the above$/i.test(r.label));
      const options: DialogOption[] = found.rows.map((r) => ({ id: optionId(r.label), label: r.label, keys: rowKeys(STYLE, found.rows, r), kind: "other" }));
      const q: Question = {
        id: `q${position[1]}`,
        text,
        mode: "single",
        options: choices.map((r) => ({ id: optionId(r.label), label: r.label, ...(r.description ? { description: r.description } : {}) })),
        allow_other: choices.length < found.rows.length,
      };
      return { dialog: dialogOf(STYLE, "question", "question", text, found.rows, options, { title: `Question ${position[1]}/${position[2]}`, questions: [q] }) };
    }
  }
  return undefined;
}

const BANNER = /^\s*│?\s*>_ OpenAI Codex \(v([^ )]+)\)\s*│?\s*$/;
/** `GPT-6.3-Astra max fast · /path · <title>`. Limit the optional tier to known names to avoid matching transcript prose. */
const STATUS = /^\s{2}(\S.*?)\s+(minimal|low|medium|high|xhigh|max|ultra|persistent|default)(?:\s+(?:[Ff]ast|[Ff]lex|[Pp]riority|ultrafast|low latency))?\s+·\s+\S/;
/** The footer lines under the status line. */
const FOOTER = /\? for shortcuts|tab to queue message|esc again to edit previous message|Browsing transcript|esc to interrupt\)|ctrl \+ c again|for agents/;

/** Where the input box is: the last `› ` or Ultra `» ` line above the status line, with the lines that continue it. */
function findInput(lines: readonly ScreenLine[]): { box: ScreenState["input"]; top: number; status?: number } | undefined {
  const status = lastIndex(lines, (l) => STATUS.test(l.text));
  const footer = lastIndex(lines, (l) => FOOTER.test(l.text));
  // A tall composer hides the footer. Codex keeps the prompt sign and a right-edge scroll arrow.
  const scrolled = lastIndex(lines, (l) => /^[›»]\s.*\s↑\s*$/.test(l.text));
  const bottom = scrolled >= 0 && scrolled > Math.max(status, footer) ? lines.length : status >= 0 ? status : footer;
  if (bottom < 0) return undefined;
  const top = lastIndex(lines, (l, i) => i < bottom && /^[›»](\s|$)/.test(l.text));
  if (top < 0) return undefined;
  const first = lines[top]!;
  // The placeholder is dim; typed text is not.
  const placeholder = styled(first, 2, "dim");
  const rest = lines.slice(top + 1, bottom).map((l) => l.text);
  while (rest.length > 0 && /^(?:─+)?$/.test(rest.at(-1)!.trim())) rest.pop();
  const clipped = top === scrolled;
  const body = (line: string) => (clipped ? line.replace(/\s+[↑↓]\s*$/, "") : line);
  const text = placeholder ? "" : [body(first.text.replace(/^[›»]\s?/, "")), ...rest.map((t) => body(t.replace(/^ {2}/, "")))].join("\n").replace(/\s+$/u, "");
  // The transcript view keeps the box on screen, but it takes no text.
  const browsing = lines.some((l) => /Browsing transcript/.test(l.text));
  return { top, box: { ready: !browsing, ...(clipped && { clipped: true as const }), empty: text === "", ...(text === "" ? {} : { text }) }, ...(status >= 0 ? { status } : {}) };
}

/** What the status line shows: the model, the effort, plan mode; and what the screen says about the permissions chosen last. */
function observe(lines: readonly ScreenLine[], status: number | undefined): { observed?: ScreenObservation; busy: boolean } {
  const observed: { model?: string; effort?: string; version?: string } = {};
  if (status !== undefined) {
    const text = lines[status]!.text;
    const m = STATUS.exec(text);
    if (m) {
      observed.model = modelOfLabel(m[1]!);
      const effort = effortOfLabel(m[2]!);
      if (effort) observed.effort = effort;
    }
    const version = / · (\d+\.\d+\.\d+(?:-[\w.]+)?)\s*$/.exec(text)?.[1];
    if (version && hasAdvancedReasoning(version)) observed.version = version;
  }
  // A reattached process was not launched by this bridge. Its banner can establish the live version before the first turn.
  if (observed.version === undefined) {
    for (const line of lines) {
      const version = BANNER.exec(line.text)?.[1];
      if (version === undefined || !hasAdvancedReasoning(version)) continue;
      observed.version = version;
      break;
    }
  }
  const busy = lines.some((l) => /\besc to interrupt\)/.test(l.text) && !/^[›»]/.test(l.text));
  return { ...(Object.keys(observed).length > 0 ? { observed } : {}), busy };
}

/** Only the optional animated Braille logo can appear between the loading banner and the startup draft. */
function hasLoadingBanner(lines: readonly ScreenLine[], top: number): boolean {
  const first = lines.findIndex((line) => !!line.text.trim());
  if (first < 0 || first + 1 >= top || !BANNER.test(lines[first]!.text) || lines[first + 1]!.text.trim() !== "loading") return false;
  return lines.slice(first + 2, top).every((line) => /^[ \u2800-\u28ff]*$/u.test(line.text));
}

/** The indicator can move to the shortcut footer below a wrapped thread title. */
export function planModeShown(lines: readonly string[]): boolean | undefined {
  const at = lastIndex(lines, (l) => STATUS.test(l));
  if (at < 0) return undefined;
  return lines.slice(at).some((line) => /(?:^| {2,}| · )Plan mode(?: *\(| *·| *$)/.test(line));
}

/** The permission preset the screen said was chosen last (`Permission selection requested: Read Only`). */
export function permissionsShown(lines: readonly string[]): string | undefined {
  const at = lastIndex(lines, (l) => /Permission selection requested: /.test(l));
  const line = at < 0 ? undefined : lines[at];
  const label = line === undefined ? undefined : /Permission selection requested: (.+?)\s*$/.exec(line)?.[1];
  return label === undefined ? undefined : presetOfLabel(label);
}

/** Codex's default window title ends in the project directory, even before the thread has a name. */
function threadTitle(windowTitle: string | undefined): string | undefined {
  if (!windowTitle) return undefined;
  const text = windowTitle.replace(/^(?:[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] |\[ [!.] \] Action Required \| )/u, "");
  const separator = " | ";
  const at = text.lastIndexOf(separator);
  if (at < 1 || !text.slice(at + separator.length).trim()) return undefined;
  return text.slice(0, at).trim() || undefined;
}

/** Parses one screen. */
export function parseScreen(screen: ScreenSnapshot): ScreenState {
  const lines = screenLines(screen);
  const found = findDialog(lines);
  if (found) return { dialog: found.dialog, input: { ready: false }, ...(found.blocker ? { blocker: found.blocker } : {}) };
  if (lines.some((line) => APPROVAL_FOOTER.test(line.text))) return { input: { ready: false } };
  const input = findInput(lines);
  if (!input) return { input: { ready: false } };
  // Loading a thread to resume or fork: the input box is drawn but not ready yet.
  if (lines.some((l) => /^\s*(Resuming|Forking) session…/.test(l.text))) return { input: { ...input.box, ready: false }, busy: true };
  const seen = observe(lines, input.status);
  // The startup draft takes image paths literally. Keep the queue blocked even if OSC reports idle.
  if (input.status === undefined && hasLoadingBanner(lines, input.top)) return { ...seen, input: { ...input.box, ready: false }, blocker: { kind: "loading", text: "loading" } };
  const title = threadTitle(screen.title);
  const plan = planModeShown(screen.lines);
  const mode = permissionsShown(screen.lines);
  // The weekly limit banner sits immediately above the composer, below the last response.
  // Any other message after a /stop acknowledgement still makes that acknowledgement stale.
  const last = lastIndex(lines, (line, i) => i < input.top && !!line.text.trim() && !/^ +⚠ weekly limit: \d{1,3}% left · \/status\s*$/.test(line.text));
  const stopping = lines[last]?.text.trim() === `• ${STOPPING_TERMINALS}`;
  const observed = {
    ...seen.observed,
    ...(stopping && { activity: STOPPING_TERMINALS }),
    ...(title ? { title } : {}),
    ...(mode ? { mode } : {}),
    ...(plan === undefined ? {} : { settings: { collaboration: plan ? "plan" : "default" } }),
  };
  const queue = nativeQueue(screen.lines, input.top, input.box?.clipped === true);
  return { ...(queue ? { queue } : {}), input: input.box, ...(Object.keys(observed).length > 0 ? { observed } : {}), busy: seen.busy };
}

/** Codex's screen rules. */
export const screen: ScreenSource = {
  waitForPrompt: true,
  rules: SCREEN_RULES,
  parser: (): ScreenParser => ({ parse: parseScreen }),
};

// ------------------------------------------------------------------ views the step machines read

/** A picker (`/model`, its reasoning levels, `/permissions`): its title, its rows with the selected one, and what Enter applies to. */
export interface Picker {
  readonly title: string;
  readonly rows: readonly { readonly label: string; readonly current: boolean; readonly default: boolean; readonly selected: boolean }[];
  /** Enter navigates a menu, sets a default, applies a level or explicitly limits it to this session. */
  readonly enter: "select" | "default" | "apply" | "session";
  /** Only a key explicitly advertised as session-only may confirm a reasoning level. */
  readonly sessionKey?: "s" | "enter";
}

/** The picker on screen, if one is open: the line before its first numbered row is its title, a footer ends it. */
export function pickerOf(screen: ScreenSnapshot | undefined): Picker | undefined {
  if (!screen) return undefined;
  const lines = screenLines(screen);
  const footer = lastIndex(lines, (l) => /enter (select|default|apply|session)\b.*esc back/.test(l.text));
  if (footer < 0) return undefined;
  const hint = lines[footer]!.text.trim();
  const enter = /enter (select|default|apply|session)\b/.exec(hint)![1] as Picker["enter"];
  const sessionKey = /^enter session · esc back$/.test(hint) ? "enter" : /^enter (default|apply) · s session · esc back$/.test(hint) ? "s" : undefined;
  const titleAt = lastIndex(lines, (l, i) => i < footer && /^\s{2,}(Select |Update Model Permissions|Advanced Reasoning|Enable full access\?)/.test(l.text));
  if (titleAt < 0) return undefined;
  const title = lines[titleAt]!.text.trim();
  const overlayInset = title === "Enable full access?" ? lines[titleAt]!.text.search(/\S/) - 2 : 0;
  const rows = numberedRows(
    STYLE,
    // A centered overlay may leave columns of the transcript to its left.
    // Only recover numbered rows at the overlay's known indentation or an explicit cursor marker.
    lines.map(({ text }) => {
      const overlay = text.slice(overlayInset);
      if (overlayInset > 0 && NUMBERED.test(overlay)) return `${" ".repeat(overlayInset)}${overlay}`;
      return text.replace(/^.{0,12}?(?=›\s*\d+\.\s)/u, (prefix) => " ".repeat(prefix.length));
    }),
    titleAt + 1,
    footer,
  ).map((r) => {
    const current = /\(current\)/.test(r.label);
    const isDefault = /\(default\)/.test(r.label);
    const label = r.label.replace(/\s*\((current|default)\)/g, "").trim();
    return { label, current, default: isDefault, selected: r.selected };
  });
  if (rows.filter((row) => row.selected).length !== 1) return undefined;
  // The title is painted before the previous picker disappears. Don't move in an
  // unrelated menu or press Enter until the native confirmation rows are both present.
  if (title === "Enable full access?" && (rows.length !== 2 || rows[0]?.label !== "Yes, continue anyway" || rows[1]?.label !== "Cancel")) return undefined;
  return { title, rows, enter, ...(sessionKey ? { sessionKey } : {}) };
}

/** The transcript view a double Esc opens: the selected prompt (inverse video), as shown. */
export function rewindSelection(screen: ScreenSnapshot | undefined): { selected?: string } | undefined {
  if (!screen?.lines.some((l) => /Browsing transcript/.test(l))) return undefined;
  const lines = screenLines(screen);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!/^[›»]\s/.test(line.text) || !styled(line, 2, "inverse")) continue;
    // A long prompt wraps: its lines are inverse too.
    let text = line.text.replace(/^[›»]\s/, "");
    for (let k = i + 1; k < lines.length && /^ {2}\S/.test(lines[k]!.text) && styled(lines[k]!, 2, "inverse"); k++) text += ` ${lines[k]!.text.trim()}`;
    return { selected: text.replace(/\s+/g, " ").trim() };
  }
  return {};
}

/** Whether the screen says the conversation went back (after a rewind). */
export const rewound = (screen: ScreenSnapshot | undefined): boolean => (screen?.lines ?? []).some((l) => /Conversation reverted to this point/.test(l));

/** Native acknowledgement of the bulk command. */
export const STOPPING_TERMINALS = "Stopping all background terminals.";

function nativeQueue(lines: readonly string[], top: number, tall: boolean): ScreenState["queue"] {
  const rows: string[] = [];
  const steering: string[] = [];
  const hint = lines
    .slice(top + 1)
    .map((l) => /^\s*(\S+) to queue message\b/i.exec(l)?.[1])
    .find(Boolean);
  let group: string[] | undefined;
  let edit: string | undefined;
  for (const line of lines.slice(0, top)) {
    if (/^• Queued follow-up inputs\s*$/.test(line)) {
      group = rows;
      continue;
    }
    if (/^• Messages to be submitted after next tool call/.test(line)) {
      group = steering;
      continue;
    }
    if (!group) continue;
    const key = /^\s+(\S+) edit last queued message\s*$/.exec(line)?.[1];
    if (key) {
      edit = queueShortcut(key, "shift+left");
      group = undefined;
    } else if (/^\s*↳ /.test(line)) group.push(line.replace(/^\s*↳ /, "").trimEnd());
    else if (/^ {4}\S/.test(line) && group.length) group[group.length - 1] += "\n" + line.slice(4).trimEnd();
    else if (line.trim()) group = undefined;
  }
  // The edit key is the last line of the queue. Without it the rows do not all fit above the composer.
  const clipped = !edit && (rows.length > 0 || tall);
  if (!rows.length && !steering.length && !clipped && (!hint || hint === "tab")) return;
  if (clipped && rows.length && !rows.at(-1)!.endsWith("…")) rows.push(`${rows.pop()}…`);
  return { rows, ...(clipped ? { clipped: true as const } : {}), ...(steering.length ? { steering } : {}), ...(edit ? { edit } : {}), ...(hint ? { submit: queueShortcut(hint, "tab") } : {}) };
}
