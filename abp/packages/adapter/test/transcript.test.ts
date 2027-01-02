import { expect, test } from "bun:test";
import { utf8Decode, utf8Encode } from "@agent-bridge/protocol";

import { baseName, dirName, joinPath, pathWithin, recordDigest, scopedPath, splitLines, transcriptAccepts, trimRecord, underHome } from "../src/index.js";

test("pathWithin accepts only absolute paths strictly inside a root", () => {
  const roots = ["/path/to/user/.agent/projects"];
  expect(pathWithin("/path/to/user/.agent/projects/p/s.jsonl", roots)).toBe(true);
  for (const bad of [
    "/path/to/user/.agent/projects",
    "/path/to/user/.agent/projectsX/s.jsonl",
    "/path/to/user/.agent/projects/../secrets",
    "/path/to/user/.agent/projects//s.jsonl",
    "relative/projects/s.jsonl",
    "/etc/passwd",
  ]) {
    expect(pathWithin(bad, roots)).toBe(false);
  }
  expect(underHome("/path/to/user/", "/.agent/projects")).toBe("/path/to/user/.agent/projects");
  expect(transcriptAccepts({ roots: ({ home }) => [`${home}/r`] }, "/path/to/user/r/a", { home: "/path/to/user", env: {} })).toBe(true);
});

test("splitLines keeps the partial last line and drops empty lines; digests fingerprint a record", () => {
  const { records, consumed } = splitLines(utf8Encode('{"a":1}\n\n{"b":2}\n{"c"'));
  expect(records.map(utf8Decode)).toEqual(['{"a":1}', '{"b":2}']);
  expect(consumed).toBe(17);
  expect(recordDigest(utf8Encode("a"))).toMatch(/^[0-9a-f]{16}$/);
  expect(recordDigest(utf8Encode("a"))).not.toBe(recordDigest(utf8Encode("b")));
});

test("Windows paths are compared case-insensitively with either separator inside Windows roots", () => {
  const roots = ["C:\\Users\\Me\\.agent\\projects"];
  expect(pathWithin("c:\\users\\me\\.agent\\projects\\p\\s.jsonl", roots)).toBe(true);
  expect(pathWithin("C:/Users/Me/.agent/projects/p/s.jsonl", roots)).toBe(true);
  expect(pathWithin("C:\\Users\\Me\\.agent\\projects", roots)).toBe(false);
  expect(pathWithin("C:\\Users\\Me\\.agent\\projectsX\\s.jsonl", roots)).toBe(false);
  expect(pathWithin("C:\\Users\\Me\\.agent\\projects\\..\\secrets", roots)).toBe(false);
  expect(pathWithin("C:\\Users\\Me\\.agent\\projects\\\\s.jsonl", roots)).toBe(false);
  expect(pathWithin("C:\\Users\\Me\\.agent\\projects\\p\\s.jsonl", ["/path/to/user/.agent/projects"])).toBe(false);
  expect(underHome("C:\\Users\\Me\\", "/.agent/projects")).toBe("C:\\Users\\Me\\.agent\\projects");
  expect(underHome("C:\\Users\\Me", ".agent/projects")).toBe("C:\\Users\\Me\\.agent\\projects");
  expect(baseName("C:\\Users\\Me\\.agent\\projects\\s.jsonl")).toBe("s.jsonl");
  expect(baseName("C:/Users/Me/s.jsonl")).toBe("s.jsonl");
  expect(dirName("C:\\Users\\Me\\.agent\\projects\\s.jsonl")).toBe("C:\\Users\\Me\\.agent\\projects");
  expect(scopedPath("C:\\work\\repo\\src\\a.ts", { cwd: "C:\\work\\repo", home: "C:\\Users\\Me" })).toEqual({ path: "src\\a.ts" });
  expect(scopedPath("c:\\work\\repo\\a.ts", { cwd: "C:\\Work\\Repo" })).toEqual({ path: "a.ts" });
  expect(scopedPath("C:\\Users\\Me\\notes.txt", { home: "C:\\Users\\Me" })).toEqual({ path: "~\\notes.txt", outside: true });
});

test("joinPath uses the base path's separators on POSIX and Windows", () => {
  expect(joinPath("/path/to/user", ".agent", "projects")).toBe("/path/to/user/.agent/projects");
  expect(joinPath("/", "a/b", "c")).toBe("/a/b/c");
  expect(joinPath("C:\\Users\\Me\\", "subagents", "a.jsonl")).toBe("C:\\Users\\Me\\subagents\\a.jsonl");
  expect(joinPath("C:/Users/Me", ".gemini/config", "hooks.json")).toBe("C:\\Users\\Me\\.gemini\\config\\hooks.json");
  expect(joinPath("\\\\server\\share", "dir", "file")).toBe("\\\\server\\share\\dir\\file");
  expect(joinPath("C:\\", "a")).toBe("C:\\a");
});

test("a record over the limit keeps its text and the images that fit", () => {
  const image = (char: string, size: number) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: char.repeat(size) } });
  const record = (...images: object[]) => utf8Encode(JSON.stringify({ text: "看这几张图", images, path: "/a/b.png" }));
  const images = (bytes: Uint8Array | undefined) => JSON.parse(utf8Decode(bytes!)).images.map((i: ReturnType<typeof image>) => i.source.data.length);
  const all = record(image("A", 6000), image("B", 9000), image("C", 5000));
  expect(trimRecord(all, all.length)).toBe(all);
  const some = trimRecord(all, 12_000);
  expect(images(some)).toEqual([6000, 0, 5000]);
  expect(JSON.parse(utf8Decode(some!))).toMatchObject({ text: "看这几张图", path: "/a/b.png" });
  expect(images(trimRecord(all, 1000))).toEqual([0, 0, 0]);
  // Short runs are not images, and text alone can be too long.
  expect(trimRecord(record(image("A", 4000)), 3000)).toBeUndefined();
  expect(trimRecord(utf8Encode(JSON.stringify({ text: "word ".repeat(2000) })), 3000)).toBeUndefined();
});
