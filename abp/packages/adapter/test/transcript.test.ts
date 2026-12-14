import { expect, test } from "bun:test";
import { utf8Decode, utf8Encode } from "@agent-bridge/protocol";

import { pathWithin, recordDigest, splitLines, transcriptAccepts, underHome } from "../src/index.js";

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
