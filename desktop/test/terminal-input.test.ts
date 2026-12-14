import { describe, expect, test } from "bun:test";
import { gridOptions } from "../src/renderer/src/detail/terminal-grid";
import { droppedPaths, type KeyPress, shellQuote, terminalKey } from "../src/renderer/src/detail/terminal-input";
import { muteReplies, type QueryParser } from "../src/renderer/src/detail/terminal-replies";

test("WebGL rounds the font advance per display, DOM already keeps the fraction", () => {
  const bounds = { width: 8.4, fontBoundingBoxAscent: 14, fontBoundingBoxDescent: 4 };
  for (const [scale, width, height] of [
    [1, 8, 18],
    [2, 17, 37],
    [3, 25, 55],
  ] as const) {
    const { letterSpacing, lineHeight } = gridOptions(bounds, 18.48, scale, true);
    expect(Math.floor(8.4 * scale) + letterSpacing).toBe(width);
    expect(Math.floor(18 * scale * lineHeight)).toBe(height);
    expect(gridOptions(bounds, 18.48, scale, false).letterSpacing).toBe(0);
  }
});

/** The face's xterm.js, as far as these tests use it. */
interface Xterm {
  readonly parser: QueryParser;
  readonly buffer: { readonly active: { readonly cursorX: number; getLine(y: number): { translateToString(trim: boolean): string } | undefined } };
  dispose(): void;
  onData(listener: (data: string) => void): void;
  onTitleChange(listener: (title: string) => void): void;
  write(data: string, done: () => void): void;
}

// Loaded by name so the typecheck does not read its typings, which bring the DOM library into this Node-side program.
const XTERM: string = "@xterm/xterm";
type XtermClass = new (options: object) => Xterm;
const xterm: Record<string, XtermClass | undefined> = await import(XTERM);
const Terminal: XtermClass = xterm.Terminal ?? missing();

test("the terminal face counts graphemes like the node, even across writes", async () => {
  const factory: string = "../src/renderer/src/detail/terminal-create";
  const { createTerminal }: { createTerminal(preview: boolean, theme: string): Xterm } = await import(factory);
  const term = createTerminal(false, "light");
  try {
    for (const [text, col] of [
      ["👍🏽", 2],
      ["🇸🇬", 4],
      ["👩", 6],
      ["\u200d💻", 6],
      ["中文", 10],
      ["e\u0301", 11],
    ] as const) {
      await new Promise<void>((resolve) => term.write(text, resolve));
      expect(term.buffer.active.cursorX).toBe(col);
    }
  } finally {
    term.dispose();
  }
});

function missing(): never {
  throw new Error("@xterm/xterm has no Terminal");
}

