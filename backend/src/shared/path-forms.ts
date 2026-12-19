// Pure path syntax, containment and joining rules, keyed by a device's or the host's platform.
// Windows paths compare case-insensitively and accept either separator; POSIX paths stay case-sensitive.

export function isWindowsPlatform(platform: string): boolean {
  return platform === "win32" || platform === "windows";
}

interface ParsedPath {
  readonly rootKey: string;
  readonly segments: readonly string[];
}

function normalizeSegments(parts: readonly string[]): string[] {
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out;
}

function stripWindowsExtendedPrefix(path: string): string {
  if (path.startsWith("\\\\?\\")) {
    const rest = path.slice(4);
    if (/^UNC\\/i.test(rest)) return `\\\\${rest.slice(4)}`;
    if (/^[A-Za-z]:[\\/]/.test(rest)) return rest;
  }
  return path;
}

function parseWindowsAbsolute(path: string): ParsedPath | undefined {
  if (path.includes("\0")) return undefined;
  let normalized = stripWindowsExtendedPrefix(path).replace(/\//g, "\\");
  const drive = /^([A-Za-z]):\\(.*)$/.exec(normalized);
  if (drive !== null) {
    return {
      rootKey: `${(drive[1] ?? "").toLowerCase()}:/`,
      segments: normalizeSegments((drive[2] ?? "").split("\\")),
    };
  }
  if (!normalized.startsWith("\\\\")) return undefined;
  normalized = normalized.slice(2);
  const parts = normalized.split("\\");
  const server = parts[0] ?? "";
  const share = parts[1] ?? "";
  if (server.length === 0 || share.length === 0) return undefined;
  return {
    rootKey: `//${server.toLowerCase()}/${share.toLowerCase()}/`,
    segments: normalizeSegments(parts.slice(2)),
  };
}

function parsePosixAbsolute(path: string): ParsedPath | undefined {
  if (!path.startsWith("/") || path.includes("\0")) return undefined;
  return { rootKey: "/", segments: normalizeSegments(path.slice(1).split("/")) };
}

function parseAbsolute(platform: string, path: string): ParsedPath | undefined {
  return isWindowsPlatform(platform) ? parseWindowsAbsolute(path) : parsePosixAbsolute(path);
}

function comparableSegments(platform: string, segments: readonly string[]): string[] {
  return isWindowsPlatform(platform) ? segments.map((segment) => segment.toLowerCase()) : [...segments];
}

/** True when `path` is an absolute path in the platform's syntax (drive letter or UNC on Windows). */
export function isAbsolutePathFor(platform: string, path: string): boolean {
  return parseAbsolute(platform, path) !== undefined;
}

/** True when `path` is absolute on any node platform: POSIX `/...` or Windows drive/UNC. */
export function isAbsolutePathAnyPlatform(path: string): boolean {
  return parseWindowsAbsolute(path) !== undefined || parsePosixAbsolute(path) !== undefined;
}

/** True when `path` uses Windows absolute syntax (drive letter or UNC), whatever the host. */
export function isWindowsAbsolutePath(path: string): boolean {
  return parseWindowsAbsolute(path) !== undefined;
}

/** A platform-normalized key for maps keyed by absolute path (Windows folds case and separators). */
export function pathComparisonKey(platform: string, path: string): string {
  const parsed = parseAbsolute(platform, path);
  if (parsed === undefined) return path;
  return parsed.rootKey + comparableSegments(platform, parsed.segments).join("/");
}

export function samePathFor(platform: string, a: string, b: string): boolean {
  return pathComparisonKey(platform, a) === pathComparisonKey(platform, b);
}

/** Compares two path segment names on `platform` (Windows folds case, POSIX does not). */
export function sameNameFor(platform: string, a: string, b: string): boolean {
  return isWindowsPlatform(platform) ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** True when `candidate` equals `root` or lies underneath it on `platform`. */
export function isPathWithinFor(platform: string, candidate: string, root: string): boolean {
  const parsedCandidate = parseAbsolute(platform, candidate);
  const parsedRoot = parseAbsolute(platform, root);
  if (parsedCandidate === undefined || parsedRoot === undefined) return false;
  if (parsedCandidate.rootKey !== parsedRoot.rootKey) return false;
  const rootSegments = comparableSegments(platform, parsedRoot.segments);
  const candidateSegments = comparableSegments(platform, parsedCandidate.segments);
  if (candidateSegments.length < rootSegments.length) return false;
  return rootSegments.every((segment, index) => candidateSegments[index] === segment);
}

/**
 * The `/`-separated path of `target` relative to `root`, `""` when they are the same path, or
 * `undefined` when `target` is outside `root` on `platform`.
 */
export function relativePathFor(platform: string, root: string, target: string): string | undefined {
  const parsedRoot = parseAbsolute(platform, root);
  const parsedTarget = parseAbsolute(platform, target);
  if (parsedRoot === undefined || parsedTarget === undefined) return undefined;
  if (parsedRoot.rootKey !== parsedTarget.rootKey) return undefined;
  const rootSegments = comparableSegments(platform, parsedRoot.segments);
  const targetSegments = parsedTarget.segments;
  if (targetSegments.length < rootSegments.length) return undefined;
  const targetKeys = comparableSegments(platform, targetSegments);
  if (!rootSegments.every((segment, index) => targetKeys[index] === segment)) return undefined;
  return targetSegments.slice(rootSegments.length).join("/");
}

/** Joins a base directory and simple names with the platform's separator. */
export function joinPathFor(platform: string, base: string, ...names: readonly string[]): string {
  const trimmedNames = names.map((name) => name.replace(/^[\\/]+|[\\/]+$/g, "")).filter((name) => name.length > 0);
  if (trimmedNames.length === 0) return base;
  // A POSIX-style base keeps `/` even when the injected platform is Windows (tests run on a POSIX host).
  const posixBase = base.startsWith("/") && !base.startsWith("//");
  const windows = isWindowsPlatform(platform) && !posixBase;
  const sep = windows ? "\\" : "/";
  const normalizedBase = windows ? base.replace(/\//g, "\\") : base;
  const trimmedBase = normalizedBase.replace(windows ? /\\+$/ : /\/+$/, "");
  const joined = trimmedNames.map((name) => (windows ? name.replace(/\//g, "\\") : name)).join(sep);
  if (trimmedBase.length === 0) return windows ? joined : `/${joined}`;
  return `${trimmedBase}${sep}${joined}`;
}

/** The last segment of `path` in the platform's syntax (`""` for a root). */
export function basenameFor(platform: string, path: string): string {
  const windows = isWindowsPlatform(platform);
  if (!windows) {
    const trimmed = path.replace(/\/+$/, "");
    return trimmed.slice(trimmed.lastIndexOf("/") + 1);
  }
  const trimmed = stripWindowsExtendedPrefix(path).replace(/[\\/]+$/, "");
  if (/^[A-Za-z]:$/.test(trimmed) || trimmed === "") return "";
  if (trimmed.startsWith("\\\\")) {
    const rest = trimmed.slice(2).split(/[\\/]/);
    if (rest.length <= 2) return "";
  }
  return trimmed.slice(Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/")) + 1);
}

function dirnamePosix(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  if (trimmed === "" && path.startsWith("/")) return "/";
  const at = trimmed.lastIndexOf("/");
  return at < 0 ? "" : at === 0 ? "/" : trimmed.slice(0, at);
}

function dirnameWindows(path: string): string {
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

/** The directory part of `path` in the platform's syntax (`""` for a bare name; a root is its own parent). */
export function dirnameFor(platform: string, path: string): string {
  return isWindowsPlatform(platform) ? dirnameWindows(path) : dirnamePosix(path);
}

/** Joins a base directory and a `/`-separated relative path with the platform's separator. */
export function joinRelativePathFor(platform: string, base: string, relative: string): string {
  const parts = relative.split("/").filter((part) => part.length > 0);
  return joinPathFor(platform, base, ...parts);
}
