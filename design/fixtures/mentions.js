// @ts-check
import { isWindowsPlatform } from "./path-forms.js";

/** A file or folder @ found, relative to the session directory. @typedef {{ rel: string, kind: "file" | "dir" }} Mention */

/** The @word ending at the caret. An email address stays ordinary text.
 * @param {string} text @param {number} caret @param {string} root */
export function mentionAt(text, caret, root) {
  const m = /(?:^|\s)@(\S*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  const query = m[1] ?? "";
  return { text, caret, root, from: caret - query.length - 1, query };
}

/** @typedef {NonNullable<ReturnType<typeof mentionAt>>} MentionRequest */

/** Moving to an identical word still invalidates the list, even before selectionchange fires.
 * @param {MentionRequest} request @param {{value:string, selectionStart:number, selectionEnd:number}} field @param {string | undefined} root */
export function isCurrentMention(request, field, root) {
  return request.root === root && request.text === field.value && request.caret === field.selectionStart && request.caret === field.selectionEnd;
}

/** Keep the rest of the draft and continue searching inside a picked folder.
 * @param {MentionRequest} request @param {Mention} pick @param {string} [platform] */
export function insertMention({ text, from, caret }, pick, platform) {
  const sep = isWindowsPlatform(platform) ? "\\" : "/";
  const put = pick.kind === "dir" ? `@${pick.rel}${sep}` : `@${pick.rel} `;
  return { text: text.slice(0, from) + put + text.slice(caret), caret: from + put.length };
}
