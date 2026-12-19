// @ts-check
/**
 * Pure path syntax, containment, joining and display rules keyed by a device's platform.
 * Mirrors `backend/src/shared/path-forms.ts` and CoveKit's `DevicePath` (`PathForms.swift`):
 * Windows accepts drive letters, UNC and `\\?\` prefixes, either separator, case-insensitive
 * comparison, and `.`/`..` never above the root; POSIX keeps strict `/` and case-sensitivity,
 * treating `\` as an ordinary filename character.
 */

/** @typedef {{ rootKey: string, displayRoot: string, segments: string[], windows: boolean }} ParsedAbsolute */

/** @param {string | undefined} platform */
export function isWindowsPlatform(platform) {
  return platform === "win32" || platform === "windows";
}

/** @param {readonly string[]} parts @param {string[]} base @param {boolean} strict */
function applySegments(base, parts, strict) {
  const out = [...base];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) {
        if (strict) return null;
        continue;
      }
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out;
}

/** @param {string} path */
function stripWindowsExtendedPrefix(path) {
  if (!path.startsWith("\\\\?\\")) return path;
  const rest = path.slice(4);
  if (/^UNC\\/i.test(rest)) return `\\\\${rest.slice(4)}`;
  if (/^[A-Za-z]:[\\/]/.test(rest)) return rest;
  return path;
}

