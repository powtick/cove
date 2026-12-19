// Pure platform-keyed path syntax, containment, relative and join rules.
import { expect, test } from "bun:test";

import {
  basenameFor,
  dirnameFor,
  isAbsolutePathAnyPlatform,
  isAbsolutePathFor,
  isPathWithinFor,
  joinPathFor,
  joinRelativePathFor,
  pathComparisonKey,
  relativePathFor,
  sameNameFor,
  samePathFor,
} from "../../src/shared/path-forms.js";

test("absolute path rules follow the platform's syntax", () => {
  expect(isAbsolutePathFor("linux", "/home/me")).toBe(true);
  expect(isAbsolutePathFor("darwin", "relative/path")).toBe(false);
  expect(isAbsolutePathFor("win32", "C:\\Users\\Me")).toBe(true);
  expect(isAbsolutePathFor("win32", "c:/users/me")).toBe(true);
  expect(isAbsolutePathFor("win32", "\\\\server\\share\\file")).toBe(true);
  expect(isAbsolutePathFor("win32", "\\\\?\\C:\\Users\\Me")).toBe(true);
  expect(isAbsolutePathFor("win32", "\\\\?\\UNC\\server\\share\\file")).toBe(true);
  expect(isAbsolutePathFor("win32", "C:relative")).toBe(false);
  expect(isAbsolutePathFor("win32", "\\rooted-but-not-drive")).toBe(false);
  expect(isAbsolutePathFor("win32", "/home/me")).toBe(false);
  expect(isAbsolutePathFor("linux", "C:\\Users\\Me")).toBe(false);
  expect(isAbsolutePathAnyPlatform("C:\\Users\\Me")).toBe(true);
  expect(isAbsolutePathAnyPlatform("/home/me")).toBe(true);
  expect(isAbsolutePathAnyPlatform("relative")).toBe(false);
  expect(isAbsolutePathAnyPlatform("C:\\Users\\me\0")).toBe(false);
});

test("containment on Windows is case-insensitive and accepts either separator", () => {
  expect(isPathWithinFor("win32", "C:\\Users\\Me\\project\\src", "c:/users/me/project")).toBe(true);
  expect(isPathWithinFor("win32", "C:\\Users\\Me\\project", "C:\\Users\\Me\\project")).toBe(true);
  expect(isPathWithinFor("win32", "C:\\Users\\Me\\project2", "C:\\Users\\Me\\project")).toBe(false);
  expect(isPathWithinFor("win32", "D:\\Users\\Me\\project", "C:\\Users\\Me\\project")).toBe(false);
  expect(isPathWithinFor("win32", "\\\\server\\share\\dir\\a", "\\\\SERVER\\Share")).toBe(true);
  expect(isPathWithinFor("win32", "\\\\server\\shareX\\a", "\\\\server\\share")).toBe(false);
  expect(isPathWithinFor("linux", "/home/me/project/src", "/home/me/project")).toBe(true);
  expect(isPathWithinFor("linux", "/home/me/Project/src", "/home/me/project")).toBe(false);
  expect(isPathWithinFor("win32", "C:\\Users\\Me\\project\\..\\secret", "C:\\Users\\Me\\project")).toBe(false);
});

test("relative paths use the device platform and reject paths outside the root", () => {
  expect(relativePathFor("win32", "C:\\Users\\Me\\Project", "c:/users/me/project/src/pkg")).toBe("src/pkg");
  expect(relativePathFor("win32", "C:\\Users\\Me\\Project", "C:\\Users\\Me\\Project")).toBe("");
  expect(relativePathFor("win32", "C:\\Users\\Me\\Project", "D:\\Users\\Me\\Project")).toBeUndefined();
  expect(relativePathFor("win32", "C:\\Users\\Me\\Project", "/home/me/project")).toBeUndefined();
  expect(relativePathFor("linux", "/work/project", "/work/project/src")).toBe("src");
  expect(relativePathFor("linux", "/work/project", "/work/other")).toBeUndefined();
});

test("joins, names and comparison keys follow the platform", () => {
  expect(joinPathFor("linux", "/home/me", ".cove", "node")).toBe("/home/me/.cove/node");
  expect(joinPathFor("linux", "/", "a")).toBe("/a");
  expect(joinPathFor("win32", "C:\\Users\\Me", "proj")).toBe("C:\\Users\\Me\\proj");
  expect(joinPathFor("win32", "C:\\", "proj")).toBe("C:\\proj");
  expect(joinPathFor("win32", "C:/Users/Me", "proj")).toBe("C:\\Users\\Me\\proj");
  expect(joinPathFor("win32", "\\\\server\\share", "proj")).toBe("\\\\server\\share\\proj");
  expect(joinPathFor("win32", "/tmp/home", "proj")).toBe("/tmp/home/proj");
  expect(joinRelativePathFor("win32", "C:\\Repo", "src/app.ts")).toBe("C:\\Repo\\src\\app.ts");
  expect(basenameFor("win32", "C:\\Users\\Me\\a.txt")).toBe("a.txt");
  expect(basenameFor("win32", "C:\\")).toBe("");
  expect(basenameFor("win32", "\\\\server\\share")).toBe("");
  expect(basenameFor("win32", "\\\\server\\share\\a.txt")).toBe("a.txt");
  expect(basenameFor("linux", "/home/me/a.txt")).toBe("a.txt");
  expect(dirnameFor("win32", "C:\\Users\\Me\\a.txt")).toBe("C:\\Users\\Me");
  expect(dirnameFor("win32", "C:\\")).toBe("C:\\");
  expect(dirnameFor("win32", "C:\\a")).toBe("C:\\");
  expect(dirnameFor("win32", "\\\\server\\share")).toBe("\\\\server\\share");
  expect(dirnameFor("win32", "\\\\server\\share\\dir\\a.txt")).toBe("\\\\server\\share\\dir");
  expect(basenameFor("win32", "\\\\?\\C:\\Users\\a.txt")).toBe("a.txt");
  expect(basenameFor("win32", "\\\\?\\UNC\\server\\share")).toBe("");
  expect(dirnameFor("win32", "\\\\?\\C:\\Users")).toBe("C:\\");
  expect(dirnameFor("win32", "\\\\?\\C:\\")).toBe("C:\\");
  expect(dirnameFor("linux", "/a")).toBe("/");
  expect(dirnameFor("linux", "/")).toBe("/");
  expect(dirnameFor("linux", "a")).toBe("");
  expect(pathComparisonKey("win32", "C:\\Users\\Me\\A.TXT")).toBe(pathComparisonKey("win32", "c:/users/me/a.txt"));
  expect(samePathFor("linux", "/tmp/A", "/tmp/a")).toBe(false);
  expect(sameNameFor("win32", "Feature", "feature")).toBe(true);
  expect(sameNameFor("linux", "Feature", "feature")).toBe(false);
});
