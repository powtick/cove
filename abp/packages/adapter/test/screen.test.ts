import { describe, expect, test } from "bun:test";

import { type DialogStyle, dialogOf, fingerprint, lastIndex, numberedRow, numberedRows, rowKeys } from "../src/index.js";

describe("dialogs drawn as option rows", () => {
  const numbers: DialogStyle = { version: "1", marker: ">", numberKeys: true, identity: { title: true } };
  const hotkeys: DialogStyle = { version: "2", marker: "›", hotkeys: ["y", "esc"], descriptions: true, identity: { selected: true } };

  test("rows: the selected mark, a label that wraps under itself; descriptions and hot keys where the style has them", () => {
    const texts = ["Allow?", "> 1. Yes, run", "     this command", "  2. No", "footer"];
    expect(numberedRows(numbers, texts, 1, 4)).toEqual([
      { number: "1", label: "Yes, run this command", selected: true, index: 0 },
      { number: "2", label: "No", selected: false, index: 1 },
    ]);
    const codexLike = ["› 1. Yes, proceed (y)     Run it once.", "  2. No, cancel (esc)"];
    expect(numberedRows(hotkeys, codexLike, 0, 2)).toEqual([
      { number: "1", label: "Yes, proceed", description: "Run it once.", hotkey: "y", selected: true, index: 0 },
      { number: "2", label: "No, cancel", hotkey: "esc", selected: false, index: 1 },
    ]);
    // Another style's mark is not a selection.
    expect(numberedRow(numbers).test("› 1. Yes")).toBe(false);
    expect(numberedRow(hotkeys).exec("› 1. Yes")?.[2]).toBe("› ");
  });

  test("keys: the number, or the hot key (Esc), else the arrows from the selected row and Enter", () => {
    const rows = numberedRows(numbers, ["  1. A", "> 2. B", "  3. C"], 0, 3);
    expect(rows.map((r) => rowKeys(numbers, rows, r))).toEqual([["1"], ["2"], ["3"]]);
    const plain = numberedRows({ ...numbers, numberKeys: false }, ["  1. A", "> 2. B", "  3. C"], 0, 3);
    expect(plain.map((r) => rowKeys({ ...numbers, numberKeys: false }, plain, r))).toEqual([["up", "enter"], ["enter"], ["down", "enter"]]);
    const hot = numberedRows(hotkeys, ["› 1. Yes (y)", "  2. Later", "  3. No (esc)"], 0, 3);
    expect(hot.map((r) => rowKeys(hotkeys, hot, r))).toEqual([["y"], ["down", "enter"], ["escape"]]);
  });

  test("the dialog: its rule with the version, the selected option, an id from what the style says tells it apart", () => {
    const rows = numberedRows(numbers, ["> 1. Yes", "  2. No"], 0, 2);
    const options = rows.map((r) => ({ id: r.label.toLowerCase(), label: r.label, keys: rowKeys(numbers, rows, r), kind: "other" as const }));
    const titled = dialogOf(numbers, "permission", "permission", "Allow?", rows, options, { title: "Run ls?" });
    expect(titled).toEqual({ id: fingerprint("permission|Run ls?|Allow?|yes|no"), rule: "permission@1", kind: "permission", prompt: "Allow?", options, selected: "yes", title: "Run ls?" });
    expect(dialogOf(hotkeys, "permission", "permission", "Allow?", rows, options).id).toBe(fingerprint("permission|Allow?|yes|no|Yes"));
    expect(dialogOf(numbers, "terms", "dialog", "Terms", [], []).id).toBe(fingerprint("terms||Terms|"));
    expect(lastIndex(["a", "b", "a"], (t) => t === "a")).toBe(2);
    expect(lastIndex(["a"], (t) => t === "z")).toBe(-1);
  });
});
