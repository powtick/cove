/**
 * agy's screen, as far as the bridge cares: the dialog waiting for an
 * answer (found by its text, never by its position), the input box, the
 * status line under it, and the screens in the way of input (folder trust,
 * the history picker, the login selector and first-run onboarding).
 *
 * agy has no permission hook: the screen (with OSC 7501 `blocked`) is how
 * a permission request shows, with its options. Its other dialogs: a
 * question of `ask_question`, the plan review panel (`/artifact`), folder
 * trust, the color scheme and the terms page of a new home. The status line
 * is the only place that shows the agent mode, and with the record the
 * model. Rules are versioned: a rule that changes gets a new number, written
 * into `screen` record labels.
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
  type ScreenObservation,
  type ScreenParser,
  type ScreenRow,
  type ScreenSource,
  type ScreenState,
  wrappedDraft,
} from "@agent-bridge/adapter";
import type { Question } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";

import { EFFORT_LEVELS, MODES, modelOfLabel } from "./records.js";

/** Version of the screen rules. */
export const SCREEN_RULES = "3";

/** agy's dialogs: `>` marks the selected row, a number chooses it; a dialog is told apart by its title too. */
const STYLE: DialogStyle = { version: SCREEN_RULES, marker: ">", numberKeys: true, identity: { title: true } };
/** A numbered option row: `> 1. Yes, run command`, `  2. Blue`. */
const NUMBERED = numberedRow(STYLE);

/** A plain option row of a list without numbers: `> Yes, I trust this folder`, `  No, exit`. */
const PLAIN = /^(\s*)(>\s+)?(\S.*\S|\S)\s*$/;
/** A line of the full-width rules that frame the input box. */
const RULE = /^─{20,}$/;
/** The spinner of a working agent: `⣷  Generating...`, `⣽  Running command... 9s`. */
const SPINNER = /^[⠁-⣿]\s+\S/u;

