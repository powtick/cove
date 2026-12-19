import { describe, expect, test } from "bun:test";
import { codePath, hrefPath, linkedFile, linkedResource, pickSuffixMatch, slug, suffixPath } from "../../design/fixtures/file-links.js";
import cases from "../../design/fixtures/file-links.json";

// The shared cases (design/fixtures/file-links.json); the iPhone checks the same ones in FileRulesTests.

type LinkSuite = {
  code: { yes: string[]; no: string[] };
  hrefs: (string | null)[][];
  resolve: { link: string; root?: string; home?: string; base?: string; path: string | null; line?: number; anchor?: string }[];
  resources: { url: string; root: string | null; base: string; path: string | null }[];
  suffixPaths: { link: string; base?: string; path: string | null }[];
  suffixMatches: { path: string; items: { path: string; kind: string }[]; kind: string; match?: string }[];
};

function checkSuite(suite: LinkSuite, platform?: string) {
  test("inline code is a file only when it is a path on its own", () => {
    for (const text of suite.code.yes) expect([text, codePath(text, platform)]).toEqual([text, text]);
    for (const text of suite.code.no) expect([text, codePath(text, platform)]).toEqual([text, null]);
  });

  test("Markdown destinations are files unless they name another scheme or host", () => {
    for (const [href, link] of suite.hrefs) expect([href, hrefPath(href ?? "", platform)]).toEqual([href, link ?? null]);
  });

  test("links resolve from the document, the session folder or the home, and stay inside", () => {
    for (const c of suite.resolve) {
      const got = linkedFile(c.link, c.root, c.home, c.base, platform);
      const want = c.path === null ? null : { path: c.path, line: c.line ?? 0, ...(c.anchor ? { anchor: c.anchor } : {}) };
      expect([c.link, got]).toEqual([c.link, want]);
    }
  });

  test("only relative folder links from a reply are eligible for suffix lookup", () => {
    for (const c of suite.suffixPaths) expect([c.link, c.base, suffixPath(c.link, c.base, platform)]).toEqual([c.link, c.base, c.path]);
  });

  test("suffix picks require whole segments on file candidates", () => {
    for (const c of suite.suffixMatches) {
      const want: ReturnType<typeof pickSuffixMatch> = c.kind === "one" ? { kind: "one", path: c.match ?? "" } : c.kind === "several" ? { kind: "several" } : { kind: "none" };
      expect([c.path, pickSuffixMatch(c.path, c.items, platform)]).toEqual([c.path, want]);
    }
  });

  test("what a document pulls in by itself stays in the session folder", () => {
    for (const c of suite.resources) expect([c.url, linkedResource(c.url, c.root ?? undefined, c.base, platform)]).toEqual([c.url, c.path]);
  });
}

describe("file links in replies and documents (POSIX)", () => {
  checkSuite(cases);

  test("headings anchor as on GitHub, repeats numbered in order", () => {
    const seen = new Map<string, number>();
    for (const [text, anchor] of cases.slugs) expect([text, slug(text ?? "", seen)]).toEqual([text, anchor]);
  });
});

describe("file links in replies and documents (Windows)", () => {
  checkSuite(cases.windows, "windows");
});
