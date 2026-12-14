/**
 * Logical keys and their byte encoding.
 *
 * Input strategies speak in logical keys ({@link KeyPress}); the bridge turns
 * them into bytes with a {@link KeyEncoder} for the terminal's current modes.
 * {@link legacyEncoder} covers the common legacy encodings (control bytes,
 * CSI and SS3 sequences with a modifier parameter); {@link keyEncoder} also
 * speaks the kitty keyboard protocol when the program enabled it.
 */

import { concatBytes, err, ok, type Result, utf8Encode } from "@agent-bridge/protocol";

/** Names of keys that are not single characters (function keys are `f1`–`f24`). */
export const NAMED_KEYS = ["enter", "tab", "backspace", "escape", "up", "down", "left", "right", "home", "end", "pageup", "pagedown", "insert", "delete"] as const;

/** A key name from {@link NAMED_KEYS}. */
export type NamedKey = (typeof NAMED_KEYS)[number];

/**
 * A key with modifiers.
 *
 * `key` is one Unicode code point (`"y"`, `"é"`, `" "`, `"+"`), a name from
 * {@link NAMED_KEYS}, or a function key `"f1"`–`"f24"`.
 *
 * Text form (used in fixtures and on the wire): modifiers then key, joined by
 * `+`, for example `enter`, `ctrl+c`, `shift+tab`, `alt+f4`, `y`. Single
 * characters stand for themselves; `plus` and `space` name `+` and ` `.
 */
export interface KeyPress {
  /** The key. */
  readonly key: string;
  /** Control. */
  readonly ctrl: boolean;
  /** Alt / Option / Meta. */
  readonly alt: boolean;
  /** Shift. */
  readonly shift: boolean;
}

const NAMED_SET: ReadonlySet<string> = new Set<string>(NAMED_KEYS);

function codePoints(text: string): string[] {
  return Array.from(text);
}

function isSingleCodePoint(text: string): boolean {
  return codePoints(text).length === 1;
}

function functionKeyNumber(key: string): number | undefined {
  const m = /^f\+?([0-9]+)$/.exec(key);
  if (!m) return undefined;
  const n = Number(m[1]);
  return n >= 1 && n <= 24 ? n : undefined;
}

/** Whether `key` is a valid {@link KeyPress.key}. */
function isValidKey(key: string): boolean {
  return isSingleCodePoint(key) || NAMED_SET.has(key) || /^f([1-9]|1[0-9]|2[0-4])$/.test(key);
}

/** Parses the text form of a key press; `undefined` when it is not valid. */
export function parseKeyPress(text: string): KeyPress | undefined {
  const parts = text.split("+");
  const last = parts.pop();
  if (last === undefined || last === "") return undefined;
  let ctrl = false;
  let alt = false;
  let shift = false;
  for (const m of parts) {
    if (m === "ctrl" && !ctrl) ctrl = true;
    else if (m === "alt" && !alt) alt = true;
    else if (m === "shift" && !shift) shift = true;
    else return undefined;
  }
  let key: string;
  if (isSingleCodePoint(last)) {
    key = last;
  } else if (last === "space") {
    key = " ";
  } else if (last === "plus") {
    key = "+";
  } else if (NAMED_SET.has(last)) {
    key = last;
  } else {
    const n = functionKeyNumber(last);
    if (n === undefined) return undefined;
    key = `f${n}`;
  }
  return { key, ctrl, alt, shift };
}

/** Formats a key press in its text form. */
export function formatKeyPress(press: KeyPress): string {
  let out = "";
  if (press.ctrl) out += "ctrl+";
  if (press.alt) out += "alt+";
  if (press.shift) out += "shift+";
  if (press.key === " ") return `${out}space`;
  if (press.key === "+") return `${out}plus`;
  return out + press.key;
}

/**
 * Parses key press literals, for use in adapters: `keys("down", "enter")`.
 * Throws a `TypeError` on an invalid name, since literals are code, not
 * input.
 */
export function keys(...texts: string[]): KeyPress[] {
  return texts.map((text) => {
    const press = parseKeyPress(text);
    if (!press) throw new TypeError(`unknown key \`${text}\``);
    return press;
  });
}

