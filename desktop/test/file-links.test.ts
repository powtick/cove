import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { codePath, hrefPath, linkedFile, linkedResource, mayBeFolder, pickSuffixMatch, slug, suffixPath, textPaths } from "../../design/fixtures/file-links.js";
import cases from "../../design/fixtures/file-links.json";
import { closeOpen, REMARK_PLUGINS } from "../src/renderer/src/md/dialect";
import { linkTextPaths } from "../src/renderer/src/md/plain-paths";

// The shared cases (design/fixtures/file-links.json); the iPhone checks the same ones in FileRulesTests.

type LinkSuite = {
  code: { yes: string[]; no: string[] };
  text: { text: string; links: string[]; live?: boolean }[];
  markdown: { source: string; links: string[]; live?: boolean }[];
  mayBeFolder: { yes: string[]; no: string[] };
  hrefs: (string | null)[][];
  resolve: { link: string; root?: string; home?: string; base?: string; path: string | null; line?: number; anchor?: string; folder?: true }[];
  resources: { url: string; root: string | null; base: string; path: string | null }[];
  suffixPaths: { link: string; base?: string; path: string | null }[];
  suffixMatches: { path: string; items: { path: string; kind: string }[]; kind: string; match?: string }[];
};

/** The paths in the plain text of `source`, drawn as the conversation draws it, and the text without its marks. */
function drawnPaths(source: string, platform: string | undefined, live: boolean) {
  const links: string[] = [];
  // On Windows a `\` that ends a line is drawn.
  const kept = platform ? source.replace(/\\(\r?\n)/g, "\\\\\\$1") : source;
  const draw = (linked: boolean) =>
    renderToStaticMarkup(
      createElement(
        ReactMarkdown,
        {
          remarkPlugins: REMARK_PLUGINS,
          rehypePlugins: linked ? [[linkTextPaths, { platform, live }]] : [],
          components: {
            a: ({ node, children }) => {
              const path = node?.properties.dataPath;
              if (typeof path === "string") links.push(path);
              return children;
            },
          },
        },
        live ? closeOpen(linked ? source : kept) : linked ? source : kept,
      ),
    ).replace(/<\/?a\b[^>]*>/g, "");
  return { drawn: draw(true), before: draw(false), links };
}

function checkSuite(suite: LinkSuite, platform?: string) {
  test("a full path in plain text is a link where it stands alone", () => {
    for (const c of suite.text) {
      const found = textPaths(c.text, platform, c.live);
      expect([c.text, found.map((f) => f.link)]).toEqual([c.text, c.links]);
      expect(found.map((f) => c.text.slice(f.start, f.end))).toEqual(c.links);
    }
  });

  test("Markdown links the paths of its plain text only, and reads as before", () => {
    for (const c of suite.markdown) {
      const got = drawnPaths(c.source, platform, c.live === true);
      expect([c.source, got.links]).toEqual([c.source, c.links]);
      expect(got.drawn).toBe(got.before);
    }
  });

  test("a name without an extension may be a folder", () => {
    for (const path of suite.mayBeFolder.yes) expect([path, mayBeFolder(path, platform)]).toEqual([path, true]);
    for (const path of suite.mayBeFolder.no) expect([path, mayBeFolder(path, platform)]).toEqual([path, false]);
  });

  test("inline code is a file or a folder only when it is a path on its own", () => {
    for (const text of suite.code.yes) expect([text, codePath(text, platform)]).toEqual([text, text]);
    for (const text of suite.code.no) expect([text, codePath(text, platform)]).toEqual([text, null]);
  });

  test("Markdown destinations are files or folders unless they name another scheme or host", () => {
    for (const [href, link] of suite.hrefs) expect([href, hrefPath(href ?? "", platform)]).toEqual([href, link ?? null]);
  });

  test("links resolve from the document, the session folder or the home, and stay inside", () => {
    for (const c of suite.resolve) {
      const got = linkedFile(c.link, c.root, c.home, c.base, platform);
      const want: ReturnType<typeof linkedFile> = c.path === null ? null : { path: c.path, line: c.line ?? 0, ...(c.anchor ? { anchor: c.anchor } : {}), ...(c.folder ? { folder: c.folder } : {}) };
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
  checkSuite(cases as LinkSuite);

  test("headings anchor as on GitHub, repeats numbered in order", () => {
    const seen = new Map<string, number>();
    for (const [text, anchor] of cases.slugs) expect([text, slug(text ?? "", seen)]).toEqual([text, anchor]);
  });
});

describe("file links in replies and documents (Windows)", () => {
  checkSuite(cases.windows as LinkSuite, "windows");
});