/** @param {string} path @param {boolean} [strict] @returns {ParsedAbsolute | null} */
function parseWindowsAbsolute(path, strict = false) {
  if (!path || path.includes("\0")) return null;
  const normalized = stripWindowsExtendedPrefix(path).replace(/\//g, "\\");
  const drive = /^([A-Za-z]):\\(.*)$/.exec(normalized);
  if (drive) {
    const letter = drive[1] ?? "";
    const segments = applySegments([], (drive[2] ?? "").split("\\"), strict);
    if (!segments) return null;
    return { rootKey: `${letter.toLowerCase()}:/`, displayRoot: `${letter}:\\`, segments, windows: true };
  }
  if (!normalized.startsWith("\\\\")) return null;
  const parts = normalized.slice(2).split("\\");
  const server = parts[0] ?? "";
  const share = parts[1] ?? "";
  if (!server || !share) return null;
  const segments = applySegments([], parts.slice(2), strict);
  if (!segments) return null;
  return { rootKey: `//${server.toLowerCase()}/${share.toLowerCase()}/`, displayRoot: `\\\\${server}\\${share}`, segments, windows: true };
}

/** @param {string} path @param {boolean} [strict] @returns {ParsedAbsolute | null} */
function parsePosixAbsolute(path, strict = false) {
  if (!path.startsWith("/") || path.includes("\0")) return null;
  const segments = applySegments([], path.slice(1).split("/"), strict);
  if (!segments) return null;
  return { rootKey: "/", displayRoot: "/", segments, windows: false };
}

/** @param {string | undefined} platform @param {string} path @param {boolean} [strict] @returns {ParsedAbsolute | null} */
export function parseAbsolutePath(platform, path, strict = false) {
  return isWindowsPlatform(platform) ? parseWindowsAbsolute(path, strict) : parsePosixAbsolute(path, strict);
}

/** Formats a parsed absolute path in its platform's native syntax. @param {ParsedAbsolute} parsed */
export function formatAbsolutePath(parsed) {
  if (!parsed.windows) return `/${parsed.segments.join("/")}`;
  if (parsed.segments.length === 0) return parsed.displayRoot;
  const joiner = parsed.displayRoot.endsWith("\\") ? "" : "\\";
  return `${parsed.displayRoot}${joiner}${parsed.segments.join("\\")}`;
}

/**
 * Resolves `rel` against an absolute `base` path on `platform` and formats in native syntax.
 * When `strict` is true, `..` past the root returns null instead of clamping at the root.
 * @param {string | undefined} platform
 * @param {string} base
 * @param {string} rel
 * @param {boolean} [strict]
 * @returns {string | null}
 */
export function resolveRelativePathFor(platform, base, rel, strict = false) {
  const parsed = parseAbsolutePath(platform, base, strict);
  if (!parsed) return null;
  const parts = isWindowsPlatform(platform) ? rel.split(/[\\/]/) : rel.split("/");
  const segments = applySegments(parsed.segments, parts, strict);
  if (!segments) return null;
  return formatAbsolutePath({ ...parsed, segments });
}

/** @param {string | undefined} platform @param {readonly string[]} segments */
function comparableSegments(platform, segments) {
  return isWindowsPlatform(platform) ? segments.map((segment) => segment.toLowerCase()) : [...segments];
}

/** True when `path` is an absolute path in the platform's syntax (drive letter or UNC on Windows).
 * @param {string | undefined} platform @param {string} path */
export function isAbsolutePathFor(platform, path) {
  return parseAbsolutePath(platform, path) !== null;
}

/** A platform-normalized key for maps keyed by absolute path (Windows folds case and separators).
 * @param {string | undefined} platform @param {string} path */
export function pathComparisonKey(platform, path) {
  const parsed = parseAbsolutePath(platform, path);
  if (!parsed) return path;
  return parsed.rootKey + comparableSegments(platform, parsed.segments).join("/");
}

/** @param {string | undefined} platform @param {string} a @param {string} b */
export function samePathFor(platform, a, b) {
  return pathComparisonKey(platform, a) === pathComparisonKey(platform, b);
}

/** Compares two path segment names on `platform` (Windows folds case, POSIX does not).
 * @param {string | undefined} platform @param {string} a @param {string} b */
export function sameNameFor(platform, a, b) {
  return isWindowsPlatform(platform) ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** True when `candidate` equals `root` or lies underneath it on `platform`.
 * @param {string | undefined} platform @param {string} candidate @param {string} root */
export function isPathWithinFor(platform, candidate, root) {
  const parsedCandidate = parseAbsolutePath(platform, candidate);
  const parsedRoot = parseAbsolutePath(platform, root);
  if (!parsedCandidate || !parsedRoot || parsedCandidate.rootKey !== parsedRoot.rootKey) return false;
  const rootSegments = comparableSegments(platform, parsedRoot.segments);
  const candidateSegments = comparableSegments(platform, parsedCandidate.segments);
  if (candidateSegments.length < rootSegments.length) return false;
  return rootSegments.every((segment, index) => candidateSegments[index] === segment);
}

/**
 * The `/`-separated path of `target` relative to `root`, `""` when they are the same path, or
 * `undefined` when `target` is outside `root` on `platform`.
 * @param {string | undefined} platform @param {string} root @param {string} target
 * @returns {string | undefined}
 */
export function relativePathFor(platform, root, target) {
  const parsedRoot = parseAbsolutePath(platform, root);
  const parsedTarget = parseAbsolutePath(platform, target);
  if (!parsedRoot || !parsedTarget || parsedRoot.rootKey !== parsedTarget.rootKey) return undefined;
  const rootSegments = comparableSegments(platform, parsedRoot.segments);
  const targetSegments = parsedTarget.segments;
  if (targetSegments.length < rootSegments.length) return undefined;
  const targetKeys = comparableSegments(platform, targetSegments);
  if (!rootSegments.every((segment, index) => targetKeys[index] === segment)) return undefined;
  return targetSegments.slice(rootSegments.length).join("/");
}

/** Relative path formatted with the platform's native separator (`\` on Windows, `/` on POSIX).
 * @param {string | undefined} platform @param {string} root @param {string} target
 * @returns {string | undefined} */
export function displayRelativePathFor(platform, root, target) {
  const rel = relativePathFor(platform, root, target);
  if (rel === undefined) return undefined;
  return isWindowsPlatform(platform) ? rel.replace(/\//g, "\\") : rel;
}

/** Joins a base directory and simple names with the platform's separator.
 * @param {string | undefined} platform @param {string} base @param {...string} names */
export function joinPathFor(platform, base, ...names) {
  const posixBase = base.startsWith("/") && !base.startsWith("//");
  const windows = isWindowsPlatform(platform) && !posixBase;
  const trimRe = windows ? /^[\\/]+|[\\/]+$/g : /^\/+|\/+$/g;
  const trimmedNames = names.map((name) => name.replace(trimRe, "")).filter((name) => name.length > 0);
  if (trimmedNames.length === 0) return base;
  const sep = windows ? "\\" : "/";
  const normalizedBase = windows ? base.replace(/\//g, "\\") : base;
  const trimmedBase = normalizedBase.replace(windows ? /\\+$/ : /\/+$/, "");
  const joined = trimmedNames.map((name) => (windows ? name.replace(/\//g, "\\") : name)).join(sep);
  if (trimmedBase.length === 0) return windows ? joined : `/${joined}`;
  return `${trimmedBase}${sep}${joined}`;
}

/** Joins a base directory and a relative path with the platform's separator.
 * @param {string | undefined} platform @param {string} base @param {string} relative */
export function joinRelativePathFor(platform, base, relative) {
  const parts = (isWindowsPlatform(platform) ? relative.split(/[\\/]/) : relative.split("/")).filter((part) => part.length > 0);
  return joinPathFor(platform, base, ...parts);
}

/** The last segment of `path` in the platform's syntax (`""` for a root).
 * @param {string | undefined} platform @param {string} path */
export function basenameFor(platform, path) {
  if (!isWindowsPlatform(platform)) {
    const trimmed = path.replace(/\/+$/, "");
    return trimmed.slice(trimmed.lastIndexOf("/") + 1);
  }
  const stripped = stripWindowsExtendedPrefix(path);
  const trimmed = stripped.replace(/[\\/]+$/, "");
  if (/^[A-Za-z]:$/.test(trimmed) || trimmed === "") return "";
  if (trimmed.startsWith("\\\\")) {
    const rest = trimmed.slice(2).split(/[\\/]/);
    if (rest.length <= 2) return "";
  }
  return trimmed.slice(Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/")) + 1);
}

/** Display title for a file or folder path (falls back to the root syntax like `/` or `C:\` at a root).
 * @param {string | undefined} platform @param {string} path */
export function displayNameFor(platform, path) {
  const base = basenameFor(platform, path);
  if (base) return base;
  const parsed = parseAbsolutePath(platform, path);
  return parsed ? parsed.displayRoot : path;
}

/** @param {string} path */
function dirnamePosix(path) {
  const trimmed = path.replace(/\/+$/, "");
  if (trimmed === "" && path.startsWith("/")) return "/";
  const at = trimmed.lastIndexOf("/");
  return at < 0 ? "" : at === 0 ? "/" : trimmed.slice(0, at);
}

/** @param {string} path */
function dirnameWindows(path) {
  const stripped = stripWindowsExtendedPrefix(path);
  const trimmed = stripped.replace(/[\\/]+$/, "");
  if (/^[A-Za-z]:$/.test(trimmed)) return /^[A-Za-z]:[\\/]/.test(stripped) ? `${trimmed}${stripped.includes("\\") ? "\\" : "/"}` : "";
  if (trimmed.startsWith("\\\\")) {
    const rest = trimmed.slice(2).split(/[\\/]/);
    if (rest.length <= 2) return `\\\\${rest.slice(0, 2).join("\\")}`;
  }
  const at = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (at < 0) return "";
  return at === 2 && /^[A-Za-z]:[\\/]/.test(trimmed) ? trimmed.slice(0, 3) : trimmed.slice(0, at);
}

/** The directory part of `path` in the platform's syntax (`""` for a bare name; a root is its own parent).
 * @param {string | undefined} platform @param {string} path */
export function dirnameFor(platform, path) {
  return isWindowsPlatform(platform) ? dirnameWindows(path) : dirnamePosix(path);
}

/** The parent directory of `path`, or null when already at a root or given a bare name.
 * @param {string | undefined} platform @param {string} path @returns {string | null} */
export function parentPathFor(platform, path) {
  if (!path) return null;
  if (!isWindowsPlatform(platform)) {
    const trimmed = path.replace(/\/+$/, "");
    if (!trimmed) return null;
    const at = trimmed.lastIndexOf("/");
    if (at < 0) return null;
    return at === 0 ? "/" : trimmed.slice(0, at);
  }
  const stripped = stripWindowsExtendedPrefix(path);
  const trimmed = stripped.replace(/[\\/]+$/, "");
  if (!trimmed || /^[A-Za-z]:$/.test(trimmed)) return null;
  if (trimmed.startsWith("\\\\")) {
    const parts = trimmed.slice(2).split(/[\\/]/);
    if (parts.length <= 2) return null;
    return `\\\\${parts.slice(0, -1).join("\\")}`;
  }
  const at = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (at < 0) return null;
  if (at === 2 && /^[A-Za-z]:[\\/]/.test(trimmed)) return `${trimmed[0]}:\\`;
  return trimmed.slice(0, at).replace(/\//g, "\\");
}

/** True when `path` starts with `~` in the platform's syntax (`~/` on POSIX; `~/` or `~\` on Windows).
 * @param {string | undefined} platform @param {string} path */
export function isHomeRelativeFor(platform, path) {
  return path === "~" || path.startsWith("~/") || (isWindowsPlatform(platform) && path.startsWith("~\\"));
}

/** Expands a leading `~` against `home` in the platform's syntax.
 * @param {string | undefined} platform @param {string} path @param {string} home */
export function expandHomeFor(platform, path, home) {
  if (path === "~") return home;
  if (path.startsWith("~/") || (isWindowsPlatform(platform) && path.startsWith("~\\"))) return joinRelativePathFor(platform, home, path.slice(2));
  return path;
}
