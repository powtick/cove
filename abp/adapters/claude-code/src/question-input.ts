/** AskUserQuestion on screen. Only the current tab is visible. */
import {
  type Action,
  dialogStillShown,
  flat,
  type InputContext,
  type InputStrategy,
  menuKey,
  optionId,
  refuse,
  type ScreenLine,
  type Step,
  screenLines,
  strategy,
  toPresses,
} from "@agent-bridge/adapter";
import type { Answer, Interaction, Question } from "@agent-bridge/protocol";

import { questionPicker } from "./screen.js";

type Picker = NonNullable<ReturnType<typeof questionPicker>>;
const abort = (reason: string, message: string): Step => ({ type: "abort", abort: { reason, message } });
const gone = () => abort("dialog_gone", "the screen no longer shows the requested question and choices");
const keys = (key: string): Action => ({ type: "keys", keys: toPresses([key]) });

/** Only the Ask bar identifies the active question. The checkbox bar is safe for a single question. */
function tabsMatch(line: ScreenLine, questions: Question[], active: string): boolean {
  if (!/^\s*(?:←|Ask\s{2,})/.test(line.text)) return false;
  const names = questions.map((q) => q.header?.replace(/^[☐☒]\s*/, ""));
  if (names.some((name) => !name) || new Set(names).size !== names.length) return false;
  const clean = (s: string) => flat(s.replace(/ \(answered\)|[☐☒✔✓]/g, ""));
  const expected = flat(`${names.join(" ")} Submit`);
  if (/^\s*←/.test(line.text)) return questions.length === 1 && clean(line.text.replace(/[←→]/g, "")) === expected;
  const tab = line.styles.find((s) => s.inverse);
  return !!tab && clean(line.text) === `Ask ${expected}` && clean([...line.text].slice(tab.start, tab.start + tab.length).join("")) === active;
}

/** Check all wrapped lines. A line break may split a word or stand for a space. */
function sameText(lines: readonly string[], text: string): boolean {
  let rest = flat(text);
  for (const line of lines) {
    const part = flat(line);
    if (!rest.startsWith(part)) return false;
    rest = rest.slice(part.length).trimStart();
  }
  return rest === "";
}

/** Match the complete visible choice set by label. Never use a card index as a key. */
function matches(picker: Picker, lines: string[], q: Question, editing?: string): boolean {
  const { footer, writeIns, promptLines } = picker;
  // A long write-in wraps, and a wrapped line may itself look like a numbered row.
  const options = editing ? picker.options.slice(0, Number(editing)) : picker.options;
  const offered = q.options ?? [];
  if (!offered.length || writeIns.length > 1 || lines.slice(footer + 1).some((line) => line.trim())) return false;
  if (q.mode !== picker.dialog.questions?.[0]?.mode) return false;
  if (options.some((row, i) => row.number !== String(i + 1) || row.number.length !== 1)) return false;
  const choices = options.filter((row) => row.number !== editing && !writeIns.includes(row) && row.label !== "Chat about this");
  if (choices.length !== offered.length || new Set(choices.map((row) => optionId(row.label))).size !== offered.length) return false;
  if (!choices.every((row) => (row.checked !== undefined) === (q.mode === "multi") && offered.some((o) => o.id === optionId(row.label) && o.label === row.label))) return false;
  return sameText(promptLines, q.text);
}

/** A question's tab name, as the Ask bar shows it. */
const tabName = (q: Question): string => q.header?.replace(/^[☐☒]\s*/, "") ?? "";

/** Whether the Ask bar marks the question's tab answered (`Pet ✔`). */
function answeredTab(line: ScreenLine, q: Question): boolean {
  const name = tabName(q);
  return !!name && ` ${flat(line.text)} `.includes(` ${flat(name)} ✔ `);
}

/**
 * Check the summary on the Submit tab before submitting. 2.1.348 and later
 * show one row per question, `Color: Red`, and `Not answered` for a skipped
 * one; earlier versions show the question, then `→ Red`, and are submitted
 * only with every question answered. Some versions show no picker footer here.
 */
function reviewKey(lines: ScreenLine[], questions: Question[], answers: readonly Answer[]): string | undefined {
  const start = lines.findIndex((l) => tabsMatch(l, questions, "Submit"));
  if (start < 0) return;
  const rows = lines
    .slice(start + 1)
    .map((l) => flat(l.text))
    .filter(Boolean);
  const button = rows.findIndex((row) => row.startsWith("❯ "));
  const submit = /^❯ ([1-9])\. Submit answers$/.exec(rows[button] ?? "")?.[1];
  const cancel = /^([1-9])\. Cancel$/.exec(rows[button + 1] ?? "")?.[1];
  if (!submit || !cancel || submit === cancel || rows.slice(button + 2).some((row) => !/esc to cancel$/i.test(row))) return;
  const value = (q: Question): string | undefined => {
    const a = answers.find((answer) => answer.question === q.id);
    if (!a) return;
    return (
      a.text ||
      q
        .options!.filter((o) => a.options?.includes(o.id))
        .map((o) => o.label)
        .join(", ")
    );
  };
  const summary = rows.slice(0, button);
  if (summary.length === questions.length && questions.every((q, i) => summary[i] === flat(`${tabName(q)}: ${value(q) ?? "Not answered"}`))) return submit;
  let at = 0;
  for (const q of questions) {
    const answer = value(q);
    const prompt = rows.findIndex((row, i) => i >= at && row.replace(/^[●•] /, "") === flat(q.text));
    if (answer === undefined || prompt < 0 || prompt + 1 >= button || rows[prompt + 1]?.replace(/^→ /, "") !== flat(answer)) return;
    at = prompt + 2;
  }
  return submit;
}

