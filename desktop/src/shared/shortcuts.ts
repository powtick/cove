// The shortcut table: one row per command, one combo per host. The native menu bar of the desktop app
// lists them, built from this table by the main process; the window's own menus write one at the right
// of the item it triggers (states.md §7), from the same row for the host they run in. The renderer
// matches key presses against the same rows.
//
// ⌘1 / ⌘2 / ⌘3 switch modules (sessions, scheduled tasks, devices), as the macOS convention for the sections of a
// window's sidebar; the session's two faces (chat, terminal) take ⌥⌘1 / ⌥⌘2 (feedback 6). The file panel is
// ⌥⌘B, as the editors' side bars are; ⌘S saves the file open in it.
//
// The browser column is a proposal: ⌘N, ⌘W and ⌘T belong to the browser and never reach a page, so
// the web build uses ⌥ combos for them; ⌘F stays the browser's own find, search moves to ⌘K; ⌘1 / ⌘2
// switch browser tabs, so the faces move to ⌥1 / ⌥2 and the modules to ⌥⇧1 / ⌥⇧2 / ⌥⇧3; ⌘, is the
// browser's settings, ours move to ⌥,. List keys (↑↓ ← → Enter Esc) are the same everywhere and are
// not in the table.

export type Host = "electron" | "browser";

export type Command =
  | "newSession"
  | "search"
  | "closeSession"
  | "interrupt"
  | "toggleSidebar"
  | "back"
  | "forward"
  | "sessionsModule"
  | "tasksModule"
  | "devicesModule"
  | "chatFace"
  | "terminalFace"
  | "files"
  | "saveFile"
  | "settings"
  | "zoomIn"
  | "zoomOut"
  | "zoomReset";

/** `mod` is ⌘ on macOS and Ctrl elsewhere. `code` is KeyboardEvent.code, so ⌥ combos work whatever character ⌥ types. */
export interface Combo {
  code: string;
  mod?: true;
  alt?: true;
  shift?: true;
}

export const SHORTCUTS: Record<Command, Record<Host, Combo | null>> = {
  newSession: { electron: { mod: true, code: "KeyN" }, browser: { alt: true, code: "KeyN" } },
  search: { electron: { mod: true, code: "KeyF" }, browser: { mod: true, code: "KeyK" } },
  closeSession: { electron: { mod: true, code: "KeyW" }, browser: { alt: true, code: "KeyW" } },
  interrupt: { electron: { mod: true, code: "Period" }, browser: { mod: true, code: "Period" } },
  toggleSidebar: { electron: { mod: true, code: "Backslash" }, browser: { mod: true, code: "Backslash" } },
  forward: { electron: { mod: true, code: "BracketRight" }, browser: { alt: true, code: "ArrowRight" } },
  back: { electron: { mod: true, code: "BracketLeft" }, browser: { alt: true, code: "ArrowLeft" } },
  sessionsModule: { electron: { mod: true, code: "Digit1" }, browser: { alt: true, shift: true, code: "Digit1" } },
  tasksModule: { electron: { mod: true, code: "Digit2" }, browser: { alt: true, shift: true, code: "Digit2" } },
  devicesModule: { electron: { mod: true, code: "Digit3" }, browser: { alt: true, shift: true, code: "Digit3" } },
  chatFace: { electron: { mod: true, alt: true, code: "Digit1" }, browser: { alt: true, code: "Digit1" } },
  terminalFace: { electron: { mod: true, alt: true, code: "Digit2" }, browser: { alt: true, code: "Digit2" } },
  files: { electron: { mod: true, alt: true, code: "KeyB" }, browser: { alt: true, code: "KeyB" } },
  saveFile: { electron: { mod: true, code: "KeyS" }, browser: { alt: true, code: "KeyS" } },
  zoomIn: { electron: { mod: true, code: "Equal" }, browser: null },
  zoomOut: { electron: { mod: true, code: "Minus" }, browser: null },
  zoomReset: { electron: { mod: true, code: "Digit0" }, browser: null },
  settings: { electron: { mod: true, code: "Comma" }, browser: { alt: true, code: "Comma" } },
};

const KEY: Record<string, string> = { Equal: "=", Minus: "-", Backslash: "\\", BracketLeft: "[", BracketRight: "]", ArrowLeft: "Left", ArrowRight: "Right", Comma: ",", Period: ".", Slash: "/" };

/** The key's name as Electron accelerators and the dev docs write it: "N", "1", "\", "[". */
export function keyName(code: string): string {
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  return KEY[code] ?? code;
}

/** An Electron accelerator for the desktop app's menu bar, e.g. "CmdOrCtrl+N". */
export function accelerator(command: Command): string | undefined {
  const c = SHORTCUTS[command].electron;
  if (!c) return undefined;
  return [c.mod && "CmdOrCtrl", c.alt && "Alt", c.shift && "Shift", keyName(c.code)].filter(Boolean).join("+");
}

/** On a Mac the arrows are glyphs, as system menus write them. */
const MAC_KEY: Record<string, string> = { ArrowLeft: "←", ArrowRight: "→" };

/**
 * How a window's menu writes the command's shortcut where it runs: ⌥⌘2 on a Mac (system order ⌃⌥⇧⌘),
 * Ctrl+Alt+2 elsewhere, and the browser column in a browser (⌥W, not ⌘W). Undefined without one.
 */
export function shortcutLabel(command: Command, where: { host: Host; os: "mac" | "other" }): string | undefined {
  const c = SHORTCUTS[command][where.host];
  if (!c) return undefined;
  if (where.os === "mac") return `${c.alt ? "⌥" : ""}${c.shift ? "⇧" : ""}${c.mod ? "⌘" : ""}${MAC_KEY[c.code] ?? keyName(c.code)}`;
  return [c.mod && "Ctrl", c.alt && "Alt", c.shift && "Shift", keyName(c.code)].filter(Boolean).join("+");
}

export const COMMANDS = Object.keys(SHORTCUTS) as Command[];

/** The parts of a key press the domain keys read (a KeyboardEvent has them). */
export interface KeyPress {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * ⌃⌘1–⌃⌘9 on a Mac (flows “Key handling”, modules §1“Domain”): the n-th domain in the order joined; null for any
 * other key. Not in the shortcut table: which domain a key means depends on the domains you are in, and
 * ⌃⌘ keeps clear of ⌘1–⌘3 (modules), ⌥⌘1/⌥⌘2 (faces) and the system's ⇧⌘3–⇧⌘5.
 */
export function domainKeyOf(event: KeyPress, os: "mac" | "other"): number | null {
  if (os !== "mac" || !event.ctrlKey || !event.metaKey || event.altKey || event.shiftKey) return null;
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
  return digit ? Number(digit) : null;
}
