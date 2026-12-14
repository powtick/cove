import { expect, test } from "bun:test";

import { bounded, scopedPath } from "../src/index.js";

test("a bounded text keeps its size in UTF-8 bytes, and says when the agent cut it", () => {
  expect(bounded("é1")).toEqual({ text: "é1", bytes: 3 });
  expect(bounded("start", "agent")).toEqual({ text: "start", bytes: 5, truncated: "agent" });
});

test("paths: relative inside the working directory, ~ for the home directory outside it", () => {
  const scope = { cwd: "/path/to/repo/", home: "/path/to/user" };
  expect(scopedPath("/path/to/repo/src/a.ts", scope)).toEqual({ path: "src/a.ts" });
  expect(scopedPath("/path/to/repo", scope)).toEqual({ path: "." });
  expect(scopedPath("/path/to/user/.claude/plans/p.md", scope)).toEqual({ path: "~/.claude/plans/p.md", outside: true });
  expect(scopedPath("/etc/hosts", scope)).toEqual({ path: "/etc/hosts", outside: true });
  expect(scopedPath("notes.txt", {})).toEqual({ path: "notes.txt" });
});
