// @ts-check
/**
 * Which words in a reply or a document name a file or a folder on the session's device, and which one and which line
 * they name (design/files.md §6). Paths come from structure first (tool calls, Markdown link destinations); in prose
 * an inline code span that is a path on its own is one (`codePath`), and so is a full path that stands alone in plain
 * text (`textPaths`): never a word in a log or a code block. A path that ends in the separator names a folder. Both
 * clients follow these rules (the iPhone in Swift, `FileLinks`) and test them against file-links.json. Every path
 * rule is keyed by the session device's platform (POSIX by default; Windows when `"windows"` / `"win32"`).
 */

import { extensionOf } from "./file-kinds.js";
import { basenameFor, formatAbsolutePath, isAbsolutePathFor, isPathWithinFor, isWindowsPlatform, parseAbsolutePath, pathComparisonKey, resolveRelativePathFor, samePathFor } from "./path-forms.js";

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
const LINE_AHEAD = new RegExp(`^${LINE.source.slice(0, -1)}`);
/** How far past a path in plain text its line is looked for. */
const LINE_WINDOW = 64;
/** The longest path a link takes from text. */
const MAX_PATH = 1024;

/** Characters a path segment may hold: letters and digits of any script, and `_ @ . + - ( ) , ' ~ [ ]`. */
const SEGMENT = /^[\p{L}\p{N}\p{M}_@.+\-(),'~[\]]+$/u;

/** @param {string} segment */
const isSegment = (segment) => SEGMENT.test(segment) && !/^\.+$/.test(segment);

/** The path ends in the platform's separator. @param {string} path @param {boolean} windows */
const endsInSeparator = (path, windows) => path.endsWith("/") || (windows && path.endsWith("\\"));

/** @param {string} path @param {boolean} windows */
const splitPath = (path, windows) => path.split(windows ? /[\\/]/ : "/");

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

/** A command and what it works on (`cd docs/architecture/`, `/review src/a.ts`): a space in the first name after no
 * start or the root. @param {string} start @param {readonly string[]} parts */
const isCommand = (start, parts) => (start === "" || start === "/") && !!parts[0]?.includes(" ");

/**
 * The inline code span `text` as a link to a file (`src/chart.py:34`, `./README.md`, `~/notes/周报 2026.md`) or, ending
 * in the separator, a folder (`docs/architecture/`), or null when it is a bare name or other code. A link needs a
 * folder or a path start (`/`, `~/`, `./`, `../` on POSIX; drive letters, UNC, `~\`, `~/`, `.\`, `./`, `..\`, `../`
 * on Windows), and the start alone (`/`, `~/`, a drive) is none; spaces are part of a path only when only its last
 * word has an extension, so `git add a.ts b.ts` stays code.
 * @param {string} text
 * @param {string} [platform]
 * @returns {string | null}
 */
export function codePath(text, platform) {
  const windows = isWindowsPlatform(platform);
  const value = text.trim();
  const bad = windows ? /[\0|&;<>$`"*?{}=\n\t]|:\/\// : /[\0\\|&;<>$`"*?{}=\n\t]|:\/\//;
  const checked = windows && value.startsWith("\\\\?\\") ? value.slice(4) : value;
  if (!value || value.length > MAX_PATH || bad.test(checked)) return null;
  const line = LINE.exec(value);
  const written = line ? value.slice(0, line.index) : value;
  const folder = endsInSeparator(written, windows);
  if (folder && line) return null;
  const path = folder ? written.slice(0, -1) : written;
  if (!path) return null;
  const { start, abs } = codeStartFor(path, windows);
  if (windows && !start && /^[\\/]/.test(path)) return null;
  const parts = splitPath(path.slice(start.length), windows);
  const last = parts.at(-1) ?? "";
  const folders = parts.slice(0, -1);
  if (!start && folders.length === 0) return null;
  for (const part of folders) {
    if (part === ".." && !abs) continue;
    if (!part.split(" ").every(isSegment)) return null;
  }
  const words = last.split(" ");
  if (!words.every(isSegment) || !validCodeSpaces(path, folders, words)) return null;
  if (folder) return isCommand(start, parts) || !validCodeSpaces(path, parts, []) ? null : value;
  return extensionOf(last) || NAMED.has(last) ? value : null;
}

/** ASCII marks a path in plain text may come right after, and those that may come right after it. `=` and `>` are none:
 * `HOME=/srv/app/a.md` and `>/tmp/out.txt` are code. */
const OPENS = "([{\"',;!?:";
const CLOSES = ")]}\"',;";
/** Characters of a path in plain text: a segment's without `,` and `'`, which end it there. */
const TEXT_CHAR = /[\p{L}\p{N}\p{M}_@.+\-()~[\]]/u;

/** `，`, `（`, `。`, `→`: punctuation and symbols beyond ASCII. @param {string} ch */
const isWideMark = (ch) => ch > "\x7f" && /[\p{P}\p{S}]/u.test(ch);

/** The character that ends at `at`. @param {string} text @param {number} at */
const charBefore = (text, at) => (/[\uDC00-\uDFFF]/.test(text[at - 1] ?? "") ? text.slice(at - 2, at) : (text[at - 1] ?? ""));

/** The character at `at`. @param {string} text @param {number} at */
const charAt = (text, at) => (at < text.length ? String.fromCodePoint(text.codePointAt(at) ?? 0) : "");

/** A path may start at `at`: nothing, white space or a mark before it. A `:` or a quote right after a Latin letter or
 * a digit belongs to that word (`mini:/srv/a.md`, `"$HOME"/a/b.md`). @param {string} text @param {number} at */
function mayStart(text, at) {
  const ch = charBefore(text, at);
  if (!ch || /\s/.test(ch) || isWideMark(ch)) return true;
  return OPENS.includes(ch) && !(/[:"']/.test(ch) && /[A-Za-z0-9]/.test(text[at - 2] ?? ""));
}

/** A path may end at `at`: nothing, white space or a closing mark after it; `.`, `!`, `?` and `:` only when no more of
 * the same word follows (`b.md?` but not `b.md?x=1`). @param {string} text @param {number} at */
function mayEnd(text, at) {
  /** @param {string} ch */
  const closes = (ch) => !ch || /\s/.test(ch) || CLOSES.includes(ch) || isWideMark(ch);
  if (closes(charAt(text, at))) return true;
  let next = at;
  while (/[.!?:]/.test(text[next] ?? "")) next++;
  return next > at && (closes(charAt(text, next)) || charAt(text, next) > "\x7f");
}

/** Every bracket in `value` has its partner. @param {string} value */
function isBalanced(value) {
  /** @type {string[]} */
  const open = [];
  for (const ch of value) {
    if (ch === "(" || ch === "[") open.push(ch === "(" ? ")" : "]");
    else if ((ch === ")" || ch === "]") && open.pop() !== ch) return false;
  }
  return open.length === 0;
}

/** `value` is a full path that plain text may link: a start from the root or the home, a folder, a name with a plain
 * extension or the separator at its end, and no bracket without its partner.
 * @param {string} value @param {string | undefined} platform */
function isTextPath(value, platform) {
  if (codePath(value, platform) !== value || !isBalanced(value)) return false;
  const windows = isWindowsPlatform(platform);
  const path = value.replace(LINE, "");
  const { start } = codeStartFor(path, windows);
  if (!start || start.startsWith(".")) return false;
  const parts = splitPath(path.slice(start.length), windows);
  const last = parts.at(-1) ?? "";
  return parts.length > 1 && !isCommand(start, parts) && (!last || NAMED.has(last) || /\.[A-Za-z0-9]+$/.test(last));
}

/** Where the run of path characters from `at` ends, looking no further than `limit`; a closing bracket the path did
 * not open ends it. @param {string} text @param {number} at @param {number} limit @param {boolean} windows */
function runEnd(text, at, limit, windows) {
  /** @type {string[]} */
  const open = [];
  let end = at;
  while (end < limit) {
    const ch = charAt(text, end);
    if (ch === "(" || ch === "[") open.push(ch === "(" ? ")" : "]");
    else if (ch === ")" || ch === "]") {
      if (open.pop() !== ch) break;
    } else if (!TEXT_CHAR.test(ch) && !endsInSeparator(ch, windows)) break;
    end += ch.length;
  }
  return end;
}

/**
 * Where the path starting at `at` ends, or -1 for none. `alone`: only white space comes before it on its line.
 * @param {string} text @param {number} at @param {boolean} alone @param {string | undefined} platform
 */
function textPathEnd(text, at, alone, platform) {
  const windows = isWindowsPlatform(platform);
  const { start } = codeStartFor(text.slice(at, at + MAX_PATH), windows);
  if (!start || start.startsWith(".")) return -1;
  if (alone) {
    // The whole line, when the path is all there is on it: the only place its spaces can be told from the sentence's.
    const lineEnd = text.indexOf("\n", at);
    const line = text.slice(at, lineEnd < 0 ? undefined : lineEnd).trimEnd();
    if (line.includes(" ") && isTextPath(line, platform)) return at + line.length;
  }
  const run = runEnd(text, at + start.length, Math.min(text.length, at + MAX_PATH + 1), windows);
  let end = run;
  while (text[end - 1] === ".") end--;
  // `docs/.` ends a sentence; `docs/..` and `docs/...` are no folder's name.
  if (run - end > 1 && endsInSeparator(text.slice(at, end), windows)) return -1;
  if (run === end) end += LINE_AHEAD.exec(text.slice(end, end + LINE_WINDOW))?.[0].length ?? 0;
  return mayEnd(text, end) && isTextPath(text.slice(at, end), platform) ? end : -1;
}

/**
 * The full paths in a run of plain text, as links in order: each starts at the root or the home (`/`, `~/`; a drive,
 * UNC, `\\?\`, `~\`, `~/` on Windows), has a folder, ends in a name with an extension of ASCII letters and digits
 * (or a known name without one) or in the separator, and stands alone between white space and punctuation, which stay
 * outside it. A path with spaces is one only when it is the whole line. `live`: the text is still arriving, so a path
 * at its very end waits until what follows it is there.
 * @param {string} text
 * @param {string} [platform]
 * @param {boolean} [live]
 * @returns {{ start: number, end: number, link: string }[]}
 */
export function textPaths(text, platform, live = false) {
  const windows = isWindowsPlatform(platform);
  const first = windows ? /[\\~A-Za-z]/ : /[/~]/;
  const found = [];
  let blank = true;
  for (let at = 0; at < text.length; at++) {
    const ch = text[at] ?? "";
    const alone = blank;
    blank = ch === "\n" || (blank && /\s/.test(ch));
    if (!first.test(ch) || !mayStart(text, at)) continue;
    const end = textPathEnd(text, at, alone, platform);
    if (end < 0) continue;
    if (live && /^[.:]?$/.test(text.slice(end, end + 2))) break;
    found.push({ start: at, end, link: text.slice(at, end) });
    at = end - 1;
  }
  return found;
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
    return isWindowsRootOnly(winPath) ? null : winPath + url.hash;
  } catch {
    return null;
  }
}

/**
 * A Markdown link destination as a link to a file or a folder, or null for anything else (web addresses, mail, other
 * schemes, another host's `file://`, the device's root or the home alone). Percent escapes are decoded; a `file:///`
 * URL keeps its `#L34` or heading.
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
  if (!path || path === "/" || path === "~" || path === "~/" || (windows && path === "~\\")) return null;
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
 * The link names a folder by how it is written: it ends in the separator, or in `.` or `..`.
 * @param {string} link
 * @param {string} [platform]
 */
export function isFolderLink(link, platform) {
  const { raw } = splitLink(link);
  return !!raw && /^\.{0,2}$/.test(splitPath(raw, isWindowsPlatform(platform)).at(-1) ?? "");
}

/**
 * A Markdown link to `path` that can't be read as a file may name a folder: its name has no extension.
 * @param {string} path
 * @param {string} [platform]
 */
export function mayBeFolder(path, platform) {
  const name = basenameFor(platform, path);
  return !!name && !extensionOf(name) && !NAMED.has(name);
}

/**
 * What a link names (from `codePath`, `textPaths` or `hrefPath`): a file with its line and heading, or a folder
 * (`isFolderLink`). A relative link starts at `base` (the folder of the document it is in) or else at the session
 * folder `root`, and may use `..` only while it stays inside the session folder (inside `base`, for a document outside
 * it); `~/` (and `~\` on Windows) starts at the device's home. A heading alone (`#install`) is in the document itself:
 * path "" and only the anchor.
 * @param {string} link
 * @param {string | undefined} root
 * @param {string | undefined} home
 * @param {string} [base]
 * @param {string} [platform]
 * @returns {{ path: string, line: number, anchor?: string, folder?: true } | null}
 */
export function linkedFile(link, root, home, base, platform) {
  const target = linkedPath(link, root, home, base, platform);
  return target && isFolderLink(link, platform) ? { path: target.path, line: 0, folder: true } : target;
}

/**
 * @param {string} link
 * @param {string | undefined} root
 * @param {string | undefined} home
 * @param {string | undefined} base
 * @param {string | undefined} platform
 * @returns {{ path: string, line: number, anchor?: string } | null}
 */
function linkedPath(link, root, home, base, platform) {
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
  // Only a folder can be the limit itself.
  if (!path || !isPathWithinFor(platform, path, limit) || (samePathFor(platform, path, limit) && !isFolderLink(link, platform))) return null;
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
