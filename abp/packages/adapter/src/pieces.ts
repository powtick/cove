/**
 * How an input's parts become keystrokes, for the agents whose terminal
 * takes a staged image only as a path pasted on its own: the paste pieces
 * of an input, and the text an agent records for it.
 */
import type { InputPart } from "@agent-bridge/protocol";
import type { ReferenceStyle, TextInputRequest } from "./define.js";
import type { Action } from "./input.js";

/** A paste or a typed run of text, as {@link inputPieces} produces. */
export type Piece = Extract<Action, { readonly type: "paste" | "type" }>;

const paste = (text: string): Piece => ({ type: "paste", text, bracketed: true });

/** What a record says for a pasted image, in place of its path. */
export const IMAGE_MARK = /\[Image #\d+\]/g;
/** A record's line naming where a pasted image came from (`[Image: source: /path]`). */
const IMAGE_SOURCE_MARK = /\[Image: source: [^\]\r\n]*\]/g;

/** The staged images of an input: pasted as a path of their own, they become `[Image #N]`. */
export const stagedImages = (request: TextInputRequest) => request.parts.filter((p) => p.type === "image" && request.attachments?.[p.ref] !== undefined);

/** For terminals that recognize an image by a paste of its path alone. */
export const terminalReferences: ReferenceStyle = {
  attachment: (path) => path,
  attachmentLine: (path) => `Attachment: ${path}`,
};

/** The bridge and the terminal must agree on the exact text, even for a mix of images and files. */
export function composeInputText(parts: readonly InputPart[], attachments: Readonly<Record<string, string>> = {}, style: ReferenceStyle = {}): string {
  return composePieces(parts, attachments, style)
    .map((piece) => piece.text)
    .join("");
}

/**
 * Paste each staged image separately. Everything else stays in the surrounding text.
 * The request's text must be composed with {@link terminalReferences} because
 * inputs with staged images are recomposed from their parts here.
 */
export function inputPieces(request: TextInputRequest): Piece[] {
  if (stagedImages(request).length === 0) return [paste(request.text)];
  return composePieces(request.parts, request.attachments ?? {}, terminalReferences);
}

function composePieces(parts: readonly InputPart[], attachments: Readonly<Record<string, string>>, style: ReferenceStyle): Piece[] {
  const pieces: Piece[] = [];
  const files: string[] = [];
  let buffer = "";
  let previous: "text" | "reference" | "image" | undefined;
  for (const part of parts) {
    let text: string;
    if (part.type === "text") text = part.text;
    else if (part.type === "file") text = style.file ? style.file(part.path) : `@${part.path}`;
    else {
      const path = attachments[part.ref];
      if (path === undefined) continue;
      if (part.type === "attachment" && style.attachmentLine) {
        files.push(style.attachmentLine(path));
        continue;
      }
      text = style.attachment ? style.attachment(path, part) : `@${path}`;
    }
    if (part.type === "image") {
      if (buffer !== "") pieces.push(paste(buffer));
      if (previous !== undefined) pieces.push({ type: "type", text: " " });
      pieces.push(paste(text));
      buffer = "";
      previous = "image";
    } else {
      if (previous !== undefined) buffer += previous === "text" && part.type === "text" ? "\n" : " ";
      buffer += text;
      previous = part.type === "text" ? "text" : "reference";
    }
  }
  if (files.length) buffer += (buffer || pieces.length ? "\n" : "") + files.join("\n");
  if (buffer !== "") pieces.push(paste(buffer));
  return pieces;
}

/** Whether a word is an absolute POSIX or Windows path (drive letter or UNC). */
export function isAbsolutePath(word: string): boolean {
  return /^\/\S*\/\S*$/.test(word) || /^[A-Za-z]:[\\/]\S*$/.test(word) || /^\\\\\S+\\\S+$/.test(word);
}

/**
 * How the text the agent records for an input compares with what the bridge
 * typed: a pasted image path becomes `[Image #N]` in the record and is an
 * absolute path in the typed text, so both are left out (an absolute path
 * the user wrote is left out on both sides alike); whitespace collapses.
 */
export function inputMatchText(text: string): string {
  return text
    .replace(IMAGE_SOURCE_MARK, " ")
    .replace(IMAGE_MARK, " ")
    .split(/\s+/)
    .filter((word) => !isAbsolutePath(word))
    .join(" ")
    .trim();
}
