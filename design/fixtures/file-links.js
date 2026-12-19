// @ts-check
/**
 * Which words in a reply or a document name a file on the session's device, and which file and line they name
 * (design/files.md §6). Paths come from structure first (tool calls, Markdown link destinations); in prose only an
 * inline code span that is a path on its own is one: never a word in a log or a code block. Both clients follow
 * these rules (the iPhone in Swift, `FileLinks`) and test them against file-links.json. Every path rule is keyed
 * by the session device's platform (POSIX by default; Windows when `"windows"` / `"win32"`).
 */

import { extensionOf } from "./file-kinds.js";
import { formatAbsolutePath, isAbsolutePathFor, isPathWithinFor, isWindowsPlatform, parseAbsolutePath, pathComparisonKey, resolveRelativePathFor, samePathFor } from "./path-forms.js";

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

/** @param {string} path */
function windowsCodeStart(path) {
  const extDrive = /^\\\\\?\\[A-Za-z]:[\\/]/.exec(path);
  if (extDrive) return { start: extDrive[0], abs: true };
  const extUnc = /^\\\\\?\\UNC\\([^\\/]+)\\([^\\/]+)\\/i.exec(path);
  if (extUnc && isSegment(extUnc[1] ?? "") && isSegment(extUnc[2] ?? "")) return { start: extUnc[0], abs: true };
  const drive = /^[A-Za-z]:[\\/]/.exec(path);
  if (drive) return { start: drive[0], abs: true };
  const unc = /^\\\\([^\\/]+)\\([^\\/]+)\\/.exec(path);
  if (unc && isSegment(unc[1] ?? "") && isSegment(unc[2] ?? "")) return { start: unc[0], abs: true };
  const rel = /^(?:~[\\/]|\.{1,2}[\\/])/.exec(path);
  if (rel) return { start: rel[0], abs: false };
  return { start: "", abs: false };
}

/** @param {string} path @param {boolean} windows */
function codeStartFor(path, windows) {
  if (windows) return windowsCodeStart(path);
  const start = /^(?:~\/|\.{1,2}\/|\/)/.exec(path)?.[0] ?? "";
  return { start, abs: start === "/" };
}

/** @param {string} path @param {readonly string[]} folders @param {readonly string[]} words */
function validCodeSpaces(path, folders, words) {
  if (!path.includes(" ")) return true;
  if (words.slice(0, -1).some((w) => extensionOf(w) !== "")) return false;
  return !folders.some((f) => f.split(" ").length > 1 && f.split(" ").some((w) => extensionOf(w) !== ""));
}

/**
 * The inline code span `text` as a file link (`src/chart.py:34`, `./README.md`, `~/notes/周报 2026.md`), or null
 * when it is a bare name or other code. A link needs a folder or a path start (`/`, `~/`, `./`, `../` on POSIX;
 * drive letters, UNC, `~\`, `~/`, `.\`, `./`, `..\`, `../` on Windows); spaces are part of a path only when only
 * its last word has an extension, so `git add a.ts b.ts` stays code.
 * @param {string} text
 * @param {string} [platform]
 * @returns {string | null}
 */
