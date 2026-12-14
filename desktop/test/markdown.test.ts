import { describe, expect, test } from "bun:test";
import { closeOpen, fileLink, headings, isFilePath, parse, sessionFile, tableOfContents } from "../src/renderer/src/md/dialect";

// The desktop Markdown dialect combines CommonMark, GFM and CJK emphasis rules.

/** The node types under the root, in order. */
const kinds = (markdown: string) => parse(markdown).children.map((n) => n.type);

describe("the agent's Markdown", () => {
  test("GFM: tables, task lists and strikethrough are parsed, not left as text", () => {
    expect(kinds("| a | b |\n|---|---|\n| 1 | 2 |")).toEqual(["table"]);
    const list = parse("- [x] done\n- [ ] open").children[0];
    expect(list?.type === "list" ? list.children.map((i) => i.checked) : null).toEqual([true, false]);
  });

  test("**中文** closes next to Chinese punctuation (remark-cjk-friendly)", () => {
    const quote = parse("> **注意：**续导依赖 `id`").children[0];
    const para = quote?.type === "blockquote" ? quote.children[0] : undefined;
    expect(para?.type === "paragraph" ? para.children[0]?.type : null).toBe("strong");
  });

  test("headings are numbered in document order; the contents skip the title", () => {
    const md = "# Plan\n\n## One\n\ntext\n\n### One a\n\n> ## Quoted\n\n## Two";
    expect(headings(md).map((h) => h.id)).toEqual(["h1", "h2", "h3", "h4", "h5"]);
    expect(tableOfContents(md).map((h) => `${h.level} ${h.text}`)).toEqual(["2 One", "3 One a", "2 Quoted", "2 Two"]);
    expect(tableOfContents("## Uses `code` and **bold**")[0]?.text).toBe("Uses code and bold");
  });

  test("a reply still arriving has its open fence closed, and only then", () => {
    expect(closeOpen("text\n\n```ts\nconst x")).toBe("text\n\n```ts\nconst x\n```");
    expect(closeOpen("```\ndone\n```")).toBe("```\ndone\n```");
  });

  test("file paths are told from other code", () => {
    for (const path of ["src/export/csv.ts", "docs/export.md", "/tmp/events.csv", "./a/b.json", "src/x.ts:42"]) expect(isFilePath(path)).toBe(true);
    for (const code of ["export.progress", "created_at, id", "pageSize", "bun run export"]) expect(isFilePath(code)).toBe(false);
  });
});

test("session files are decoded without treating arbitrary URLs or paths as local files on this Mac", () => {
  expect(fileLink("file:///home/user/a%20b.md#L3")).toBe("/home/user/a b.md#L3");
  expect(fileLink("file:///tmp/README")).toBe("/tmp/README");
  for (const unsafe of ["file://another/etc/passwd", "file:////other/file.ts", "file:///bad%00input", "file:///wrong%u", "https://example.org/file.ts", "//remote/name.txt", "javascript:alert(1)"])
    expect(fileLink(unsafe)).toBeUndefined();
  expect(sessionFile("/home/user/a b.md#L3", undefined)).toBe("/home/user/a b.md");
  expect(sessionFile("src/help.ts:14", "/work/")).toBe("/work/src/help.ts");
  expect(sessionFile("../secret", "/work")).toBeUndefined();
});
