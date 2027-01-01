// Node filesystem access policy: resolves symlinks (`realpath`), enforces hard-link inode identity against
// protected roots (fail-closed for multi-link files), and binds policy checks to open file descriptors
// (`O_NOFOLLOW` / `O_DIRECTORY` + `fstat`) to prevent check-then-use path swaps.
import type { Stats } from "node:fs";
import { type FileHandle, lstat, readdir, readlink, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { errnoCode, type FileIdentity, isAccessDeniedErrno, openDirNoFollow, openFileNoFollow, sameFileIdentity } from "../../platform/safe-fs.js";
import { expandProjectHome } from "../../shared/project-path.js";
import { outsideHome } from "../topics/files.js";
import { canProbeBrowseRepo, deniedRelativePathsFor, isDeniedCanonicalPath, isPathWithin, type NodeFsPlatform, normalizeFsPath } from "./policy-rules.js";

const PROTECTED_WALK_MAX_DEPTH = 16;
const PROTECTED_WALK_MAX_ENTRIES = 20_000;

export interface PathPolicyOptions {
  readonly homeDir: string;
  readonly nodeDir: string;
  readonly hubDataDir?: string;
  readonly extraDeniedPaths?: readonly string[];
  readonly platform?: NodeFsPlatform;
  /** Optional internal hook invoked right between path resolution and FD open (for deterministic TOCTOU tests). */
  readonly onBeforeOpen?: (realPath: string) => Promise<void> | void;
}

export type PathReadCheck =
  | { readonly ok: true; readonly realPath: string; readonly writable: boolean }
  | { readonly ok: false; readonly error: "invalid_params" | "path_denied"; readonly message: string };

export type PathWriteCheck = { readonly ok: true; readonly realPath: string } | { readonly ok: false; readonly error: "invalid_params" | "path_denied" | "read_only_path"; readonly message: string };

export type VerifiedFileResult =
  | { readonly ok: true; readonly handle: FileHandle; readonly stat: Stats; readonly realPath: string; readonly writable: boolean }
  | { readonly ok: false; readonly error: "invalid_params" | "path_denied" | "read_only_path" | "not_found"; readonly message: string };

export type VerifiedDirResult =
  | { readonly ok: true; readonly handle: FileHandle; readonly stat: Stats; readonly realPath: string; readonly writable: boolean }
  | { readonly ok: false; readonly error: "invalid_params" | "path_denied" | "read_only_path" | "not_found"; readonly message: string };

function detectPlatform(): NodeFsPlatform {
  if (process.platform === "darwin") return "macos";
  if (process.platform === "win32") return "windows";
  return "linux";
}

/**
 * Resolves a path to its canonical real path even when the leaf does not exist yet or is a dangling symlink.
 * Guards against symlinks pointing into nonexistent entries under denied roots (e.g. `~/.ssh/new_key`).
 */
export async function resolveCanonicalPath(rawPath: string, depth = 0, platform: NodeFsPlatform = detectPlatform()): Promise<string> {
  if (depth > 32) return normalizeFsPath(resolve(rawPath), platform);
  const abs = normalizeFsPath(resolve(rawPath), platform);
  try {
    return normalizeFsPath(await realpath(abs), platform);
  } catch {
    // Path does not exist yet or is a broken symlink; inspect lstat first.
  }

  const ls = await lstat(abs).catch(() => undefined);
  if (ls?.isSymbolicLink()) {
    const linkTarget = await readlink(abs).catch(() => undefined);
    if (linkTarget !== undefined) {
      const next = isAbsolute(linkTarget) ? linkTarget : resolve(dirname(abs), linkTarget);
      return resolveCanonicalPath(next, depth + 1, platform);
    }
  }

  const parent = dirname(abs);
  if (parent === abs) return abs;
  const resolvedParent = await resolveCanonicalPath(parent, depth + 1, platform);
  const separator = parent.endsWith("/") || parent.endsWith("\\") ? 0 : 1;
  const leaf = abs.slice(parent === "/" ? 1 : parent.length + separator);
  return normalizeFsPath(join(resolvedParent, leaf), platform);
}

interface WalkBudget {
  remaining: number;
}

/**
 * Walks protected roots (never following symlinks) to test whether `target` (`dev`, `ino`) belongs to any
 * protected file. Fails closed (`true`) if any protected directory is unreadable (`EACCES`/`EPERM`) or exceeds
 * the walk budget so a multi-link file can never bypass protection by hiding under an unscannable secret tree.
 */
async function matchesProtectedInodeInTree(rootPath: string, target: FileIdentity, depth: number, budget: WalkBudget): Promise<boolean> {
  if (depth > PROTECTED_WALK_MAX_DEPTH || budget.remaining <= 0) return true;
  budget.remaining -= 1;

  let st: Stats;
  try {
    st = await lstat(rootPath);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    return true;
  }

  if (st.isSymbolicLink()) return false;
  if (st.isFile()) return sameFileIdentity(st, target);
  if (!st.isDirectory()) return false;

  let names: string[];
  try {
    names = await readdir(rootPath);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    return true;
  }

  for (const name of names) {
    if (await matchesProtectedInodeInTree(join(rootPath, name), target, depth + 1, budget)) {
      return true;
    }
  }
  return false;
}

export class PathPolicy {
  readonly #homeDir: string;
  readonly #nodeDir: string;
  readonly #hubDataDir: string | undefined;
  readonly #extraDeniedPaths: readonly string[];
  readonly #platform: NodeFsPlatform;
  readonly #onBeforeOpen: ((realPath: string) => Promise<void> | void) | undefined;

  constructor(options: PathPolicyOptions) {
    this.#platform = options.platform ?? detectPlatform();
    this.#homeDir = normalizeFsPath(resolve(options.homeDir), this.#platform);
    this.#nodeDir = normalizeFsPath(resolve(options.nodeDir), this.#platform);
    this.#hubDataDir = options.hubDataDir === undefined ? undefined : normalizeFsPath(resolve(options.hubDataDir), this.#platform);
    this.#extraDeniedPaths = (options.extraDeniedPaths ?? []).map((p) => normalizeFsPath(resolve(p), this.#platform));
    this.#onBeforeOpen = options.onBeforeOpen;
  }

  get homeDir(): string {
    return this.#homeDir;
  }

  projectPath(path: string): string {
    return expandProjectHome(this.#platform, this.#homeDir, path);
  }

  async canonicalHomeDir(): Promise<string> {
    return resolveCanonicalPath(this.#homeDir, 0, this.#platform);
  }

  /** Computes canonical denied roots dynamically so newly created symlinks or dirs are always matched. */
  async #deniedRoots(canonicalHome: string): Promise<string[]> {
    const rawRoots: string[] = [
      this.#nodeDir,
      ...(this.#hubDataDir === undefined ? [] : [this.#hubDataDir]),
      ...this.#extraDeniedPaths,
      ...deniedRelativePathsFor(this.#platform).map((rel) => join(canonicalHome, rel)),
    ];
    // Each admitted request issues at most one pool operation at a time, including symlink targets.
    const resolved: string[] = [];
    for (const root of rawRoots) resolved.push(await resolveCanonicalPath(root, 0, this.#platform));
    return [...new Set([...rawRoots.map((path) => normalizeFsPath(path, this.#platform)), ...resolved])];
  }

  /** Only the roots are shared within a page. Each child retains its own path and descriptor checks. */
  async browseRules(directory: string, expected: FileIdentity) {
    const home = await this.canonicalHomeDir();
    const denied = await this.#deniedRoots(home);
    const hides = (path: string) => isDeniedCanonicalPath(path, denied);
    const resolveChild = async (path: string) => this.#checkRead(await resolveCanonicalPath(path, 0, this.#platform), home, denied);
    const verifyIdentity = async (path: string, identity: FileIdentity) => !hides(path) && matchesPathIdentity(path, identity, this.#platform);
    return {
      platform: this.#platform,
      hides,
      probeRepo: (path: string) => canProbeBrowseRepo(this.#platform, home, path),
      resolveChild,
      verifyIdentity,
      openChild: async (path: string) => {
        const resolved = await resolveChild(path);
        return resolved.ok ? this.#openResolvedDir(resolved, verifyIdentity) : resolved;
      },
      // Check the opened parent and the roots both before probing children and before publishing the page.
      stillCurrent: async () => {
        if (!(await verifyIdentity(directory, expected)) || (await this.canonicalHomeDir()) !== home) return false;
        const current = await this.#deniedRoots(home);
        return current.length === denied.length && current.every((path, i) => path === denied[i]);
      },
    };
  }

  /** Returns true when `stat` represents a multi-link file whose `(dev, ino)` lives inside any protected root (fail-closed). */
  async #isProtectedHardLink(st: Stats, deniedRoots: readonly string[]): Promise<boolean> {
    if (!st.isFile() || st.nlink <= 1) return false;
    const budget: WalkBudget = { remaining: PROTECTED_WALK_MAX_ENTRIES };
    for (const root of deniedRoots) {
      if (await matchesProtectedInodeInTree(root, st, 0, budget)) return true;
    }
    return false;
  }

  async resolveForRead(rawPath: string): Promise<PathReadCheck> {
    if (!isAbsolute(rawPath)) {
      return { ok: false, error: "invalid_params", message: `path must be absolute: ${rawPath}` };
    }
    const canonicalHome = await this.canonicalHomeDir();
    const realPath = await resolveCanonicalPath(rawPath, 0, this.#platform);
    return this.#checkRead(realPath, canonicalHome, await this.#deniedRoots(canonicalHome));
  }

  async #checkRead(realPath: string, canonicalHome: string, denied: readonly string[]): Promise<PathReadCheck> {
    if (outsideHome(realPath) || isDeniedCanonicalPath(realPath, denied)) {
      return { ok: false, error: "path_denied", message: "access to this path is denied" };
    }
    const ls = await lstat(realPath).catch(() => undefined);
    if (ls !== undefined && (await this.#isProtectedHardLink(ls, denied))) {
      return { ok: false, error: "path_denied", message: "access to this path is denied" };
    }
    return { ok: true, realPath, writable: isPathWithin(realPath, canonicalHome) };
  }

  async resolveForWrite(rawPath: string): Promise<PathWriteCheck> {
    const readCheck = await this.resolveForRead(rawPath);
    if (!readCheck.ok) return readCheck;
    if (!readCheck.writable) {
      return { ok: false, error: "read_only_path", message: "paths outside the home directory are read-only" };
    }
    return { ok: true, realPath: readCheck.realPath };
  }

  async isDenied(rawPath: string): Promise<boolean> {
    const check = await this.resolveForRead(rawPath);
    return !check.ok;
  }

  async #resolveChecked(
    rawPath: string,
    forWrite: boolean,
  ): Promise<
    { readonly ok: true; readonly realPath: string; readonly writable: boolean } | { readonly ok: false; readonly error: "invalid_params" | "path_denied" | "read_only_path"; readonly message: string }
  > {
    if (forWrite) {
      const checked = await this.resolveForWrite(rawPath);
      if (!checked.ok) return checked;
      return { ok: true, realPath: checked.realPath, writable: true };
    }
    const checked = await this.resolveForRead(rawPath);
    if (!checked.ok) return checked;
    return { ok: true, realPath: checked.realPath, writable: checked.writable };
  }

  /**
   * Opens a regular file with `O_NOFOLLOW`, validates its open descriptor (`fstat`) against `PathPolicy`,
   * hard-link protected inodes, and canonical path identity, and returns the bound `FileHandle`.
   */
  async openVerifiedFile(rawPath: string, options: { readonly forWrite?: boolean } = {}): Promise<VerifiedFileResult> {
    const resolved = await this.#resolveChecked(rawPath, options.forWrite === true);
    if (!resolved.ok) return resolved;
    const { realPath, writable } = resolved;

    if (this.#onBeforeOpen) await this.#onBeforeOpen(realPath);

    let handle: FileHandle;
    try {
      handle = await openFileNoFollow(realPath);
    } catch (error) {
      const code = errnoCode(error);
      if (isAccessDeniedErrno(code)) return { ok: false, error: "path_denied", message: "access to this path is denied" };
      return { ok: false, error: "not_found", message: "file not found" };
    }

    try {
      const fdStat = await handle.stat();
      if (!fdStat.isFile()) {
        await handle.close();
        return { ok: false, error: "not_found", message: "path is not a regular file" };
      }
      const boundOk = await this.verifyPathIdentity(realPath, fdStat);
      if (!boundOk) {
        await handle.close();
        return { ok: false, error: "path_denied", message: "path identity changed during open" };
      }
      const denied = await this.#deniedRoots(await this.canonicalHomeDir());
      if (await this.#isProtectedHardLink(fdStat, denied)) {
        await handle.close();
        return { ok: false, error: "path_denied", message: "access to this path is denied" };
      }
      return { ok: true, handle, stat: fdStat, realPath, writable };
    } catch (error) {
      await handle.close().catch(() => undefined);
      const code = errnoCode(error);
      return { ok: false, error: isAccessDeniedErrno(code) ? "path_denied" : "not_found", message: "unable to verify file" };
    }
  }

  /**
   * Opens a directory with `O_DIRECTORY | O_NOFOLLOW`, validates its open descriptor (`fstat`) against
   * `PathPolicy` and canonical path identity, and returns the bound `FileHandle`.
   */
  async openVerifiedDir(rawPath: string, options: { readonly forWrite?: boolean } = {}): Promise<VerifiedDirResult> {
    const resolved = await this.#resolveChecked(rawPath, options.forWrite === true);
    if (!resolved.ok) return resolved;
    return this.#openResolvedDir(resolved, (path, identity) => this.verifyPathIdentity(path, identity));
  }

  async #openResolvedDir(
    { realPath, writable }: { readonly realPath: string; readonly writable: boolean },
    verify: (path: string, identity: FileIdentity) => Promise<boolean>,
  ): Promise<VerifiedDirResult> {
    if (this.#onBeforeOpen) await this.#onBeforeOpen(realPath);

    let handle: FileHandle;
    try {
      handle = await openDirNoFollow(realPath);
    } catch (error) {
      const code = errnoCode(error);
      if (code === "ELOOP" || code === "EACCES" || code === "EPERM") {
        return { ok: false, error: "path_denied", message: "access to this path is denied" };
      }
      // On macOS, `O_DIRECTORY | O_NOFOLLOW` on a symlink returns ENOTDIR; detect symlink swaps explicitly.
      const ls = await lstat(realPath).catch(() => undefined);
      if (ls?.isSymbolicLink()) return { ok: false, error: "path_denied", message: "access to this path is denied" };
      return { ok: false, error: "not_found", message: "directory not found" };
    }

    try {
      const fdStat = await handle.stat();
      if (!fdStat.isDirectory()) {
        await handle.close();
        return { ok: false, error: "not_found", message: "path is not a directory" };
      }
      const boundOk = await verify(realPath, fdStat);
      if (!boundOk) {
        await handle.close();
        return { ok: false, error: "path_denied", message: "path identity changed during open" };
      }
      return { ok: true, handle, stat: fdStat, realPath, writable };
    } catch (error) {
      await handle.close().catch(() => undefined);
      const code = errnoCode(error);
      return { ok: false, error: isAccessDeniedErrno(code) ? "path_denied" : "not_found", message: "unable to verify directory" };
    }
  }

  /** Re-verifies that `realPath` still resolves to the exact `(dev, ino)` identity and remains outside denied roots. */
  async verifyPathIdentity(realPath: string, expected: FileIdentity): Promise<boolean> {
    const canonicalHome = await this.canonicalHomeDir();
    if (!(await matchesPathIdentity(realPath, expected, this.#platform))) return false;
    const denied = await this.#deniedRoots(canonicalHome);
    return !outsideHome(realPath) && !isDeniedCanonicalPath(realPath, denied);
  }
}

async function matchesPathIdentity(realPath: string, expected: FileIdentity, platform: NodeFsPlatform): Promise<boolean> {
  const currentReal = await realpath(realPath)
    .then((path) => normalizeFsPath(path, platform))
    .catch(() => undefined);
  const ls = await lstat(realPath).catch(() => undefined);
  return currentReal === realPath && ls !== undefined && !ls.isSymbolicLink() && sameFileIdentity(ls, expected);
}
