// Pure path-containment rules, platform secret-path catalog (docs/architecture/files.md §2),
// and deterministic cursor pagination shared across node `fs/*` operations.
import { PAGE_DEFAULT_LIMIT, PAGE_MAX_LIMIT } from "../../shared/constants.js";

export type NodeFsPlatform = "macos" | "linux" | "windows";

const COMMON_SECRET_RELATIVE_PATHS: readonly string[] = [".ssh", ".aws", ".gnupg", ".cove/node", ".cove/hub", ".codex/auth.json", ".claude/.credentials.json"];

const PLATFORM_SECRET_RELATIVE_PATHS: Readonly<Record<NodeFsPlatform, readonly string[]>> = {
  macos: [
    ...COMMON_SECRET_RELATIVE_PATHS,
    "Library/Keychains",
    "Library/Safari",
    "Library/Application Support/Google/Chrome",
    "Library/Application Support/Chromium",
    "Library/Application Support/Firefox",
    "Library/Application Support/Arc",
    "Library/Application Support/BraveSoftware/Brave-Browser",
    "Library/Application Support/Microsoft Edge",
  ],
  linux: [...COMMON_SECRET_RELATIVE_PATHS, ".local/share/keyrings", ".config/google-chrome", ".config/chromium", ".mozilla", ".config/BraveSoftware/Brave-Browser", ".config/microsoft-edge"],
  windows: [
    ...COMMON_SECRET_RELATIVE_PATHS,
    "AppData/Local/Microsoft/Credentials",
    "AppData/Roaming/Microsoft/Credentials",
    "AppData/Local/Microsoft/Vault",
    "AppData/Local/Google/Chrome/User Data",
    "AppData/Local/Microsoft/Edge/User Data",
    "AppData/Roaming/Mozilla/Firefox",
  ],
};

// Avoid asking the OS for access just to decorate a row with a Git badge.
const MAC_PROTECTED_BROWSE_ROOTS: ReadonlySet<string> = new Set(["desktop", "documents", "downloads", "library", "movies", "music", "pictures"]);

export function canProbeBrowseRepo(platform: NodeFsPlatform, home: string, path: string): boolean {
  if (platform !== "macos" || !isPathWithin(path, home) || path === home) return true;
  const first =
    path
      .slice(home.length + 1)
      .split("/", 1)[0]
      ?.toLowerCase() ?? "";
  return !MAC_PROTECTED_BROWSE_ROOTS.has(first);
}

/** Returns home-relative secret paths that must always be refused with `path_denied`. */
export function deniedRelativePathsFor(platform: NodeFsPlatform): readonly string[] {
  return PLATFORM_SECRET_RELATIVE_PATHS[platform];
}

/** Strips trailing slashes (keeping `"/"` intact) for canonical POSIX comparison. */
export function normalizePosixPath(path: string): string {
  if (path === "/") return "/";
  let end = path.length;
  while (end > 1 && path.charCodeAt(end - 1) === 47) end -= 1;
  return path.slice(0, end);
}

function isWindowsAbsolute(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
}

function normalizeWindowsPath(path: string): string {
  let normalized = path.replace(/\//g, "\\").replace(/\\+$/, "");
  if (normalized === "" || /^[A-Za-z]:$/.test(normalized)) normalized += "\\";
  return normalized.toLowerCase();
}

/** True when `candidate` equals `root` or lies strictly underneath `root` (Windows paths compare case-insensitively). */
export function isPathWithin(candidate: string, root: string): boolean {
  if (isWindowsAbsolute(candidate)) {
    if (!isWindowsAbsolute(root)) return false;
    const normCandidate = normalizeWindowsPath(candidate);
    const normRoot = normalizeWindowsPath(root);
    return normRoot.endsWith("\\") ? normCandidate.startsWith(normRoot) : normCandidate === normRoot || normCandidate.startsWith(`${normRoot}\\`);
  }
  const normCandidate = normalizePosixPath(candidate);
  const normRoot = normalizePosixPath(root);
  if (normRoot === "/") return normCandidate.startsWith("/");
  return normCandidate === normRoot || normCandidate.startsWith(`${normRoot}/`);
}

/** True when `realTarget` matches or sits inside any canonical denied root. */
export function isDeniedCanonicalPath(realTarget: string, deniedRoots: readonly string[]): boolean {
  for (const root of deniedRoots) {
    if (isPathWithin(realTarget, root)) return true;
  }
  return false;
}

/** Deterministic key-ordered cursor pagination (`after` is the last returned item's key). */
export function paginateSortedItems<T>(
  sortedItems: readonly T[],
  keyOf: (item: T) => string,
  options: { readonly after?: string; readonly limit?: number },
): { readonly items: T[]; readonly next?: string } {
  const rawLimit = options.limit ?? PAGE_DEFAULT_LIMIT;
  const limit = Math.max(1, Math.min(PAGE_MAX_LIMIT, rawLimit));
  const after = options.after;
  const startIndex = after === undefined ? 0 : sortedItems.findIndex((item) => keyOf(item) > after);
  if (startIndex < 0) return { items: [] };
  const slice = sortedItems.slice(startIndex, startIndex + limit);
  const hasMore = startIndex + slice.length < sortedItems.length;
  const last = slice.at(-1);
  return {
    items: slice,
    ...(hasMore && last !== undefined ? { next: keyOf(last) } : {}),
  };
}
