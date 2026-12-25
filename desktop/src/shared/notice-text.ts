// Wording shared by the system notification and the preview (components §13).
import { confirmationText, fill, makeT } from "../../../design/strings/format.js";
import type catalog from "./strings.json";

export type NoticeStrings = typeof catalog.zh;

/** The first sentence of `text`: a finished turn shows the start of its reply (components §13). */
export function firstSentence(text: string): string {
  const line = text.split("\n", 1)[0] ?? "";
  // A full stop, exclamation or question mark: the CJK ones (U+3002, U+FF01, U+FF1F) end a sentence on their own.
  const end = /[\u3002\uff01\uff1f!?]|\.(\s|$)/.exec(line);
  return (end ? line.slice(0, end.index + 1) : line).trim();
}

/** An automation's run that said nothing itself: that it succeeded, or why not (tasks/outcome.ts has the same words). */
export function runText(strings: NoticeStrings, kind: string, reason: string | undefined): string {
  if (kind === "done") return strings.tasks.result.ok;
  const { reason: words } = strings.tasks;
  return new Map(Object.entries(words)).get(reason ?? "") ?? words.launch_failed;
}

export function pendingText(strings: NoticeStrings, kind: string | undefined, summary?: string, prompt?: string): string {
  const preview = summary?.trim();
  switch (kind) {
    case "permission":
      return strings.notify.permission;
    case "question":
      return preview ? fill(strings.notify.question, { q: preview }) : strings.settings.notify.needsYou;
    case "dialog":
    case "form":
      return confirmationText(makeT(strings), summary, prompt);
    case "plan_approval":
      return preview ? fill(strings.notify.plan, { title: preview }) : strings.settings.notify.needsYou;
    default:
      return preview || strings.settings.notify.needsYou;
  }
}
