// What goes into the terminal face from the keyboard and from a drop, the way a native macOS
// terminal does it (components §10, flows “Key handling”): ⌘ combos are the app's, a few of them edit the
// line, and everything else is xterm.js's own (characters, Ctrl, Tab, Esc, arrows, the input method).

import type { Os } from "../platform/types";

/** What a key press in the terminal does. */
export type TerminalKey =
  /** These bytes go to the PTY instead of what xterm would send. */
  | { readonly kind: "send"; readonly data: string }
  /** The window's: a shortcut from the table, or the Edit menu (⌘V pastes through it, bracketed). */
  | { readonly kind: "app" }
  /** The selection, when there is one; otherwise the same as `app`. */
  | { readonly kind: "copy" }
  | { readonly kind: "selectAll" }
  /** The screen and the scrollback, here only (the program is not told). */
  | { readonly kind: "clear" }
  /** xterm.js handles it as a terminal does. */
  | { readonly kind: "xterm" };

export interface KeyPress {
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

const ESC = "\x1b";

const XTERM: TerminalKey = { kind: "xterm" };
const APP: TerminalKey = { kind: "app" };
const send = (data: string): TerminalKey => ({ kind: "send", data });

/** ⌘ alone: line editing as in Terminal and iTerm2, the rest is the app's. */
const COMMAND: Readonly<Record<string, TerminalKey>> = {
  ArrowLeft: send("\x01"),
  ArrowRight: send("\x05"),
  Backspace: send("\x15"),
  KeyA: { kind: "selectAll" },
  KeyC: { kind: "copy" },
  KeyK: { kind: "clear" },
};

/** ⌥ alone: by word (readline's meta-b, meta-f and ^W). Other ⌥ keys type their character. */
const OPTION: Readonly<Record<string, TerminalKey>> = {
  ArrowLeft: send(`${ESC}b`),
  ArrowRight: send(`${ESC}f`),
  Backspace: send("\x17"),
};

/** The IME's keyCode while it composes. */
const COMPOSING = 229;

export function terminalKey(e: KeyPress, os: Os): TerminalKey {
  if (e.isComposing || e.keyCode === COMPOSING) return XTERM;
  // A newline that does not submit, as agents' input boxes read it.
  if (e.key === "Enter" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) return send(`${ESC}\r`);
  if (os !== "mac") return XTERM;
  if (e.metaKey) return (!e.ctrlKey && !e.altKey && !e.shiftKey && COMMAND[e.code]) || APP;
  if (e.altKey && !e.ctrlKey && !e.shiftKey) return OPTION[e.code] ?? XTERM;
  return XTERM;
}

/** Characters a POSIX shell reads as syntax or as a word break. */
const SPECIAL = /[\s!"#$&'()*;<>?[\\\]^`{|}~]/g;
const CONTROL = /[\x00-\x1f\x7f]/;

/**
 * A path as a shell word, the way a file dropped on Terminal or iTerm2 arrives: specials escaped
 * with a backslash, other characters (CJK names too) as they are. A name with control characters
 * is quoted as $'…' instead, since a backslash cannot carry a newline.
 */
export function shellQuote(path: string): string {
  if (CONTROL.test(path)) {
    const body = [...path].map((c) => (CONTROL.test(c) ? `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}` : c === "'" || c === "\\" ? `\\${c}` : c)).join("");
    return `$'${body}'`;
  }
  return path.replace(SPECIAL, (c) => `\\${c}`);
}

/** Dropped files as what goes on the command line: their paths, a space between and after. */
export function droppedPaths(paths: readonly string[]): string {
  const words = paths.filter((p) => p.length > 0).map(shellQuote);
  return words.length === 0 ? "" : `${words.join(" ")} `;
}