/** Dismiss the entire set from its current tab, without navigating or entering any answers. */
export function declineQuestions(ctx: InputContext, interaction: Interaction): InputStrategy {
  return usePicker(ctx, interaction, null);
}

/**
 * Answers on the picker, tab by tab. With several questions a question
 * without an answer is skipped with →, as at the terminal, and the Submit
 * tab lists it as `Not answered`.
 */
export function answerQuestions(ctx: InputContext, interaction: Interaction, answers: readonly Answer[]): InputStrategy {
  const questions = interaction.questions ?? [];
  if (!questions.length || !answers.length) return refuse("unexpected", "the screen needs an answer for at least one question");
  if (new Set(answers.map((a) => a.question)).size !== answers.length || answers.some((a) => !questions.some((q) => q.id === a.question))) {
    return refuse("unexpected", "each answer names another question of the set");
  }
  for (const q of questions) {
    const answer = answers.find((a) => a.question === q.id);
    if (!answer) continue;
    const chosen = answer.options ?? [];
    if (!q.text || !q.options?.length || (q.mode !== "single" && q.mode !== "multi") || q.secret) return refuse("unexpected", "answer this question at the terminal");
    if (answer.text) {
      if (q.mode !== "single" || chosen.length || !q.allow_other) return refuse("unexpected", "the screen takes write-in text only as a single choice");
      if (answer.text.trim() !== answer.text || /[\x00-\x1f\x7f-\x9f]/.test(answer.text)) return refuse("unexpected", "the write-in field takes one line of plain text");
    } else if (!chosen.length || new Set(chosen).size !== chosen.length || (q.mode === "single" && chosen.length !== 1) || chosen.some((id) => !q.options!.some((o) => o.id === id))) {
      return refuse("unexpected", "choose from the options of this question");
    }
  }
  return usePicker(ctx, interaction, answers);
}