/** Terminal modes the program set that matter to the bridge: key encoding, pasting, and redrawing a client's picture. */
export interface TerminalModes {
  /** DECCKM: cursor keys send `ESC O x` instead of `ESC [ x`. */
  readonly applicationCursor: boolean;
  /** The program enabled bracketed paste (mode 2004). */
  readonly bracketedPaste: boolean;
  /** Kitty keyboard protocol flags in effect (top of the flag stack); 0 when off. */
  readonly kittyFlags?: number;
  /** The alternate screen is active (1049, 1047 or 47). */
  readonly altScreen?: boolean;
  /** Mouse reporting modes that are on (1000, 1002, 1003, 1005, 1006, 1015), ascending. */
  readonly mouse?: readonly number[];
}

/** All modes off. */
export const DEFAULT_MODES: TerminalModes = Object.freeze({ applicationCursor: false, bracketedPaste: false });

/**
 * Bytes that put a freshly reset terminal into `modes`: sent at the start of
 * a client's initial picture, after a full reset.
 */
export function modeReplay(modes: TerminalModes): Uint8Array {
  let out = "";
  if (modes.applicationCursor) out += "\x1b[?1h";
  if (modes.bracketedPaste) out += "\x1b[?2004h";
  for (const m of modes.mouse ?? []) out += `\x1b[?${m}h`;
  if ((modes.kittyFlags ?? 0) > 0) out += `\x1b[>${modes.kittyFlags}u`;
  return ascii(out);
}

/** Turns logical keys into bytes for a terminal program. */
export interface KeyEncoder {
  /** Encodes one key press for the given modes; the error is the key press that cannot be expressed. */
  encode(press: KeyPress, modes: TerminalModes): Result<Uint8Array, KeyPress>;
}

/** Encodes a sequence of key presses; fails on the first one that cannot be expressed. */
export function encodeKeys(encoder: KeyEncoder, presses: readonly KeyPress[], modes: TerminalModes): Result<Uint8Array, KeyPress> {
  const parts: Uint8Array[] = [];
  for (const press of presses) {
    const encoded = encoder.encode(press, modes);
    if (!encoded.ok) return encoded;
    parts.push(encoded.value);
  }
  return ok(concatBytes(...parts));
}

const ESC = 0x1b;

function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

/** Modifier parameter of CSI key sequences (`1 + shift + 2·alt + 4·ctrl`). */
function csiParam(press: KeyPress): number {
  return 1 + (press.shift ? 1 : 0) + 2 * (press.alt ? 1 : 0) + 4 * (press.ctrl ? 1 : 0);
}

function ctrlByte(c: string): number | undefined {
  if (/^[a-zA-Z]$/.test(c)) return c.toLowerCase().charCodeAt(0) & 0x1f;
  switch (c) {
    case " ":
    case "@":
      return 0x00;
    case "[":
      return 0x1b;
    case "\\":
      return 0x1c;
    case "]":
      return 0x1d;
    case "^":
      return 0x1e;
    case "_":
      return 0x1f;
    case "?":
      return 0x7f;
    default:
      return undefined;
  }
}

const FUNCTION_TILDE = [15, 17, 18, 19, 20, 21, 23, 24];

/**
 * Legacy encoding: control bytes, CSI and SS3 sequences with a modifier
 * parameter. No extended keyboard protocol.
 */
export const legacyEncoder: KeyEncoder = {
  encode(press: KeyPress, modes: TerminalModes): Result<Uint8Array, KeyPress> {
    const unsupported = err(press);
    const noMods = !press.ctrl && !press.alt && !press.shift;
    const altPrefix = (bytes: Uint8Array): Uint8Array => (press.alt ? concatBytes(Uint8Array.of(ESC), bytes) : bytes);
    const csi = (finalByte: string, ss3WithoutMods: boolean): Uint8Array => {
      if (noMods) return ascii(ss3WithoutMods ? `\x1bO${finalByte}` : `\x1b[${finalByte}`);
      return ascii(`\x1b[1;${csiParam(press)}${finalByte}`);
    };
    const tilde = (n: number): Uint8Array => ascii(noMods ? `\x1b[${n}~` : `\x1b[${n};${csiParam(press)}~`);

    const key = press.key;
    if (isSingleCodePoint(key)) {
      if (press.ctrl) {
        const byte = ctrlByte(key);
        return byte === undefined ? unsupported : ok(altPrefix(Uint8Array.of(byte)));
      }
      const c = press.shift && /^[a-z]$/.test(key) ? key.toUpperCase() : key;
      return ok(altPrefix(utf8Encode(c)));
    }
    switch (key) {
      case "enter":
        return !press.ctrl && !press.shift ? ok(altPrefix(Uint8Array.of(0x0d))) : unsupported;
      case "tab":
        if (press.ctrl) return unsupported;
        return ok(altPrefix(press.shift ? ascii("\x1b[Z") : Uint8Array.of(0x09)));
      case "backspace":
        if (press.shift) return unsupported;
        return ok(altPrefix(Uint8Array.of(press.ctrl ? 0x08 : 0x7f)));
      case "escape":
        if (press.ctrl || press.shift) return unsupported;
        return ok(altPrefix(Uint8Array.of(ESC)));
      case "up":
        return ok(csi("A", modes.applicationCursor));
      case "down":
        return ok(csi("B", modes.applicationCursor));
      case "right":
        return ok(csi("C", modes.applicationCursor));
      case "left":
        return ok(csi("D", modes.applicationCursor));
      case "home":
        return ok(csi("H", modes.applicationCursor));
      case "end":
        return ok(csi("F", modes.applicationCursor));
      case "insert":
        return ok(tilde(2));
      case "delete":
        return ok(tilde(3));
      case "pageup":
        return ok(tilde(5));
      case "pagedown":
        return ok(tilde(6));
    }
    if (!isValidKey(key)) return unsupported;
    const n = functionKeyNumber(key);
    if (n === undefined) return unsupported;
    if (n <= 4) return ok(csi(String.fromCharCode("P".charCodeAt(0) + n - 1), true));
    if (n <= 12) return ok(tilde(FUNCTION_TILDE[n - 5]!));
    return unsupported;
  },
};

