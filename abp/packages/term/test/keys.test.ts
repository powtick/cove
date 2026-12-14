import { describe, expect, test } from "bun:test";

import { utf8Encode } from "@agent-bridge/protocol";

import { DEFAULT_MODES, encodeKeys, encodePaste, formatKeyPress, type KeyPress, keys, legacyEncoder, parseKeyPress, type TerminalModes } from "../src/index.js";

/** Bytes of a string whose characters are all below U+0100. */
function b(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

function enc(name: string, modes: TerminalModes = DEFAULT_MODES): Uint8Array {
  const press = parseKeyPress(name);
  if (!press) throw new Error(`bad key ${name}`);
  const result = legacyEncoder.encode(press, modes);
  if (!result.ok) throw new Error(`cannot encode ${name}`);
  return result.value;
}

describe("key names", () => {
  test("parse and print", () => {
    for (const name of ["enter", "ctrl+c", "shift+tab", "alt+f4", "y", "space", "plus", "ctrl+alt+shift+up", "f12", "é", "😀"]) {
      const press = parseKeyPress(name);
      expect(press).toBeDefined();
      expect(formatKeyPress(press!)).toBe(name);
    }
    expect(parseKeyPress("ctrl+c")).toEqual({ key: "c", ctrl: true, alt: false, shift: false });
    expect(parseKeyPress("space")).toEqual({ key: " ", ctrl: false, alt: false, shift: false });
    expect(parseKeyPress("shift+alt+ctrl+x")).toEqual({ key: "x", ctrl: true, alt: true, shift: true });
    expect(formatKeyPress(parseKeyPress("shift+alt+ctrl+x")!)).toBe("ctrl+alt+shift+x");
  });

  test("reject invalid names", () => {
    for (const bad of ["", "ctrl+", "hyper+a", "ctrl+ctrl+a", "f0", "f25", "enterr", "é", "ab"]) {
      expect(parseKeyPress(bad)).toBeUndefined();
    }
  });

  test("keys() parses literals and throws on mistakes", () => {
    expect(keys("down", "enter").map(formatKeyPress)).toEqual(["down", "enter"]);
    expect(() => keys("down", "bogus")).toThrow(TypeError);
  });
});

describe("legacy encoding", () => {
  test("common keys", () => {
    expect(enc("enter")).toEqual(b("\r"));
    expect(enc("tab")).toEqual(b("\t"));
    expect(enc("shift+tab")).toEqual(b("\x1b[Z"));
    expect(enc("alt+tab")).toEqual(b("\x1b\t"));
    expect(enc("backspace")).toEqual(Uint8Array.of(0x7f));
    expect(enc("ctrl+backspace")).toEqual(Uint8Array.of(0x08));
    expect(enc("escape")).toEqual(Uint8Array.of(0x1b));
    expect(enc("ctrl+c")).toEqual(Uint8Array.of(0x03));
    expect(enc("ctrl+C")).toEqual(Uint8Array.of(0x03));
    expect(enc("ctrl+[")).toEqual(Uint8Array.of(0x1b));
    expect(enc("ctrl+space")).toEqual(Uint8Array.of(0x00));
    expect(enc("ctrl+?")).toEqual(Uint8Array.of(0x7f));
    expect(enc("ctrl+alt+a")).toEqual(Uint8Array.of(0x1b, 0x01));
    expect(enc("alt+b")).toEqual(b("\x1bb"));
    expect(enc("shift+a")).toEqual(b("A"));
    expect(enc("shift+é")).toEqual(utf8Encode("é"));
    expect(enc("é")).toEqual(utf8Encode("é"));
    expect(enc("up")).toEqual(b("\x1b[A"));
    expect(enc("ctrl+right")).toEqual(b("\x1b[1;5C"));
    expect(enc("shift+alt+home")).toEqual(b("\x1b[1;4H"));
    expect(enc("end")).toEqual(b("\x1b[F"));
    expect(enc("insert")).toEqual(b("\x1b[2~"));
    expect(enc("delete")).toEqual(b("\x1b[3~"));
    expect(enc("pageup")).toEqual(b("\x1b[5~"));
    expect(enc("ctrl+pagedown")).toEqual(b("\x1b[6;5~"));
    expect(enc("f1")).toEqual(b("\x1bOP"));
    expect(enc("f4")).toEqual(b("\x1bOS"));
    expect(enc("shift+f2")).toEqual(b("\x1b[1;2Q"));
    expect(enc("f5")).toEqual(b("\x1b[15~"));
    expect(enc("f12")).toEqual(b("\x1b[24~"));
  });

  test("application cursor mode uses SS3 without modifiers", () => {
    const modes = { applicationCursor: true, bracketedPaste: false };
    expect(enc("up", modes)).toEqual(b("\x1bOA"));
    expect(enc("home", modes)).toEqual(b("\x1bOH"));
    expect(enc("ctrl+up", modes)).toEqual(b("\x1b[1;5A"));
  });

  test("reports keys that cannot be encoded", () => {
    for (const name of ["ctrl+enter", "shift+enter", "ctrl+1", "f13", "ctrl+tab", "shift+backspace", "ctrl+escape"]) {
      const press = parseKeyPress(name)!;
      expect(legacyEncoder.encode(press, DEFAULT_MODES)).toEqual({ ok: false, error: press });
    }
    const invented: KeyPress = { key: "hyper", ctrl: false, alt: false, shift: false };
    expect(legacyEncoder.encode(invented, DEFAULT_MODES).ok).toBe(false);
  });

  test("sequences", () => {
    expect(encodeKeys(legacyEncoder, keys("down", "down", "enter"), DEFAULT_MODES)).toEqual({
      ok: true,
      value: b("\x1b[B\x1b[B\r"),
    });
    const bad = keys("a", "ctrl+enter", "b");
    expect(encodeKeys(legacyEncoder, bad, DEFAULT_MODES)).toEqual({ ok: false, error: bad[1]! });
  });
});

test("paste encoding", () => {
  expect(encodePaste("a\nb\r\nc", false)).toEqual(b("a\rb\rc"));
  expect(encodePaste("hi", true)).toEqual(b("\x1b[200~hi\x1b[201~"));
  expect(encodePaste("x\x1b[201~y", true)).toEqual(b("\x1b[200~xy\x1b[201~"));
  // Removing one marker must not leave another one behind.
  expect(encodePaste("x\x1b[201\x1b[201~~y", true)).toEqual(b("\x1b[200~xy\x1b[201~"));
  expect(encodePaste("é", false)).toEqual(utf8Encode("é"));
});
