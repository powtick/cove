import { describe, expect, test } from "bun:test";
import { fileKind, LANGUAGE_NAMES, mayOpen } from "../../design/fixtures/file-kinds.js";
import cases from "../../design/fixtures/file-kinds.json";

// The shared cases (design/fixtures/file-kinds.json); the iPhone checks the same ones in FileKindTests.

describe("how the file page opens a file", () => {
  test("by whole name, extension, then first line", () => {
    for (const c of cases.cases) {
      const got = fileKind(c.name, { first: c.first, binary: c.binary });
      expect([c.name, got.view, got.language]).toEqual([c.name, c.view, c.language]);
      if (got.language) expect(LANGUAGE_NAMES[got.language]).toBeString();
    }
  });

  test("Open never hands programs, installers or running scripts to another app", () => {
    for (const [name, open] of cases.open) expect([name, mayOpen(String(name))]).toEqual([name, open]);
  });
});
