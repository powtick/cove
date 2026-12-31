import { failedText, type NoticeStrings, pendingText, runText } from "../../../shared/notice-text";
import { fill, type Matter } from "../shared";

/**
 * What an entry says (inbox §3): the question, what is asked for, the start of the reply or what went wrong, in the
 * words it came in. Unlike a notification it names the command or file a permission is for.
 */
export function entryText(strings: NoticeStrings, entry: Matter): string {
  if (entry.event) return entry.title;
  const said = entry.preview?.trim();
  if (entry.card === "plugin" && said) return said;
  if (entry.kind === "pending") {
    if (entry.card === "permission") return said ? fill(strings.inbox.approve, { what: said }) : strings.inbox.approveAny;
    if (entry.card === "question" && said) return said;
    return pendingText(strings, entry.card, said);
  }
  if (entry.task !== undefined) return said || runText(strings, entry.kind, entry.reason);
  return entry.kind === "done" ? said || strings.settings.notify.done : failedText(strings, entry.request, said);
}
