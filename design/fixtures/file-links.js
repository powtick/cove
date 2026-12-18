// @ts-check
/**
 * Which words in a reply or a document name a file on the session's device, and which file and line they name
 * (design/files.md §6). Paths come from structure first (tool calls, Markdown link destinations); in prose only an
 * inline code span that is a path on its own is one: never a word in a log or a code block. Both clients follow
 * these rules (the iPhone in Swift, `SessionFileLink`) and test them against file-links.json.
 */

import { extensionOf } from "./file-kinds.js";

/** Names that are files without an extension (when given with a folder or path start). */
const NAMED = new Set([
  "Dockerfile",
  "Containerfile",
  "Makefile",
  "GNUmakefile",
  "Justfile",
  "Gemfile",
  "Rakefile",
  "Podfile",
  "Brewfile",
  "Procfile",
  "Vagrantfile",
  "LICENSE",
  "README",
  "CHANGELOG",
]);

/** `:34`, `:34:5`, `#L34`, `#L34-L40`, `#L34C5` at the end: the line. */
const LINE = /(?::(\d+)(?::\d+)?|#L(\d+)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/;

/** Characters a path segment may hold: letters and digits of any script, and `_ @ . + - ( ) , ' ~ [ ]`. */
const SEGMENT = /^[\p{L}\p{N}\p{M}_@.+\-(),'~[\]]+$/u;

/** @param {string} segment */
const isSegment = (segment) => SEGMENT.test(segment) && !/^\.+$/.test(segment);

/**
 * The inline code span `text` as a file link (`src/chart.py:34`, `./README.md`, `~/notes/周报 2026.md`), or null
 * when it is a bare name or other code. A link needs a folder or a path start (`/`, `~/`, `./`, `../`); spaces are
 * part of a path only when only its last word has an extension, so `git add a.ts b.ts` stays code.
 * @param {string} text
 * @returns {string | null}
 */
export function codePath(text) {
  const value = text.trim();
  if (!value || value.length > 1024 || /[\0\\|&;<>$`"*?{}=\n\t]|:\/\//.test(value)) return null;
  const line = LINE.exec(value);
  const path = line ? value.slice(0, line.index) : value;
  if (!path || path.endsWith("/")) return null;
  const start = /^(?:~\/|\.{1,2}\/|\/)/.exec(path)?.[0] ?? "";
  const parts = path.slice(start.length).split("/");
  const last = parts.at(-1) ?? "";
  const folders = parts.slice(0, -1);
  if (!start && folders.length === 0) return null;
  for (const part of folders) {
    if (part === ".." && start !== "/") continue;
    if (!part.split(" ").every(isSegment)) return null;
  }
  const words = last.split(" ");
  if (!words.every(isSegment)) return null;
  if (path.includes(" ")) {
    if (words.slice(0, -1).some((w) => extensionOf(w) !== "") || folders.some((f) => f.split(" ").length > 1 && f.split(" ").some((w) => extensionOf(w) !== ""))) return null;
  }
  const ext = extensionOf(last);
  if (!ext && !NAMED.has(last)) return null;
  return value;
}

/**
 * A Markdown link destination as a file link, or null for anything else (web addresses, mail, other schemes,
 * another host's `file://`). Percent escapes are decoded; a `file:///` URL keeps its `#L34` or heading.
 * @param {string} href
 * @returns {string | null}
 */
export function hrefPath(href) {
  if (!href || href.length > 4096) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    if (!/^file:\/\/\/(?!\/)/i.test(href)) return null;
    try {
      const url = new URL(href);
      if (url.host || url.search) return null;
      return safe(decodeURIComponent(url.pathname)) && url.pathname !== "/" ? decodeURIComponent(url.pathname) + url.hash : null;
    } catch {
      return null;
    }
  }
  if (href.startsWith("//") || href.startsWith("?")) return null;
  let value;
  try {
    value = decodeURIComponent(href);
  } catch {
    return null;
  }
  if (!safe(value)) return null;
  if (value.startsWith("#")) return value.length > 1 ? value : null;
  const hash = value.indexOf("#");
  const path = hash < 0 ? value : value.slice(0, hash);
  if (!path || path.endsWith("/")) return null;
  return value;
}

/** @param {string} value */
const safe = (value) => !!value && !value.includes("\\") && !/[\0-\x1f\x7f]/.test(value);

/** @param {string} dir @param {string} rel */
function resolve(dir, rel) {
  const out = dir.split("/").filter(Boolean);
  for (const part of rel.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(part);
  }
  return `/${out.join("/")}`;
}

/** `path` is `dir` or inside it. @param {string} path @param {string} dir */
const inside = (path, dir) => dir === "/" || path === dir || path.startsWith(`${dir.replace(/\/$/, "")}/`);

/** @param {string} link */
function splitLink(link) {
  const lineMatch = LINE.exec(link);
  const line = Number(lineMatch?.[1] ?? lineMatch?.[2] ?? 0);
  let raw = lineMatch ? link.slice(0, lineMatch.index) : link;
  let anchor;
  const hash = raw.indexOf("#");
  if (hash >= 0) {
    anchor = raw.slice(hash + 1);
    raw = raw.slice(0, hash);
  }
  return { raw, line, anchor: anchor || undefined };
}

/** @param {string} raw */
function isRelativeFolderPath(raw) {
  if (!raw || raw.includes("\\") || raw.includes("\0")) return false;
  if (raw.startsWith("/") || raw.startsWith("~/") || raw.startsWith("./") || raw.startsWith("../") || /^file:/i.test(raw)) return false;
  const parts = raw.split("/");
  return parts.length >= 2 && parts.every((part) => !!part && part !== "." && part !== "..");
}

/**
 * The file a link names (from `codePath` or `hrefPath`), its line and its heading. A relative link starts at `base`
 * (the folder of the document it is in) or else at the session folder `root`, and may use `..` only while it stays
 * inside the session folder (inside `base`, for a document outside it); `~/` starts at the device's home. A heading
 * alone (`#install`) is in the document itself: path "" and only the anchor.
 * @param {string} link
 * @param {string | undefined} root
 * @param {string | undefined} home
 * @param {string} [base]
 * @returns {{ path: string, line: number, anchor?: string } | null}
 */
export function linkedFile(link, root, home, base) {
  if (!link || link.includes("\\") || link.includes("\0")) return null;
  const { raw, line, anchor } = splitLink(link);
  const extra = anchor ? { anchor } : {};
  if (!raw) return anchor ? { path: "", line, ...extra } : null;
  if (raw.startsWith("//")) return null;
  if (raw.startsWith("/")) {
    const path = resolve("/", raw);
    return path && path !== "/" ? { path, line, ...extra } : null;
  }
  if (raw.startsWith("~/")) {
    if (!home?.startsWith("/")) return null;
    const path = resolve(home, raw.slice(2));
    return path && inside(path, home) && path !== home ? { path, line, ...extra } : null;
  }
  const from = base?.startsWith("/") ? base : root;
  if (!from?.startsWith("/")) return null;
  const limit = root?.startsWith("/") && inside(from, root) ? root : from;
  const path = resolve(from, raw);
  if (!path || !inside(path, limit) || path === limit) return null;
  return { path, line, ...extra };
}

/**
 * The relative folder path of a reply link eligible for a fallback suffix lookup (design/files.md §6),
 * or null for document links (with `base`), bare names, explicit starts (`/`, `~/`, `./`, `../`, `file:`),
 * or empty / `.` / `..` segments.
 * @param {string} link
 * @param {string} [base]
 * @returns {string | null}
 */
export function suffixPath(link, base) {
  if (base || !link || link.includes("\\") || link.includes("\0")) return null;
  const { raw } = splitLink(link);
  return isRelativeFolderPath(raw) ? raw : null;
}

/**
 * Picks the unique file among `fs/search` candidates whose absolute path ends with `"/" + path`
 * (exact case, whole path segments, `kind === "file"`).
 * @param {string} path
 * @param {readonly { path: string, kind: string }[]} items
 * @returns {{ kind: "one", path: string } | { kind: "none" } | { kind: "several" }}
 */
export function pickSuffixMatch(path, items) {
  if (!isRelativeFolderPath(path)) return { kind: "none" };
  const tail = `/${path}`;
  /** @type {string | null} */
  let matched = null;
  for (const item of items) {
    if (item.kind !== "file" || !item.path.startsWith("/") || !item.path.endsWith(tail)) continue;
    if (matched === null) matched = item.path;
    else if (item.path !== matched) return { kind: "several" };
  }
  return matched === null ? { kind: "none" } : { kind: "one", path: matched };
}

/**
 * The file a document pulls in by itself (a Markdown picture, an HTML page's picture or style sheet, a style sheet's
 * `url()`), as written there: percent escapes once, `?query` and `#fragment` dropped. Unlike a link the user taps,
 * it stays in the session folder `root`: a path starting with `/` is from the session folder (`/img/a.png` is
 * `root/img/a.png`), anything else from `base` (the document's or style sheet's folder), and `..` may climb only
 * while it stays inside. Addresses (`file:`, `https:`, `//host`), `~/` and anything that leaves the folder are null.
 * @param {string} url
 * @param {string | undefined} root
 * @param {string} base
 * @returns {string | null}
 */
export function linkedResource(url, root, base) {
  if (!url || url.length > 4096 || !root?.startsWith("/") || !base?.startsWith("/") || !inside(base, root)) return null;
  const raw = url.trim().split(/[?#]/, 1)[0] ?? "";
  if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//") || raw.startsWith("~")) return null;
  let value;
  try {
    value = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!safe(value) || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//") || value.startsWith("~")) return null;
  const path = value.startsWith("/") ? resolve(root, value.slice(1)) : resolve(base, value);
  return path && inside(path, root) && path !== root ? path : null;
}

/**
 * GitHub's heading anchor: lowercased, punctuation dropped (letters of any script kept), spaces to `-`; repeats get
 * `-1`, `-2`, … in document order. `seen` carries the count across one document.
 * @param {string} text
 * @param {Map<string, number>} [seen]
 */
export function slug(text, seen) {
  const base = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/\s/g, "-");
  if (!seen) return base;
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return n === 0 ? base : `${base}-${n}`;
}