/** What choosing a permission option means. */
export function permissionKind(label: string): Pick<DialogOption, "kind" | "persists"> {
  const l = label.toLowerCase();
  if (/^(no|deny|reject|cancel|don't)\b/.test(l)) return { kind: "deny" };
  if (/persist to settings|always allow for\b|don't ask again/.test(l)) return { kind: "allow_always", persists: true };
  if (/in this conversation|for this conversation|this session/.test(l)) return { kind: "allow_session" };
  if (/^(yes|allow|run|ok)\b/.test(l)) return { kind: "allow_once" };
  return { kind: "other" };
}

type Found = { dialog: Dialog; blocker?: ScreenState["blocker"] };

/** The footer a dialog ends with. */
const DIALOG_FOOTER = /↑\/↓ [Nn]avigate|esc to cancel|esc [Ss]kip|enter [Cc]onfirm/;

/** Finds the dialog on a screen, if one is there. */
function findDialog(texts: readonly string[]): Found | undefined {
  const find = (re: RegExp) => texts.findIndex((t) => re.test(t));

  // Folder trust: a full screen in the way, its options without numbers; the selection moves with the arrows, Enter answers.
  const trust = find(/^\s*Do you trust the contents of this project\?/);
  if (trust >= 0) {
    const end = texts.findIndex((t, i) => i > trust && /enter [Cc]onfirm/.test(t));
    if (end > 0) {
      const rows = rowsWithoutNumbers(texts, trust + 1, end).filter((r) => /^(yes|no)\b/i.test(r.label));
      if (rows.length > 0) {
        const options: DialogOption[] = rows.map((r) => ({
          id: optionId(r.label),
          label: r.label,
          keys: rowKeys(STYLE, rows, r),
          ...(/^yes\b/i.test(r.label) ? { kind: "allow_always" as const, persists: true } : { kind: "cancel" as const }),
        }));
        const prompt = "Do you trust the contents of this project?";
        return { dialog: dialogOf(STYLE, "trust", "dialog", prompt, rows, options, { title: "Trust this folder?" }), blocker: { kind: "trust", text: prompt } };
      }
    }
  }

  // First run in a new home: the color scheme, then the terms page (its box to share interaction data is checked by default).
  const scheme = find(/^\s*Choose your color scheme:/);
  if (scheme >= 0) {
    const rows = rowsWithoutNumbers(
      texts.map((t) => t.slice(0, 32)),
      scheme + 1,
      texts.findIndex((t, i) => i > scheme && /\[Next\]/.test(t)),
    );
    if (rows.length > 0) {
      const options: DialogOption[] = rows.map((r) => ({ id: optionId(r.label), label: r.label, keys: rowKeys(STYLE, rows, r), kind: "other" }));
      return {
        dialog: dialogOf(STYLE, "color_scheme", "dialog", "Choose your color scheme", rows, options, { title: "Welcome to Antigravity CLI" }),
        blocker: { kind: "onboarding", text: "Choose your color scheme" },
      };
    }
  }
  const terms = find(/^\s*Terms of Service & Data Use\s*$/);
  if (terms >= 0) {
    const box = texts.findIndex((t, i) => i > terms && /\[[x ]\] Yes, I agree/.test(t));
    if (box > 0) {
      const checked = /\[x\]/.test(texts[box]!);
      const onBox = /^\s*>\s*\[/.test(texts[box]!);
      // Never opts in: the box is cleared first (Enter toggles it), then Down to the buttons, Right to Done, Enter.
      const keys = [...(checked ? (onBox ? ["enter"] : ["up", "enter"]) : []), "down", "right", "enter"];
      const label = "Accept the terms without sharing interaction data";
      const options: DialogOption[] = [{ id: optionId(label), label, keys, kind: "allow_once" }];
      return {
        dialog: dialogOf(STYLE, "terms", "dialog", "Terms of Service & Data Use", [], options, { title: "Terms of Service & Data Use" }),
        blocker: { kind: "onboarding", text: "Terms of Service & Data Use" },
      };
    }
  }

  // The plan review panel (`/artifact`): one row per artifact, `y` approves and `n` rejects the selected one.
  const review = find(/^Action required\b/);
  if (review >= 0 && find(/y\/n [Aa]pprove\/reject/) > review) {
    const row = texts.slice(review + 1).find((t) => /^[›>]\s/.test(t)) ?? texts[review + 1] ?? "";
    const file = /(?:new|updated|modified)?\s*([^\s[\]]+\.md)\b/.exec(row)?.[1] ?? "the plan";
    const options: DialogOption[] = [
      { id: "approve", label: "Approve", keys: ["y"], kind: "allow_once" },
      { id: "reject", label: "Reject", keys: ["n"], kind: "deny" },
    ];
    return { dialog: dialogOf(STYLE, "plan_review", "plan_approval", `Review ${file}`, [], options, { title: "Approve the plan?" }) };
  }

  // A question of `ask_question`: `Question 1/2: <text>`, numbered options, the last one `Write-in...`.
  const question = find(/^\s*Question (\d+)\/(\d+):/);
  if (question >= 0) {
    const end = texts.findIndex((t, i) => i > question && DIALOG_FOOTER.test(t));
    if (end > 0) {
      const rows = numberedRows(STYLE, texts, question + 1, end);
      if (rows.length > 0) {
        const head = /^\s*Question (\d+)\/(\d+):\s*(.*)$/.exec(texts[question]!)!;
        const firstRow = texts.findIndex((t, i) => i > question && NUMBERED.test(t));
        const text = [head[3]!, ...texts.slice(question + 1, firstRow).map((t) => t.trim())].filter((t) => t !== "").join(" ");
        const writeIn = (r: ScreenRow) => /^Write-in\b/i.test(r.label);
        const multi = rows.some((r) => /^\[[ x✓]\]/.test(r.label));
        const choices = rows.filter((r) => !writeIn(r) && !/^(Submit|Done)\b/i.test(r.label));
        const bare = (r: ScreenRow) => r.label.replace(/^\[[ x✓]\]\s*/, "");
        const options: DialogOption[] = rows.map((r) => ({ id: optionId(bare(r)), label: bare(r), keys: rowKeys(STYLE, rows, r), kind: "other" }));
        const q: Question = {
          id: `q${head[1]}`,
          text,
          mode: multi ? "multi" : "single",
          options: choices.map((r) => ({ id: optionId(bare(r)), label: bare(r) })),
          allow_other: rows.some(writeIn),
        };
        return { dialog: dialogOf(STYLE, "question", "question", text, rows, options, { title: `Question ${head[1]}/${head[2]}`, questions: [q] }) };
      }
    }
  }

  // The parent shows a banner and a separate blocked row. The row supplies
  // a role only when type, requested tool and any role in the banner agree.
  const banner = texts.map((line) => /^\s*┃ ([^:\s]+)(?:: (.+?))? needs approval for (\S+)\s*$/.exec(line)).find(Boolean);
  if (banner && texts.some((line) => line.includes("ctrl+k approve · alt+j manage"))) {
    const blocked = texts.flatMap((line) => {
      const m = /^\s*● (Agent\(([^:()]+): ([^()]+)\)) · .*?\s+Blocked · (\S+) ·/.exec(line);
      return m && m[2] === banner[1] && (banner[2] === undefined || m[3] === banner[2]) && m[4] === banner[3] ? [m[1]!] : [];
    });
    if (!blocked.length) return;
    const title = blocked.length === 1 ? blocked[0]! : "Sub-agent";
    const prompt = banner[0].replace("┃", "").trim();
    return { dialog: dialogOf(STYLE, "child_permission", "permission", prompt, [], [], { title }) };
  }

  // A permission request: `Requesting permission for:` … `Run this command?` (`Allow access to this file?`, …) and numbered options.
  const ask = find(/^\s*Requesting permission for:\s*$/);
  if (ask >= 0) {
    const end = texts.findIndex((t, i) => i > ask && DIALOG_FOOTER.test(t));
    if (end > 0) {
      const rows = numberedRows(STYLE, texts, ask + 1, end);
      if (rows.length > 0) {
        const firstRow = texts.findIndex((t, i) => i > ask && NUMBERED.test(t));
        const promptAt = lastIndex(texts, (t, i) => i > ask && i < firstRow && /\?\s*$/.test(t));
        const subject = texts
          .slice(ask + 1, promptAt < 0 ? firstRow : promptAt)
          .map((t) => t.trim())
          .filter((t) => t !== "" && !/^Reason:/.test(t))
          .join(" ");
        const prompt = promptAt < 0 ? "Allow this?" : texts[promptAt]!.trim();
        // The title line above the rule over the dialog: `Command`, `File access`, `Create file`, …
        const ruleAt = lastIndex(texts, (t, i) => i < ask && RULE.test(t));
        const heading = ruleAt > 0 ? texts[ruleAt - 1]!.trim() : "";
        const options: DialogOption[] = rows.map((r) => ({ id: optionId(r.label), label: r.label, keys: rowKeys(STYLE, rows, r), ...permissionKind(r.label) }));
        const title = /^Run this command\?/.test(prompt) && subject !== "" ? `Run ${subject}?` : subject !== "" ? `${heading || "Allow"}: ${subject}` : prompt;
        return { dialog: dialogOf(STYLE, "permission", "permission", prompt, rows, options, { title }) };
      }
    }
  }
  return undefined;
}

/** Option rows without numbers (`> Yes, I trust this folder`, `  No, exit`) between two lines. */
function rowsWithoutNumbers(texts: readonly string[], from: number, to: number): ScreenRow[] {
  const rows: ScreenRow[] = [];
  for (let i = from; i < to && i >= 0; i++) {
    const t = texts[i]!;
    if (!/^\s{2}\S|^\s*>\s+\S/.test(t)) continue;
    const m = PLAIN.exec(t);
    if (!m) continue;
    rows.push({ label: m[3]!.trim(), selected: m[2] !== undefined, index: rows.length });
  }
  return rows;
}

/** What agy shows in an empty input box: the mode's hint. */
const PLACEHOLDER = /^(Accept-edits|Auto|Plan) mode: .*\(shift\+tab to cycle\)$/;

/** Agent modes the status line names (the default mode shows none). */
const NAMED_MODES: readonly string[] = MODES.filter((mode) => mode !== "default");
const EFFORTS: readonly string[] = EFFORT_LEVELS;

/**
 * Where the input box is: between two full-width rules, its first line
 * starting with `>`; a panel of background tasks may follow under a rule of
 * its own. The status line is the line under the last rule.
 */
function findInput(texts: readonly string[], cols: number): { box: NonNullable<ScreenState["input"]>; media: number; hidden: number; status?: number } | undefined {
  const full = (t: string) => RULE.test(t) && [...t].length >= Math.min(cols, 100) - 1;
  const rules = texts.flatMap((t, i) => (full(t) ? [i] : []));
  if (rules.length < 2) return undefined;
  for (let k = rules.length - 1; k >= 1; k--) {
    const top = rules[k - 1]!;
    const bottom = rules[k]!;
    const first = texts[top + 1] ?? "";
    if (bottom - top < 2 || !/^>(\s|$)/.test(first)) continue;
    const rest = texts.slice(top + 2, bottom).map((t) => t.replace(/^ {2}/, ""));
    let text = [first.replace(/^>\s?/, ""), ...rest].join("\n").replace(/\s+$/u, "");
    const clipped = /^↑ (\d+) more lines?\s*\n/.exec(text);
    if (clipped) text = text.slice(text.indexOf("\n") + 1);
    if (PLACEHOLDER.test(text)) text = "";
    const last = rules.at(-1)!;
    const expanded = /ctrl\+o to collapse/i.test(texts[top - 1] ?? "");
    const marker = expanded ? /📎 (\d+) Media\(s\) attached/ : /📎 (\d+) media(?:\(s\))? attached/i;
    let media = 0;
    for (let i = top - 1; i >= (expanded ? 0 : Math.max(0, top - 2)); i--) {
      const count = marker.exec(texts[i]!);
      if (count) {
        media = Number(count[1]);
        break;
      }
    }
    return {
      media,
      hidden: Number(clipped?.[1] ?? 0),
      box: { ready: true, ...(clipped && { clipped: true as const }), empty: !media && text.trim() === "", ...(text.trim() === "" ? {} : { text: text.replace(/^\s+/, "") }) },
      ...(last + 1 < texts.length ? { status: last + 1 } : {}),
    };
  }
  return undefined;
}

/** Count only attachments on the current composer, excluding earlier messages. */
export function attachedMedia(screen: ScreenSnapshot | undefined): number {
  return screen ? (findInput(screen.lines, screen.cols)?.media ?? 0) : 0;
}

/** Preserve literal image markers and spaces within a row. A scrolled box
 * must account for all rows, including the count above the visible suffix. */
export function matchesDraft(screen: ScreenSnapshot, expected: string): boolean {
  const draft = findInput(screen.lines, screen.cols);
  if (!draft?.box.text) return false;
  const visible = draft.box.text;
  const rows = wrappedDraft(expected, screen.cols - 2);
  if (draft.box.clipped && (!draft.hidden || draft.hidden + visible.split("\n").length !== rows.length)) return false;
  if (
    rows
      .slice(draft.hidden)
      .map((line) => line.trimEnd())
      .join("\n") === visible
  )
    return true;
  // agy can break a CJK run at a character boundary before the right edge.
  return (
    !draft.box.clipped &&
    visible.replace(/(?<=[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}])\n(?=[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}])/gu, "") === expected
  );
}

/** What the status line and the header show: the model, the effort, the agent mode, agy's version, background tasks. */
function observe(texts: readonly string[], status: number | undefined): ScreenObservation | undefined {
  const observed: { -readonly [K in keyof ScreenObservation]: ScreenObservation[K] } = {};
  const version = texts.map((t) => /Antigravity CLI (\d+\.\d+\.\d+\S*)/.exec(t)?.[1]).find((v) => v !== undefined);
  if (version) observed.version = version;
  // A hint on the left (`? for shortcuts`, `esc to cancel`, …); `[mode · ]<model> · <effort>` on the right, set apart by spaces
  // (before the first message only a mode other than the default one, and nothing in the default one).
  // The status line is the last line drawn: a view under the input box (rewind, `/usage`) is no status line.
  const line = status === undefined || texts.slice(status + 1).some((t) => t.trim() !== "") ? undefined : texts[status];
  if (line !== undefined && line.trim() !== "") {
    const split = /^(\S.*?)?\s{2,}(\S.*)$/.exec(line);
    const left = split ? split[1] : /^\S/.test(line) ? line.trim() : undefined;
    const right = (split ? split[2]! : /^\s/.test(line) ? line.trim() : "").replace(/ · \d+ task\(s\) · \/tasks\s*$/, "").replace(/^\d+ task\(s\) · \/tasks$/, "");
    if (left !== undefined && right === "") observed.mode = "default";
    if (right !== "") {
      const parts = right.split(" · ");
      const named = NAMED_MODES.includes(parts[0]!) ? parts.shift() : undefined;
      if (parts.length === 2 && EFFORTS.includes(parts[1]!)) {
        const model = modelOfLabel(parts[0]!, parts[1]);
        if (model) observed.model = model;
        observed.effort = parts[1]!;
        observed.mode = named ?? "default";
      } else if (named && parts.length === 0) observed.mode = named;
    }
  }
  const tasks = texts.map((t) => /(\d+) task\(s\) · \/tasks/.exec(t)?.[1]).find((v) => v !== undefined);
  if (tasks !== undefined) observed.background_count = Number(tasks);
  return Object.keys(observed).length > 0 ? observed : undefined;
}

/** Parses one screen. */
export function parseScreen(screen: ScreenSnapshot): ScreenState {
  const texts = screen.lines;
  const found = findDialog(texts);
  const busy = texts.some((t) => SPINNER.test(t));
  if (found) {
    const observed = observe(texts, undefined);
    return { dialog: found.dialog, input: { ready: false }, ...(found.blocker ? { blocker: found.blocker } : {}), ...(observed ? { observed } : {}), busy };
  }
  // A view over the input box (rewind, `/model`, `/usage`): the box is drawn but takes no text.
  const view = texts.some((t) => /^(Rewind Conversation\b|Switch Model$|Keyboard: .*esc (cancel|go back|close))/i.test(t) || /esc [Cc]lose$/.test(t));
  const input = findInput(texts, screen.cols);
  if (!input) {
    const signIn = "Sign in required";
    // Automatic sign-in shows the same welcome text and auth OSC, but no choice of login method.
    const selector = texts.some((line) => line.trim() === "Select login method:") && texts.some((line) => line.includes("You are currently not signed in."));
    if (!busy && (selector || texts.some((line) => line.trim() === signIn))) {
      return { dialog: dialogOf(STYLE, "auth", "auth", signIn, [], []), blocker: { kind: "auth", text: signIn }, input: { ready: false } };
    }
    const observed = observe(texts, undefined);
    return { input: { ready: false }, ...(observed ? { observed } : {}), ...(busy ? { busy } : {}) };
  }
  const observed = observe(texts, input.status);
  // The history picker leaves the composer on screen. Pasting here searches
  // conversations, even while the list is still loading. Ignore transcript text.
  const footer = input.status === undefined ? [] : texts.slice(input.status);
  const loading = footer.find((line) => /^Loading conversations(?:\.\.\.|…)$/u.test(line.trim()));
  if (loading || (footer.some((line) => line.trim() === "Conversations") && footer.some((line) => /^Keyboard: .*esc Go back/i.test(line)))) {
    return { input: { ...input.box, ready: false }, blocker: { kind: loading ? "loading" : "history", text: loading?.trim() ?? "Conversations" }, ...(observed ? { observed } : {}), busy };
  }
  const queue = nativeQueue(texts);
  return { ...(queue ? { queue } : {}), input: view ? { ...input.box, ready: false } : input.box, ...(observed ? { observed } : {}), busy };
}

/** agy's screen rules. */
export const screen: ScreenSource = {
  waitForPrompt: true,
  rules: SCREEN_RULES,
  parser: (): ScreenParser => ({ parse: parseScreen }),
};

// ------------------------------------------------------------------ views the step machines read

/** The rewind view (Esc Esc on an empty input box): its prompts, oldest first, and which row is selected (`(current)` is the last row). */
export function rewindView(screen: ScreenSnapshot | undefined): { prompts: string[]; selected: number } | undefined {
  if (!screen) return undefined;
  const texts = screen.lines;
  const head = texts.findIndex((t) => /^Rewind Conversation\b/.test(t));
  if (head < 0) return undefined;
  const end = texts.findIndex((t, i) => i > head && /^Keyboard: /.test(t));
  const prompts: string[] = [];
  let selected = -1;
  for (let i = head + 1; i < (end < 0 ? texts.length : end); i++) {
    const t = texts[i]!;
    if (/^Workspace and artifact files/.test(t) || t.trim() === "" || /^\s{4}\(/.test(t)) continue;
    const m = /^(>|\s)\s(.*\S)\s*$/.exec(t);
    if (!m) continue;
    if (m[2] === "(current)") {
      if (m[1] === ">") selected = prompts.length;
      continue;
    }
    // A prompt that wraps continues on lines indented under it.
    if (/^\s{4}\S/.test(t) && prompts.length > 0 && !/^\s{4}\(/.test(t)) {
      prompts[prompts.length - 1] += ` ${t.trim()}`;
      continue;
    }
    if (m[1] === ">") selected = prompts.length;
    prompts.push(m[2]!);
  }
  return { prompts, selected };
}

/** Whether a fork happened, and the conversation it was forked from (`To go back, use: /resume <id>`). */
export function forkedFrom(screen: ScreenSnapshot | undefined): string | undefined {
  const texts = screen?.lines ?? [];
  const at = lastIndex(texts, (t) => /Forked conversation\./.test(t));
  if (at < 0) return undefined;
  return texts
    .slice(at, at + 3)
    .map((t) => /To go back, use: \/resume (\S+)/.exec(t)?.[1])
    .find((v) => v !== undefined);
}

/** Whether the screen says the turn was interrupted. */
export const interrupted = (screen: ScreenSnapshot | undefined): boolean => (screen?.lines ?? []).some((t) => /Interrupted · What should/.test(t));

function nativeQueue(lines: readonly string[]): ScreenState["queue"] {
  const end = lastIndex(lines, (l) => /\(\S+ to send immediately\)\s*$|^\s*⎿\s+Sending to agent\.\.\./i.test(l));
  if (end < 0) return;
  const hint = / \((\S+) to send immediately\)\s*$/i.exec(lines[end]!);
  const rows: string[] = [];
  for (let i = hint ? end : end - 1; i >= 0 && /^▸ /.test(lines[i]!); i--)
    rows.unshift(
      lines[i]!.slice(2)
        .replace(/ \(\S+ to send immediately\)\s*$/i, "")
        .trimEnd()
        .replace(/\.\.\.$/, "…"),
    );
  if (rows.length) return hint ? { rows, edit: "up", promote: [queueShortcut(hint[1]!, "alt+m")] } : { rows: [], steering: rows };
}
