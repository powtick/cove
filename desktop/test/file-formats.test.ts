import { describe, expect, test } from "bun:test";
import { entriesOf, parseJson, parseTable, TABLE_MAX_ROWS } from "../src/renderer/src/files/formats";

describe("data files for their rendered views", () => {
  test("CSV keeps quoted commas, doubled quotes and line breaks in one field", () => {
    const table = parseTable('a,b,c\r\n1,"x, y","say ""hi"""\n2,"line one\nline two",\n', ",");
    expect(table.rows).toEqual([
      ["a", "b", "c"],
      ["1", "x, y", 'say "hi"'],
      ["2", "line one\nline two", ""],
    ]);
    expect(table.width).toBe(3);
    expect(table.cut).toBe(false);
  });

  test("TSV splits on tabs only and keeps quotes as written", () => {
    expect(parseTable('a\tb\n"q"\t1,2', "\t").rows).toEqual([
      ["a", "b"],
      ['"q"', "1,2"],
    ]);
  });

  test("a long file keeps its first rows and says it was cut", () => {
    const table = parseTable("n\n".repeat(TABLE_MAX_ROWS + 5), ",");
    expect(table.rows.length).toBe(TABLE_MAX_ROWS);
    expect(table.cut).toBe(true);
  });

  test("JSON parses or says why, and lists children in order", () => {
    const ok = parseJson('{"b":1,"a":[true,null]}');
    expect("value" in ok && entriesOf(ok.value)).toEqual([
      ["b", 1],
      ["a", [true, null]],
    ]);
    expect(entriesOf([5])).toEqual([["0", 5]]);
    expect(entriesOf("leaf")).toBeNull();
    expect("error" in parseJson("{,}")).toBe(true);
  });
});