/** Kitty protocol flag: disambiguate escape codes. */
const KITTY_DISAMBIGUATE = 1;
/** Kitty protocol flag: report event types (press, repeat, release). */
const KITTY_EVENT_TYPES = 2;
/** Kitty protocol flag: report all keys as escape codes. */
const KITTY_ALL_KEYS = 8;

const KITTY_CODES: Readonly<Record<string, number>> = { escape: 27, enter: 13, tab: 9, backspace: 127 };

/**
 * Encodes for the modes in effect. When the program enabled the kitty
 * keyboard protocol (`CSI > flags u`), keys that are ambiguous in the legacy
 * encoding (escape, anything with ctrl or alt, shift+tab) become
 * `CSI code ; modifiers u`, and with the "report all keys" flag every key
 * does; cursor and function keys keep their CSI forms. With the "report event
 * types" flag the press is spelled out (`CSI code ; modifiers:1 u`): the
 * protocol lets it be left out, but some programs (Codex) ignore a key whose
 * event type is missing. Otherwise the legacy encoding applies.
 */
export const keyEncoder: KeyEncoder = {
  encode(press: KeyPress, modes: TerminalModes): Result<Uint8Array, KeyPress> {
    const flags = modes.kittyFlags ?? 0;
    if ((flags & (KITTY_DISAMBIGUATE | KITTY_ALL_KEYS)) === 0) return legacyEncoder.encode(press, modes);
    const allKeys = (flags & KITTY_ALL_KEYS) !== 0;
    const mods = csiParam(press);
    const code = isSingleCodePoint(press.key) ? press.key.toLowerCase().codePointAt(0)! : KITTY_CODES[press.key];
    if (code === undefined) return legacyEncoder.encode(press, modes);
    const plainText = isSingleCodePoint(press.key) && !press.ctrl && !press.alt;
    const plainControl = press.key !== "escape" && !isSingleCodePoint(press.key) && mods === 1;
    if (!allKeys && (plainText || plainControl)) return legacyEncoder.encode(press, modes);
    if ((flags & KITTY_EVENT_TYPES) !== 0) return ok(ascii(`\x1b[${code};${mods}:1u`));
    return ok(ascii(mods === 1 ? `\x1b[${code}u` : `\x1b[${code};${mods}u`));
  },
};

const PASTE_START = ascii("\x1b[200~");
const PASTE_END = ascii("\x1b[201~");

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

/**
 * Encodes pasted text. Newlines become CR, as terminals send them. With
 * `bracketed` the text is wrapped in `ESC [200~ … ESC [201~` and any end
 * marker inside the text is removed so the paste cannot end early. Only pass
 * `bracketed` when the program enabled mode 2004.
 */
export function encodePaste(text: string, bracketed: boolean): Uint8Array {
  let body = utf8Encode(text.replaceAll("\r\n", "\r").replaceAll("\n", "\r"));
  if (!bracketed) return body;
  for (let at = indexOfBytes(body, PASTE_END); at >= 0; at = indexOfBytes(body, PASTE_END)) {
    body = concatBytes(body.subarray(0, at), body.subarray(at + PASTE_END.length));
  }
  return concatBytes(PASTE_START, body, PASTE_END);
}
