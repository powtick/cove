// The node's headless xterm.js: snapshots, the picture a client gets, wide characters, and query answers.
import { expect, test } from "bun:test";
import { utf8Decode, utf8Encode } from "@agent-bridge/protocol";

import { NodeTerminal } from "../../src/node/terminal/emulator.js";

/** Feeds chunks to a fresh emulator and waits until they are parsed. */
async function fed(cols: number, rows: number, ...chunks: (string | Uint8Array)[]): Promise<NodeTerminal> {
  const term = new NodeTerminal(cols, rows);
  for (const chunk of chunks) term.feed(typeof chunk === "string" ? utf8Encode(chunk) : chunk);
  await term.settled();
  return term;
}

test("keeps prompt emphasis, split Unicode, and the right margin across chunks", async () => {
  const screen = await fed(12, 3, "› \x1b[2mplaceholder", "\x1b[22m\r\nend");
  expect(screen.snapshot().lines).toEqual(["› placeholde", "r", "end"]);
  expect(screen.snapshot().styles).toEqual([[{ start: 2, length: 10, dim: true }], [{ start: 0, length: 1, dim: true }], []]);

  const bullet = utf8Encode("›");
  const full = await fed(4, 2, "────\r\n", bullet.subarray(0, 1), bullet.subarray(1));
  expect(full.snapshot().lines).toEqual(["────", "›"]);
});

test("wide characters take two cells: they wrap where the terminal wraps, and a line redrawn in place leaves nothing behind", async () => {
  const screen = await fed(10, 2, "中文宽字符测试", "\r\x1b[2K", "done");
  expect(screen.snapshot().lines).toEqual(["中文宽字符", "done"]);
  const status = await fed(20, 1, "⠋ 生成中… 12s", "\r\x1b[K", "✓ 完成");
  expect(status.snapshot().lines).toEqual(["✓ 完成"]);
});

test("mode 2027 widths keep split graphemes, styles and the serialized picture on the same grid", async () => {
  for (const [base, rest] of [
    ["👍", "🏽"],
    ["🇸", "🇬"],
    ["👨", "‍👩‍👧"],
    ["❤", "\ufe0f"],
  ] as const) {
    const term = await fed(6, 2, "ab\x1b[1m", base, rest, "\x1b[22mcd!");
    const snapshot = term.snapshot();
    expect(snapshot.lines).toEqual(["ab" + base + rest + "cd", "!"]);
    expect(snapshot.cursor).toMatchObject({ row: 1, col: 1 });
    expect(snapshot.styles?.[0]).toEqual([{ start: 2, length: [...(base + rest)].length, bold: true }]);
    const copy = await fed(6, 2, term.picture());
    expect(copy.snapshot()).toEqual(snapshot);
    copy.dispose();
    term.dispose();
  }
});

test("reconstructs cursor moves, erase, title, scroll regions and alt screen transitions", async () => {
  const screen = await fed(20, 4, "\x1b]2;cove-shell\x07hello\r\nworld");
  let snap = screen.snapshot();
  expect(snap.title).toBe("cove-shell");
  expect(snap.lines.slice(0, 2)).toEqual(["hello", "world"]);

  screen.feed(utf8Encode("\x1b[?1049h\x1b[2J\x1b[1;1HDialog? [Y/n]\x1b[?25l"));
  await screen.settled();
  snap = screen.snapshot();
  expect(snap.alt_screen).toBe(true);
  expect(snap.lines[0]).toBe("Dialog? [Y/n]");
  expect(snap.cursor.visible).toBe(false);

  screen.feed(utf8Encode("\x1b[?1049l\x1b[?25h"));
  await screen.settled();
  snap = screen.snapshot();
  expect(snap.alt_screen).toBeUndefined();
  expect(snap.lines.slice(0, 2)).toEqual(["hello", "world"]);

  // A scroll region (rows 2–3) scrolls inside itself; the header stays.
  const region = await fed(10, 4, "header\r\n\x1b[2;3r\x1b[2;1Ha\r\nb\r\nc\x1b[r");
  expect(region.snapshot().lines).toEqual(["header", "b", "c", ""]);
});

test("answers terminal queries in order, as a local terminal would, holding back what the quirks say never to answer", async () => {
  const screen = await fed(80, 24, "abc\x1b[6n\x1b[c\x1b[>c\x1b[>0q\x1b]10;?\x07\x1b]11;?\x1b\\\x1b[?u\x1b]7501;probe\x07");
  expect(utf8Decode(screen.takeReplies())).toBe("\x1b[1;4R\x1b[?62;22c\x1b[>1;10;0c\x1bP>|xterm(390)\x1b\\\x1b]10;rgb:2525/2727/2c2c\x1b\\\x1b]11;rgb:ffff/ffff/ffff\x1b\\");
  expect(screen.takeReplies().length).toBe(0);

  screen.feed(utf8Encode("\x1b[c\x1b[6n\x1b]11;?\x07\x1b[?2004$p"));
  await screen.settled();
  expect(utf8Decode(screen.takeReplies({ answer: { da1: "never", osc_color: "never", decrqm: "never" } }))).toBe("\x1b[1;4R");
  // Neither the probe nor the Kitty keyboard query is shown.
  expect(screen.snapshot().lines[0]).toBe("abc");
});

test("queued color queries use the palette in effect at each point in the output", async () => {
  const term = new NodeTerminal(80, 24);
  term.feed(utf8Encode("\x1b]11;?\x07"));
  term.setDisplay({ fg: "#123456", bg: "#17191d", cursor: "#ababab", cell: [16, 32] });
  term.feed(utf8Encode("\x1b]10;?\x07\x1b]11;?\x07\x1b]12;?\x07"));
  await term.settled();
  expect(utf8Decode(term.takeReplies())).toBe("\x1b]11;rgb:ffff/ffff/ffff\x1b\\\x1b]10;rgb:1212/3434/5656\x1b\\\x1b]11;rgb:1717/1919/1d1d\x1b\\\x1b]12;rgb:abab/abab/abab\x1b\\");
  term.dispose();
});

test("the picture redraws colors, scrollback, the alternate screen and the cursor on a fresh emulator", async () => {
  const lines = Array.from({ length: 30 }, (_, i) => `\x1b[38;2;10;${100 + i};250mline ${i}\x1b[0m`).join("\r\n");
  const source = await fed(20, 5, lines, "\x1b[?2004h\x1b[?1049h\x1b[Htui \x1b[1mbold\x1b[0m\x1b[3;4H\x1b[?25l");
  const copy = await fed(20, 5, source.picture());
  expect(copy.snapshot()).toEqual(source.snapshot());
  expect(utf8Decode(source.picture())).toContain("\x1b[?2004h");
  expect(utf8Decode(source.picture())).toContain("38;2;10;129;250");
  // Back on the normal screen the scrollback came along too.
  for (const term of [source, copy]) term.feed(utf8Encode("\x1b[?1049l"));
  await Promise.all([source.settled(), copy.settled()]);
  expect(copy.snapshot().lines).toEqual(source.snapshot().lines);
  expect(utf8Decode(copy.picture())).toContain("line 0");
});