/** Both actions must identify the same live question before the first key. */
function usePicker(ctx: InputContext, interaction: Interaction, answers: readonly Answer[] | null): InputStrategy {
  const questions = interaction.questions ?? [];
  const prompts = new Set(questions.map((q) => flat(q.text)));
  if (!questions.length || prompts.size !== questions.length) return refuse(answers ? "unexpected" : "dialog_gone", "the picker needs distinct questions");
  if (ctx.interactions.some((i) => i.kind === "question" && i.id !== interaction.id && i.questions?.some((other) => prompts.has(flat(other.text))))) {
    return refuse(answers ? "unexpected" : "dialog_gone", "more than one interaction asks the same question");
  }

  // A user may have navigated to a later tab before asking the client to answer.
  // Start at the first, following the visible tab bar back one step at a time.
  let started = false;
  let index = 0;
  let field: string | undefined;
  let pasted = false;
  let submitted = false;
  let previous: string | undefined;
  const visited = new Set<string>();
  let deadline: number | undefined;
  return strategy((obs) => {
    if (obs.cancelled) return abort("cancelled", "the answer was cancelled");
    if (obs.timed_out || (deadline !== undefined && obs.now_ms >= deadline)) return abort("timed_out", "the question did not advance");
    if (!obs.screen || !obs.screen_state || obs.screen_state.blocker) return gone();
    const lines = screenLines(obs.screen);
    const wait = (): Step => ({ type: "wait", condition: { type: "screenChanged" }, timeout_ms: deadline! - obs.now_ms });
    const write = (action: Action): Step => {
      previous = obs.screen_state?.dialog?.id;
      deadline = obs.now_ms + 5000;
      return { type: "do", actions: [action] };
    };
    // Repainting the same picker must never toggle a box twice. Its fingerprint
    // includes the cursor and check marks, so validate each new view afresh.
    if (previous && dialogStillShown(obs, previous)) return wait();
    if (submitted) {
      if (obs.screen_state?.dialog?.kind === "question" || lines.some((l) => tabsMatch(l, questions, "Submit"))) return wait();
      return { type: "done" };
    }
    const q = questions[index];
    const picker = questionPicker(lines);
    if (obs.screen_state.dialog && (!picker || obs.screen_state.dialog.rule !== picker.dialog.rule || !dialogStillShown(obs, picker.dialog.id))) return gone();
    if (!q) {
      if (!answers) return gone();
      const submit = reviewKey(lines, questions, answers);
      if (!submit) return gone();
      submitted = true;
      return write(keys(submit));
    }
    if (!picker || !obs.screen_state.dialog) return gone();
    if (deadline === undefined && ctx.screen_state && (!ctx.screen_state.dialog || !dialogStillShown(obs, ctx.screen_state.dialog.id))) return gone();
    const { headerAt, footer, options, writeIns } = picker;
    const header = lines[headerAt]!;
    const legacy = /^\s*←/.test(header.text);
    const tabs = questions.length > 1 || legacy;
    // On the write-in the arrows move in its text, and the hints leave switching out.
    const typing = /enter to (?:submit|confirm)\b/i.test(lines[footer]!.text);
    const canSwitch = legacy || /←\/→ to switch/i.test(lines[footer]!.text);
    if (visited.has(picker.dialog.id)) return abort("unexpected", "the question returned to an earlier selection");
    visited.add(picker.dialog.id);
    let active = q;
    if (tabs) {
      if (!canSwitch && !typing) return gone();
      if (!tabsMatch(header, questions, q.header ?? "")) {
        const later = questions.slice(1).find((next) => tabsMatch(header, questions, next.header ?? ""));
        if (started || !later) return gone();
        active = later;
      }
    } else if (canSwitch || /^\s*Ask\s{2,}/.test(header.text)) {
      return abort("dialog_gone", "the screen shows more questions than this card covers");
    } else if (q.header && picker.dialog.title !== q.header) return gone();
    if (!matches(picker, obs.screen.lines, active, field)) return gone();
    if (!answers) {
      if (writeIns.some((o) => o.checked)) return abort("input_draft", "the question has a local write-in");
      if (!/esc to cancel\s*$/i.test(lines[footer]!.text)) return gone();
      if (active.mode === "single" && options.filter((o) => o.selected).length !== 1) return gone();
      submitted = true;
      return write(keys("escape"));
    }
    const answer = answers.find((a) => a.question === q.id);
    // An empty write-in takes digits and ←/→ as its own: step off it before choosing or switching.
    // Without tabs, a multiple choice only moves up and down, also across the write-in to Submit.
    const steps = active === q && (answer?.text || (q.mode === "multi" && !tabs));
    if (writeIns.some((o) => o.selected && !o.checked) && !steps) return write(keys("up"));
    if (active !== q) return write(keys("left"));
    started = true;
    const finish = (key: string): Step => {
      index++;
      visited.clear();
      field = undefined;
      pasted = false;
      submitted = !tabs;
      return write(keys(key));
    };
    if (!answer) {
      // Skipped: → leaves the tab unanswered. A choice made here at the terminal is not undone.
      if (!tabs) return gone();
      if (writeIns.some((o) => o.checked)) return abort("input_draft", "the question has a local write-in");
      if (options.some((o) => o.checked) || answeredTab(header, q)) return gone();
      return finish("right");
    }

    if (answer.text) {
      if (!field) {
        const row = writeIns[0];
        if (!row || options.filter((o) => o.selected).length !== 1) return gone();
        field = row.number;
        // Already there and still empty, for instance after an answer that stopped halfway.
        if (!row.selected) return write(keys(field));
      }
      // The placeholder can disappear on focus, leaving an empty numbered
      // row that the ordinary option parser skips.
      const focused = lines.slice(headerAt + 1, footer).filter((line) => /^\s*❯/.test(line.text));
      const match = /^❯\s+(\d)\.\s*(.*)$/.exec(focused[0]?.text.trim() ?? "");
      if (focused.length !== 1 || match?.[1] !== field) return gone();
      if (pasted) return sameText([match[2]!, ...lines.slice(lines.indexOf(focused[0]!) + 1, footer).map((line) => line.text)], answer.text) ? finish("enter") : gone();
      if (match[2] && match[2] !== writeIns[0]?.label) return gone();
      pasted = true;
      return write({ type: "paste", text: answer.text, bracketed: true });
    }

    const chosen = answer.options!;
    if (q.mode === "single") {
      const choice = picker.dialog.options.find((o) => o.id === chosen[0]);
      if (!choice || options.filter((o) => o.selected).length !== 1) return gone();
      return finish(choice.keys[0]!);
    }

    // The older picker has a Submit tab and accepts numbered toggles.
    const boxes = options.filter((o) => o.checked !== undefined);
    if (writeIns.some((o) => o.checked)) return abort("input_draft", "the question has a local write-in");
    const target = boxes.find((o) => !writeIns.includes(o) && o.checked !== chosen.includes(optionId(o.label)));
    if (!target && tabs) return finish("right");
    if (legacy && target) return write(keys(target.number));
    const rows = boxes.map((o) => ({ selected: o.selected, target: o === target }));
    const submit = lines.slice(options.at(-1)!.row + 1, footer).find((l) => /^\s*(❯\s*)?Submit\s*$/.test(l.text));
    if (submit) rows.push({ selected: submit.text.includes("❯"), target: !target });
    const key = menuKey(rows, target ? "space" : "enter");
    if (!key || (key === "space" && !/space to toggle/i.test(lines[footer]!.text))) return gone();
    return key === "enter" ? finish(key) : write(keys(key));
  });
}
