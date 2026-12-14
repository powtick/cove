import { expect, test } from "bun:test";

import { blankScreen, cursorVisible, ScreenSnapshotSchema, screenContains, screenFindRow, screenFromText, screenLine, screenText, TERM_SCHEMAS } from "../src/index.js";

test("text helpers", () => {
  const screen = screenFromText(20, 4, "one  \ntwo\n");
  expect(screen.lines).toEqual(["one", "two", "", ""]);
  expect(screenText(screen)).toBe("one\ntwo");
  expect(screenContains(screen, "tw")).toBe(true);
  expect(screenFindRow(screen, "two")).toBe(1);
  expect(screenFindRow(screen, "three")).toBeUndefined();
  expect(screenLine(screen, 1)).toBe("two");
  expect(screenLine(screen, 9)).toBeUndefined();
  expect(screenFromText(5, 1, "a\nb\nc").lines).toEqual(["a"]);
  expect(blankScreen(3, 2).lines).toEqual(["", ""]);
  expect(screenText(blankScreen(3, 2))).toBe("");
});

test("JSON form is compact and tolerant", () => {
  const screen = screenFromText(4, 1, "$");
  expect(JSON.stringify(screen)).toBe('{"cols":4,"rows":1,"lines":["$"],"cursor":{"row":0,"col":0}}');
  const parsed = ScreenSnapshotSchema.parse({ cols: 4, rows: 1, lines: ["$"], future: true });
  expect(cursorVisible(parsed.cursor)).toBe(true);
  expect(parsed).toEqual(screen);
  const hidden = ScreenSnapshotSchema.parse({ cols: 1, rows: 1, lines: [""], cursor: { row: 0, col: 0, visible: false }, alt_screen: true });
  expect(cursorVisible(hidden.cursor)).toBe(false);
  expect(hidden.alt_screen).toBe(true);
  expect(ScreenSnapshotSchema.safeParse({ cols: -1, rows: 1, lines: [] }).success).toBe(false);
  expect(Object.keys(TERM_SCHEMAS)).toEqual(["ScreenSnapshot"]);
});
