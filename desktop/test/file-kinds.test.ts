import { describe, expect, test } from "bun:test";
import { FILE_LIMITS, fileKind, LANGUAGE_NAMES, mayOpen } from "../../design/fixtures/file-kinds.js";
import cases from "../../design/fixtures/file-kinds.json";

// The shared cases (design/fixtures/file-kinds.json); the iPhone checks the same ones in FileRulesTests.

describe("how the file page opens a file", () => {
  test("by whole name, extension, then first line", () => {
    for (const c of cases.cases) {
      const got = fileKind(c.name, { first: c.first, binary: c.binary });
      expect([c.name, got.view, got.language]).toEqual([c.name, c.view, c.language]);
      if (got.language) expect(LANGUAGE_NAMES[got.language]).toBeString();
    }
  });

  test("the file page's limits are the shared ones", () => {
    expect(JSON.parse(JSON.stringify(FILE_LIMITS))).toEqual(cases.limits);
  });

  test("Open never hands programs, installers or running scripts to another app", () => {
    for (const [name, open] of cases.open) expect([name, mayOpen(String(name))]).toEqual([name, open]);
  });

  test("Windows paths split on backslash only when the device platform is Windows", () => {
    expect(fileKind("C:\\work\\Dockerfile", { platform: "windows" })).toEqual({ view: "text", language: "dockerfile" });
    expect(fileKind("C:\\dir.v1\\README", { platform: "windows" })).toEqual({ view: "text", language: null });
    expect(fileKind("C:\\work\\.env.local", { platform: "windows" })).toEqual({ view: "text", language: "shell" });
    expect(fileKind("/work/a\\Dockerfile", { platform: "macos" })).toEqual({ view: "text", language: null });
  });
});
