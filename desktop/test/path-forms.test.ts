import { describe, expect, test } from "bun:test";
import {
  basenameFor as backendBasenameFor,
  dirnameFor as backendDirnameFor,
  isAbsolutePathFor as backendIsAbsolutePathFor,
  isPathWithinFor as backendIsPathWithinFor,
  joinPathFor as backendJoinPathFor,
  pathComparisonKey as backendPathComparisonKey,
  relativePathFor as backendRelativePathFor,
  sameNameFor as backendSameNameFor,
  samePathFor as backendSamePathFor,
} from "../../backend/src/shared/path-forms";
import {
  basenameFor,
  dirnameFor,
  displayNameFor,
  displayRelativePathFor,
  isAbsolutePathFor,
  isHomeRelativeFor,
  isPathWithinFor,
  joinPathFor,
  parentPathFor,
  pathComparisonKey,
  relativePathFor,
  sameNameFor,
  samePathFor,
} from "../../design/fixtures/path-forms.js";
import cases from "../../design/fixtures/path-forms.json";

// Shared path-forms table (design/fixtures/path-forms.json): checked against design/fixtures/path-forms.js,
// backend/src/shared/path-forms.ts (contract lockstep), and CoveKit's DevicePath in FileRulesTests.swift.

describe("shared path rules", () => {
  test("absolute path recognition matches the shared table and backend", () => {
    for (const c of cases.absolute) {
      expect([c.platform, c.path, isAbsolutePathFor(c.platform, c.path)]).toEqual([c.platform, c.path, c.expected]);
      expect([c.platform, c.path, backendIsAbsolutePathFor(c.platform, c.path)]).toEqual([c.platform, c.path, c.expected]);
    }
  });

  test("path equality and comparison keys fold case and separators only on Windows", () => {
    for (const c of cases.samePath) {
      expect([c.platform, c.a, c.b, samePathFor(c.platform, c.a, c.b)]).toEqual([c.platform, c.a, c.b, c.expected]);
      expect([c.platform, c.a, c.b, backendSamePathFor(c.platform, c.a, c.b)]).toEqual([c.platform, c.a, c.b, c.expected]);
      expect(pathComparisonKey(c.platform, c.a)).toBe(backendPathComparisonKey(c.platform, c.a));
    }
    expect(sameNameFor("windows", "Src", "src")).toBe(true);
    expect(sameNameFor("macos", "Src", "src")).toBe(false);
    expect(sameNameFor("windows", "Src", "src")).toBe(backendSameNameFor("windows", "Src", "src"));
  });

  test("containment matches the shared table and backend", () => {
    for (const c of cases.within) {
      expect([c.platform, c.candidate, c.root, isPathWithinFor(c.platform, c.candidate, c.root)]).toEqual([c.platform, c.candidate, c.root, c.expected]);
      expect([c.platform, c.candidate, c.root, backendIsPathWithinFor(c.platform, c.candidate, c.root)]).toEqual([c.platform, c.candidate, c.root, c.expected]);
    }
  });

  test("relative paths preserve POSIX backslashes and produce native separators for display", () => {
    for (const c of cases.relative) {
      const want = c.expected ?? undefined;
      const wantDisplay = c.display ?? undefined;
      expect([c.platform, c.target, relativePathFor(c.platform, c.root, c.target)]).toEqual([c.platform, c.target, want]);
      expect([c.platform, c.target, backendRelativePathFor(c.platform, c.root, c.target)]).toEqual([c.platform, c.target, want]);
      expect([c.platform, c.target, displayRelativePathFor(c.platform, c.root, c.target)]).toEqual([c.platform, c.target, wantDisplay]);
    }
  });

  test("joining uses the device platform separator and keeps POSIX backslashes intact", () => {
    for (const c of cases.join) {
      expect([c.platform, c.base, joinPathFor(c.platform, c.base, ...c.names)]).toEqual([c.platform, c.base, c.expected]);
      expect([c.platform, c.base, backendJoinPathFor(c.platform, c.base, ...c.names)]).toEqual([c.platform, c.base, c.expected]);
    }
    expect(joinPathFor("macos", "/work", "\\leading.txt")).toBe("/work/\\leading.txt");
  });

  test("basename, display name, dirname and parent match the shared table", () => {
    for (const c of cases.parts) {
      expect([c.platform, c.path, basenameFor(c.platform, c.path)]).toEqual([c.platform, c.path, c.basename]);
      expect([c.platform, c.path, displayNameFor(c.platform, c.path)]).toEqual([c.platform, c.path, c.displayName]);
      expect([c.platform, c.path, dirnameFor(c.platform, c.path)]).toEqual([c.platform, c.path, c.dirname]);
      expect([c.platform, c.path, parentPathFor(c.platform, c.path)]).toEqual([c.platform, c.path, c.parent]);
      expect([c.platform, c.path, backendBasenameFor(c.platform, c.path)]).toEqual([c.platform, c.path, c.basename]);
      expect([c.platform, c.path, backendDirnameFor(c.platform, c.path)]).toEqual([c.platform, c.path, c.dirname]);
    }
  });

  test("home detection obeys platform syntax", () => {
    expect(isHomeRelativeFor("macos", "~/notes.md")).toBe(true);
    expect(isHomeRelativeFor("macos", "~\\notes.md")).toBe(false);
    expect(isHomeRelativeFor("windows", "~/notes.md")).toBe(true);
    expect(isHomeRelativeFor("windows", "~\\notes.md")).toBe(true);
  });
});
