import { describe, expect, test } from "bun:test";
import { codePath, hrefPath, linkedFile, linkedResource, pickSuffixMatch, slug, suffixPath } from "../../design/fixtures/file-links.js";
import cases from "../../design/fixtures/file-links.json";

// The shared cases (design/fixtures/file-links.json); the iPhone checks the same ones in FileRulesTests.

describe("file links in replies and documents", () => {
  test("inline code is a file only when it is a path on its own", () => {
    for (const text of cases.code.yes) expect([text, codePath(text)]).toEqual([text, text]);
    for (const text of cases.code.no) expect([text, codePath(text)]).toEqual([text, null]);
  });

  test("Markdown destinations are files unless they name another scheme or host", () => {
    for (const [href, link] of cases.hrefs) expect([href, hrefPath(href ?? "")]).toEqual([href, link ?? null]);
  });

  test("links resolve from the document, the session folder or the home, and stay inside", () => {
    for (const c of cases.resolve) {
      const got = linkedFile(c.link, c.root, c.home, c.base);
      const want = c.path === null ? null : { path: c.path, line: c.line, ...(c.anchor ? { anchor: c.anchor } : {}) };
      expect([c.link, got]).toEqual([c.link, want]);
    }
  });

  test("only relative folder links from a reply are eligible for suffix lookup", () => {
    for (const c of cases.suffixPaths) expect([c.link, c.base, suffixPath(c.link, c.base)]).toEqual([c.link, c.base, c.path]);
  });

  test("suffix picks require exact-case whole segments on file candidates", () => {
    for (const c of cases.suffixMatches) {
      const want: ReturnType<typeof pickSuffixMatch> = c.kind === "one" ? { kind: "one", path: c.match ?? "" } : c.kind === "several" ? { kind: "several" } : { kind: "none" };
      expect([c.path, pickSuffixMatch(c.path, c.items)]).toEqual([c.path, want]);
    }
  });

  test("what a document pulls in by itself stays in the session folder", () => {
    for (const c of cases.resources) expect([c.url, linkedResource(c.url, c.root ?? undefined, c.base)]).toEqual([c.url, c.path]);
  });

  test("headings anchor as on GitHub, repeats numbered in order", () => {
    const seen = new Map<string, number>();
    for (const [text, anchor] of cases.slugs) expect([text, slug(text ?? "", seen)]).toEqual([text, anchor]);
  });
});