export function codePath(text, platform) {
  const windows = isWindowsPlatform(platform);
  const value = text.trim();
  const bad = windows ? /[\0|&;<>$`"*?{}=\n\t]|:\/\// : /[\0\\|&;<>$`"*?{}=\n\t]|:\/\//;
  const checked = windows && value.startsWith("\\\\?\\") ? value.slice(4) : value;
  if (!value || value.length > 1024 || bad.test(checked)) return null;
  const line = LINE.exec(value);
  const path = line ? value.slice(0, line.index) : value;
  if (!path || (windows ? /[\\/]$/.test(path) : path.endsWith("/"))) return null;
  const { start, abs } = codeStartFor(path, windows);
  if (windows && !start && /^[\\/]/.test(path)) return null;
  const rest = path.slice(start.length);
  const parts = windows ? rest.split(/[\\/]/) : rest.split("/");
  const last = parts.at(-1) ?? "";
  const folders = parts.slice(0, -1);
  if (!start && folders.length === 0) return null;
  for (const part of folders) {
    if (part === ".." && !abs) continue;
    if (!part.split(" ").every(isSegment)) return null;
  }
  const words = last.split(" ");
  if (!words.every(isSegment) || !validCodeSpaces(path, folders, words)) return null;
  const ext = extensionOf(last);
  if (!ext && !NAMED.has(last)) return null;
  return value;
}

/** @param {string} value @param {boolean} windows */
const safe = (value, windows) => !!value && (windows || !value.includes("\\")) && !/[\0-\x1f\x7f]/.test(value);

/** @param {string} href @param {boolean} windows */
function fileUrlPath(href, windows) {
  if (!/^file:\/\/\/(?!\/)/i.test(href)) return null;
  try {
    const url = new URL(href);
    if (url.host || url.search) return null;
    const decoded = decodeURIComponent(url.pathname);
    if (!safe(decoded, windows) || decoded === "/") return null;
    if (!windows) return decoded + url.hash;
    if (!/^\/[A-Za-z]:[\\/]/.test(decoded)) return null;
    const winPath = decoded.slice(1).replace(/\//g, "\\");
    if (/^[A-Za-z]:\\$/.test(winPath) || winPath.endsWith("\\")) return null;
    return winPath + url.hash;
  } catch {
    return null;
  }
}

/**
 * A Markdown link destination as a file link, or null for anything else (web addresses, mail, other schemes,
 * another host's `file://`). Percent escapes are decoded; a `file:///` URL keeps its `#L34` or heading.
 * @param {string} href
 * @param {string} [platform]
 * @returns {string | null}
 */
export function hrefPath(href, platform) {
  const windows = isWindowsPlatform(platform);
  if (!href || href.length > 4096) return null;
  const isWindowsDrive = windows && /^[A-Za-z]:[\\/]/.test(href);
  if (!isWindowsDrive && /^[a-z][a-z0-9+.-]*:/i.test(href)) return fileUrlPath(href, windows);
  if (href.startsWith("//") || href.startsWith("?")) return null;
  let value;
  try {
    value = decodeURIComponent(href);
  } catch {
    return null;
  }
  if (!safe(value, windows)) return null;
  if (value.startsWith("#")) return value.length > 1 ? value : null;
  const hash = value.indexOf("#");
  const path = hash < 0 ? value : value.slice(0, hash);
  if (!path || (windows ? /[\\/]$/.test(path) : path.endsWith("/"))) return null;
  if (windows && (isWindowsRootOnly(path) || path.startsWith("//") || ((path.startsWith("/") || path.startsWith("\\")) && !isAbsolutePathFor("windows", path)))) return null;
  return value;
}

/** @param {string} path */
function isWindowsRootOnly(path) {
  const parsed = parseAbsolutePath("windows", path);
  if (parsed) return parsed.segments.length === 0;
  return /^\\\\[^\\/]+$/.test(path) || /^[A-Za-z]:$/.test(path);
}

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

/** @param {string} raw @param {boolean} windows */
function relativeFolderParts(raw, windows) {
  if (!raw || (!windows && raw.includes("\\")) || raw.includes("\0")) return null;
  if (raw.startsWith("/") || raw.startsWith("~/") || raw.startsWith("./") || raw.startsWith("../") || /^file:/i.test(raw)) return null;
  if (windows && (raw.startsWith("\\") || raw.startsWith("~\\") || raw.startsWith(".\\") || raw.startsWith("..\\") || /^[A-Za-z]:/.test(raw))) return null;
  const parts = windows ? raw.split(/[\\/]/) : raw.split("/");
  return parts.length >= 2 && parts.every((part) => !!part && part !== "." && part !== "..") ? parts : null;
}

/**
 * The file a link names (from `codePath` or `hrefPath`), its line and its heading. A relative link starts at `base`
 * (the folder of the document it is in) or else at the session folder `root`, and may use `..` only while it stays
 * inside the session folder (inside `base`, for a document outside it); `~/` (and `~\` on Windows) starts at the
 * device's home. A heading alone (`#install`) is in the document itself: path "" and only the anchor.
 * @param {string} link
 * @param {string | undefined} root
 * @param {string | undefined} home
 * @param {string} [base]
 * @param {string} [platform]
 * @returns {{ path: string, line: number, anchor?: string } | null}
 */
export function linkedFile(link, root, home, base, platform) {
  const windows = isWindowsPlatform(platform);
  if (!link || (!windows && link.includes("\\")) || link.includes("\0")) return null;
  const { raw, line, anchor } = splitLink(link);
  const extra = anchor ? { anchor } : {};
  if (!raw) return anchor ? { path: "", line, ...extra } : null;
  if (raw.startsWith("//")) return null;
  if (isAbsolutePathFor(platform, raw)) {
    const parsed = parseAbsolutePath(platform, raw, true);
    if (!parsed || parsed.segments.length === 0) return null;
    return { path: formatAbsolutePath(parsed), line, ...extra };
  }
  if (raw.startsWith("~/") || (windows && raw.startsWith("~\\"))) {
    if (!home || !isAbsolutePathFor(platform, home)) return null;
    const path = resolveRelativePathFor(platform, home, raw.slice(2), true);
    return path && isPathWithinFor(platform, path, home) && !samePathFor(platform, path, home) ? { path, line, ...extra } : null;
  }
  if (windows && (/^[\\/]/.test(raw) || /^[A-Za-z]:/.test(raw))) return null;
  const from = base && isAbsolutePathFor(platform, base) ? base : root;
  if (!from || !isAbsolutePathFor(platform, from)) return null;
  const limit = root && isAbsolutePathFor(platform, root) && isPathWithinFor(platform, from, root) ? root : from;
  const path = resolveRelativePathFor(platform, from, raw, true);
  if (!path || !isPathWithinFor(platform, path, limit) || samePathFor(platform, path, limit)) return null;
  return { path, line, ...extra };
}

/**
 * The relative folder path of a reply link eligible for a fallback suffix lookup (design/files.md §6),
 * or null for document links (with `base`), bare names, explicit starts (`/`, `~/`, `./`, `../`, `file:`,
 * or Windows drive / UNC / `\` starts), or empty / `.` / `..` segments. Normalized to `/` so it matches
 * `fs/search` queries on every platform.
 * @param {string} link
 * @param {string} [base]
 * @param {string} [platform]
 * @returns {string | null}
 */
export function suffixPath(link, base, platform) {
  const windows = isWindowsPlatform(platform);
  if (base || !link || (!windows && link.includes("\\")) || link.includes("\0")) return null;
  const { raw } = splitLink(link);
  const parts = relativeFolderParts(raw, windows);
  return parts ? parts.join("/") : null;
}

/**
 * Picks the unique file among `fs/search` candidates whose absolute path ends with the given relative folder
 * path (whole path segments, `kind === "file"`; exact case on POSIX, case-insensitive and either separator on
 * Windows).
 * @param {string} path
 * @param {readonly { path: string, kind: string }[]} items
 * @param {string} [platform]
 * @returns {{ kind: "one", path: string } | { kind: "none" } | { kind: "several" }}
 */
export function pickSuffixMatch(path, items, platform) {
  const windows = isWindowsPlatform(platform);
  const parts = relativeFolderParts(path, windows);
  if (!parts) return { kind: "none" };
  const want = windows ? parts.map((p) => p.toLowerCase()) : parts;
  /** @type {string | null} */
  let matched = null;
  /** @type {string | null} */
  let matchedKey = null;
  for (const item of items) {
    if (item.kind !== "file") continue;
    const parsed = parseAbsolutePath(platform, item.path);
    if (!parsed || parsed.segments.length < want.length) continue;
    const tail = parsed.segments.slice(parsed.segments.length - want.length);
    const same = tail.every((seg, i) => (windows ? seg.toLowerCase() : seg) === want[i]);
    if (!same) continue;
    const key = pathComparisonKey(platform, item.path);
    if (matched === null) {
      matched = item.path;
      matchedKey = key;
    } else if (key !== matchedKey) return { kind: "several" };
  }
  return matched === null ? { kind: "none" } : { kind: "one", path: matched };
}

/**
 * The file a document pulls in by itself (a Markdown picture, an HTML page's picture or style sheet, a style sheet's
 * `url()`), as written there: percent escapes once, `?query` and `#fragment` dropped. Unlike a link the user taps,
 * it stays in the session folder `root`: a path starting with `/` is from the session folder (`/img/a.png` is
 * `root/img/a.png`), anything else from `base` (the document's or style sheet's folder), and `..` may climb only
 * while it stays inside. Addresses (`file:`, `https:`, `//host`, Windows drives/UNC), `~/` and anything that leaves
 * the folder are null.
 * @param {string} url
 * @param {string | undefined} root
 * @param {string} base
 * @param {string} [platform]
 * @returns {string | null}
 */
export function linkedResource(url, root, base, platform) {
  const windows = isWindowsPlatform(platform);
  if (!url || url.length > 4096 || !root || !base) return null;
  if (!isAbsolutePathFor(platform, root) || !isAbsolutePathFor(platform, base) || !isPathWithinFor(platform, base, root)) return null;
  const raw = url.trim().split(/[?#]/, 1)[0] ?? "";
  if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//") || raw.startsWith("~") || (windows && raw.startsWith("\\\\"))) return null;
  let value;
  try {
    value = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!safe(value, windows) || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//") || value.startsWith("~") || (windows && value.startsWith("\\\\"))) return null;
  const fromRoot = value.startsWith("/") || (windows && value.startsWith("\\"));
  const path = fromRoot ? resolveRelativePathFor(platform, root, value.slice(1), true) : resolveRelativePathFor(platform, base, value, true);
  return path && isPathWithinFor(platform, path, root) && !samePathFor(platform, path, root) ? path : null;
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
