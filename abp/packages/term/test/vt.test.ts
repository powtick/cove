import { expect, test } from "bun:test";

import { DEFAULT_MODES, ModeTracker } from "../src/index.js";

function b(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

test("tracks modes across chunks", () => {
  const t = new ModeTracker();
  expect(t.modes).toEqual(DEFAULT_MODES);
  for (const byte of b("text\x1b[?1;2004hmore")) t.feed(Uint8Array.of(byte));
  expect(t.modes).toEqual({ applicationCursor: true, bracketedPaste: true });
  t.feed(b("\x1b[?2004l"));
  expect(t.modes.bracketedPaste).toBe(false);
  // Non-private modes and other parameters are ignored.
  t.feed(b("\x1b[4h\x1b[1l\x1b[?25l"));
  expect(t.modes.applicationCursor).toBe(true);
  t.feed(b("\x1bc"));
  expect(t.modes).toEqual(DEFAULT_MODES);
});

test("an ESC inside a sequence starts over", () => {
  const t = new ModeTracker();
  t.feed(b("\x1b[?20\x1b[?2004h"));
  expect(t.modes.bracketedPaste).toBe(true);
  t.feed(b("\x1b[?1"));
  t.feed(b("x\x1b[?1h"));
  expect(t.modes.applicationCursor).toBe(true);
});