const press = (code: string, mods: Partial<KeyPress> = {}, key = code.replace(/^Key/, "").toLowerCase()): KeyPress => ({
  key,
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("a key in the terminal face on a Mac", () => {
  test("⇧↩ is a newline that does not submit: ESC CR", () => {
    expect(terminalKey(press("Enter", { shiftKey: true }, "Enter"), "mac")).toEqual({ kind: "send", data: "\x1b\r" });
    expect(terminalKey(press("Enter", {}, "Enter"), "mac")).toEqual({ kind: "xterm" });
  });

  test("⌥ moves and deletes by word; ⌘ goes to the line's start or end and deletes to its start", () => {
    expect(terminalKey(press("ArrowLeft", { altKey: true }, "ArrowLeft"), "mac")).toEqual({ kind: "send", data: "\x1bb" });
    expect(terminalKey(press("ArrowRight", { altKey: true }, "ArrowRight"), "mac")).toEqual({ kind: "send", data: "\x1bf" });
    expect(terminalKey(press("Backspace", { altKey: true }, "Backspace"), "mac")).toEqual({ kind: "send", data: "\x17" });
    expect(terminalKey(press("ArrowLeft", { metaKey: true }, "ArrowLeft"), "mac")).toEqual({ kind: "send", data: "\x01" });
    expect(terminalKey(press("ArrowRight", { metaKey: true }, "ArrowRight"), "mac")).toEqual({ kind: "send", data: "\x05" });
    expect(terminalKey(press("Backspace", { metaKey: true }, "Backspace"), "mac")).toEqual({ kind: "send", data: "\x15" });
  });

  test("⌘A selects everything, ⌘K clears, ⌘C copies the selection", () => {
    expect(terminalKey(press("KeyA", { metaKey: true }), "mac")).toEqual({ kind: "selectAll" });
    expect(terminalKey(press("KeyK", { metaKey: true }), "mac")).toEqual({ kind: "clear" });
    expect(terminalKey(press("KeyC", { metaKey: true }), "mac")).toEqual({ kind: "copy" });
  });

  test("every other ⌘ combo is the app's: ⌘V pastes through the Edit menu, ⌘F, ⌘N, ⌥⌘1, ⇧⌘W", () => {
    for (const [code, mods] of [
      ["KeyV", {}],
      ["KeyF", {}],
      ["KeyN", {}],
      ["KeyW", {}],
      ["Digit1", { altKey: true }],
      ["KeyW", { shiftKey: true }],
      ["KeyA", { shiftKey: true }],
      ["ArrowLeft", { shiftKey: true }],
      ["Period", {}],
    ] as const)
      expect(terminalKey(press(code, { metaKey: true, ...mods }), "mac")).toEqual({ kind: "app" });
  });

  test("Ctrl, Tab, ⇧Tab, Esc, arrows and plain ⌥ characters are xterm's own, as the PTY expects them", () => {
    for (const code of ["KeyC", "KeyD", "KeyZ", "KeyR"]) expect(terminalKey(press(code, { ctrlKey: true }), "mac")).toEqual({ kind: "xterm" });
    expect(terminalKey(press("Tab", {}, "Tab"), "mac")).toEqual({ kind: "xterm" });
    expect(terminalKey(press("Tab", { shiftKey: true }, "Tab"), "mac")).toEqual({ kind: "xterm" });
    expect(terminalKey(press("Escape", {}, "Escape"), "mac")).toEqual({ kind: "xterm" });
    expect(terminalKey(press("ArrowUp", {}, "ArrowUp"), "mac")).toEqual({ kind: "xterm" });
    expect(terminalKey(press("KeyE", { altKey: true }, "´"), "mac")).toEqual({ kind: "xterm" });
    expect(terminalKey(press("Digit2", {}, "2"), "mac")).toEqual({ kind: "xterm" });
  });

  test("while an input method composes, every key is its", () => {
    expect(terminalKey(press("Enter", { shiftKey: true, isComposing: true }, "Enter"), "mac")).toEqual({ kind: "xterm" });
    expect(terminalKey(press("KeyA", { metaKey: true, keyCode: 229 }), "mac")).toEqual({ kind: "xterm" });
  });

  test("elsewhere only ⇧↩ is changed; Ctrl stays the terminal's", () => {
    expect(terminalKey(press("Enter", { shiftKey: true }, "Enter"), "other")).toEqual({ kind: "send", data: "\x1b\r" });
    expect(terminalKey(press("KeyC", { ctrlKey: true }), "other")).toEqual({ kind: "xterm" });
    expect(terminalKey(press("ArrowLeft", { altKey: true }, "ArrowLeft"), "other")).toEqual({ kind: "xterm" });
  });
});

describe("files dropped on the terminal", () => {
  test("paths arrive as shell words, a space between and after", () => {
    expect(shellQuote("/Users/me/a file (1).png")).toBe("/Users/me/a\\ file\\ \\(1\\).png");
    expect(shellQuote("/tmp/it's $HOME & more;*?")).toBe("/tmp/it\\'s\\ \\$HOME\\ \\&\\ more\\;\\*\\?");
    expect(shellQuote("/Users/me/文档/报告 v2.pdf")).toBe("/Users/me/文档/报告\\ v2.pdf");
    expect(shellQuote("/tmp/a,b=c.txt")).toBe("/tmp/a,b=c.txt");
    expect(shellQuote("/tmp/two\nlines'\\")).toBe("$'/tmp/two\\x0alines\\'\\\\'");
    expect(droppedPaths(["/a b", "", "/c"])).toBe("/a\\ b /c ");
    expect(droppedPaths([""])).toBe("");
  });
});

describe("the program's queries", () => {
  const QUERIES = [
    "\x1b[c", // DA1
    "\x1b[>c", // DA2
    "\x1b[=c", // DA3
    "\x1b[5n", // device status
    "\x1b[6n", // cursor position
    "\x1b[?6n", // DEC cursor position
    "\x1b[?996n", // color scheme
    "\x1b[4$p", // ANSI mode
    "\x1b[?2026$p", // DEC mode
    "\x1b[>0q", // XTVERSION
    "\x1b[?u", // Kitty keyboard flags
    "\x1b[18t", // text area size
    "\x1b[14t", // window size in pixels
    "\x1bP$qm\x1b\\", // DECRQSS
    "\x1bP+q544e\x1b\\", // XTGETTCAP
    "\x1b]4;1;?\x07", // palette color
    "\x1b]10;?\x07", // foreground
    "\x1b]11;?\x07", // background
    "\x1b]12;?\x07", // cursor color
    "\x1b]7501;probe\x07", // the bridge's probe
  ].join("");

  async function replies(mute: boolean, bytes: string) {
    // The title stack switched on, to see that only the reports among the window ops are taken.
    const term = new Terminal({ cols: 40, rows: 5, allowProposedApi: true, windowOptions: { pushTitle: true, popTitle: true } });
    if (mute) muteReplies(term.parser);
    const sent: string[] = [];
    term.onData((d) => sent.push(d));
    await new Promise<void>((resolve) => term.write(bytes, resolve));
    return { sent, term };
  }

  test("xterm.js answers them by itself", async () => {
    expect((await replies(false, QUERIES)).sent.length).toBeGreaterThan(3);
  });

  test("the terminal face answers none of them, so nothing reaches the PTY; the node's emulator does", async () => {
    expect((await replies(true, QUERIES)).sent).toEqual([]);
  });

  test("what only sets something still does: text, a palette color, the title stack", async () => {
    const { sent, term } = await replies(true, "\x1b]4;1;rgb:12/34/56\x07\x1b]0;one\x07\x1b[22t\x1b]0;two\x07\x1b[23thello 中文");
    const titles: string[] = [];
    term.onTitleChange((title) => titles.push(title));
    await new Promise<void>((resolve) => term.write("\x1b[22t\x1b]0;three\x07\x1b[23t", resolve));
    expect(sent).toEqual([]);
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe("hello 中文");
    expect(titles).toEqual(["three", "one"]);
  });
});
