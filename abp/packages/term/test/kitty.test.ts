import { describe, expect, test } from "bun:test";
import { utf8Decode, utf8Encode } from "@agent-bridge/protocol";

import { DEFAULT_MODES, encodeKeys, keyEncoder, keys, lineWithoutDim, ModeTracker, modeReplay, screenFromText, styleAt } from "../src/index.js";

const enc = (text: string, flags: number) => {
  const r = encodeKeys(keyEncoder, keys(text), { ...DEFAULT_MODES, kittyFlags: flags });
  if (!r.ok) throw new Error("not encodable");
  return utf8Decode(r.value);
};

describe("kitty keyboard protocol", () => {
  test("the mode tracker follows the flag stack: push, pop, set", () => {
    const modes = new ModeTracker();
    modes.feed(utf8Encode("\x1b[>1u"));
    expect(modes.modes.kittyFlags).toBe(1);
    modes.feed(utf8Encode("\x1b[>9u"));
    expect(modes.modes.kittyFlags).toBe(9);
    modes.feed(utf8Encode("\x1b[<u"));
    expect(modes.modes.kittyFlags).toBe(1);
    modes.feed(utf8Encode("\x1b[=8;2u"));
    expect(modes.modes.kittyFlags).toBe(9);
    modes.feed(utf8Encode("\x1b[<5u"));
    expect(modes.modes.kittyFlags).toBeUndefined();
  });

  test("ambiguous keys become CSI u; plain text and Enter stay legacy unless every key is reported", () => {
    expect(enc("escape", 1)).toBe("\x1b[27u");
    expect(enc("ctrl+c", 1)).toBe("\x1b[99;5u");
    expect(enc("shift+tab", 1)).toBe("\x1b[9;2u");
    expect(enc("a", 1)).toBe("a");
    expect(enc("enter", 1)).toBe("\r");
    expect(enc("enter", 8)).toBe("\x1b[13u");
    expect(enc("up", 1)).toBe("\x1b[A");
    expect(enc("escape", 0)).toBe("\x1b");
    expect(keyEncoder.encode(keys("ctrl+c")[0]!, DEFAULT_MODES)).toEqual({ ok: true, value: Uint8Array.of(3) });
  });

  test("with the event-types flag a press carries its event type", () => {
    // Codex pushes 7 (disambiguate, event types, alternate keys) and ignores ctrl+c without ":1".
    expect(enc("ctrl+c", 7)).toBe("\x1b[99;5:1u");
    expect(enc("escape", 3)).toBe("\x1b[27;1:1u");
    expect(enc("shift+tab", 7)).toBe("\x1b[9;2:1u");
    expect(enc("a", 7)).toBe("a");
    expect(enc("enter", 7)).toBe("\r");
    expect(enc("a", 10)).toBe("\x1b[97;1:1u");
    expect(enc("ctrl+c", 5)).toBe("\x1b[99;5u");
  });
});

describe("modes and styles", () => {
  test("the alternate screen and mouse modes are tracked and replayed after a reset", () => {
    const modes = new ModeTracker();
    modes.feed(utf8Encode("\x1b[?1049h\x1b[?1000;1006h\x1b[?2004h\x1b[>1u"));
    expect(modes.modes).toEqual({ applicationCursor: false, bracketedPaste: true, kittyFlags: 1, altScreen: true, mouse: [1000, 1006] });
    expect(utf8Decode(modeReplay(modes.modes))).toBe("\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[>1u");
    modes.feed(utf8Encode("\x1bc"));
    expect(modes.modes).toEqual({ applicationCursor: false, bracketedPaste: false });
  });

  test("dim runs are placeholder text", () => {
    const screen = { ...screenFromText(20, 1, "> Try 'fix the bug'"), styles: [[{ start: 2, length: 17, dim: true }]] };
    expect(lineWithoutDim(screen, 0)).toBe(">");
    expect(styleAt(screen, 0, 3)?.dim).toBe(true);
  });
});
