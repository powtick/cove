// M7 directory browser (`fs/browse`): lists subdirectories starting at the user's home directory,
// marking git repositories (`is_repo`) and binding `PathPolicy` verification to open directory FDs.
import type { Dirent } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { JsonValue } from "@agent-bridge/protocol";

import { OPS } from "../../ops/index.js";
import type { Scheduler } from "../../platform/clock.js";
import { errnoCode, isAccessDeniedErrno } from "../../platform/safe-fs.js";
import { windowsDrives } from "../../platform/windows-drives.js";
import { PAGE_DEFAULT_LIMIT } from "../../shared/constants.js";
import type { OpCallOutcome } from "../hub-link/control.js";
import type { PathPolicy } from "./policy.js";
import { paginateSortedItems } from "./policy-rules.js";

export interface FsBrowseOptions {
  readonly policy: PathPolicy;
  readonly scheduler?: Scheduler;
}

type BrowseRules = Awaited<ReturnType<PathPolicy["browseRules"]>>;

async function browseDrives(rules: BrowseRules, scheduler?: Scheduler) {
  const roots = await windowsDrives(async (root) => {
    // A denied drive letter may resolve to a different path. Check the letter before following it.
    if (rules.hides(root)) return;
    const drive = await rules.openChild(root);
    if (!drive.ok) return;
    try {
      return drive.realPath;
    } finally {
      await drive.handle.close().catch(() => undefined);
    }
  }, scheduler);
  return roots.map(({ path, realPath }) => (path === realPath ? { path } : { path, real_path: realPath }));
}

async function hasGitMarkerInVerifiedDir(dirPath: string, parentDevice: number, rules: BrowseRules): Promise<boolean> {
  if (!rules.probeRepo(dirPath)) return false;
  // A mount point may be listable even while accessing any directory beneath it stalls.
  // A Git badge is not a reason to enter a mounted filesystem the user has not opened.
  const entry = await lstat(dirPath).catch(() => undefined);
  if (entry?.dev !== parentDevice) return false;
  const opened = await rules.openChild(dirPath);
  if (!opened.ok) return false;
  try {
    if (opened.stat.dev !== parentDevice || !rules.probeRepo(opened.realPath)) return false;
    const info = await stat(join(opened.realPath, ".git")).catch(() => undefined);
    if (info === undefined) return false;
    return await rules.verifyIdentity(opened.realPath, opened.stat);
  } finally {
    await opened.handle.close().catch(() => undefined);
  }
}

interface BrowseDir {
  name: string;
  real_path?: string;
}

async function collectVisibleSubdirs(
  realDir: string,
  rules: BrowseRules,
  after: string | undefined,
  limit: number,
): Promise<{ readonly ok: true; readonly dirs: BrowseDir[] } | { readonly ok: false; readonly error: "path_denied" | "not_found"; readonly message: string }> {
  let dirents: Dirent[];
  try {
    dirents = await readdir(realDir, { withFileTypes: true });
  } catch (err) {
    return { ok: false, error: isAccessDeniedErrno(errnoCode(err)) ? "path_denied" : "not_found", message: "directory cannot be listed" };
  }
  const dirs: BrowseDir[] = [];
  // The cursor is the last visible name. Only one more visible directory is needed to decide next.
  const candidates = dirents.filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && (after === undefined || entry.name > after));
  candidates.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of candidates) {
    const fullPath = join(realDir, entry.name);
    if (rules.hides(fullPath)) continue;
    if (entry.isDirectory()) dirs.push({ name: entry.name });
    if (entry.isSymbolicLink()) {
      const target = await rules.resolveChild(fullPath);
      if (target.ok && (await stat(target.realPath).catch(() => undefined))?.isDirectory()) {
        dirs.push({ name: entry.name, real_path: target.realPath });
      }
    }
    if (dirs.length > limit) break;
  }
  return { ok: true, dirs };
}

export async function handleFsBrowse(rawParams: JsonValue, options: FsBrowseOptions): Promise<OpCallOutcome> {
  const parsed = OPS["fs/browse"].params.safeParse(rawParams);
  if (!parsed.success) {
    return { ok: false, error: { name: "invalid_params", retryable: false, message: parsed.error.message } };
  }

  const requestedPath = parsed.data.path && parsed.data.path.length > 0 ? parsed.data.path : await options.policy.canonicalHomeDir();
  const opened = await options.policy.openVerifiedDir(requestedPath);
  if (!opened.ok) {
    return { ok: false, error: { name: opened.error, retryable: false, message: opened.message } };
  }

  try {
    const rules = await options.policy.browseRules(opened.realPath, opened.stat);
    const changed = { ok: false, error: { name: "path_denied", retryable: false, message: "directory or protected roots changed during browse" } } as const;
    const limit = parsed.data.limit ?? PAGE_DEFAULT_LIMIT;
    const subdirs = await collectVisibleSubdirs(opened.realPath, rules, parsed.data.after, limit);
    if (!subdirs.ok) {
      return { ok: false, error: { name: subdirs.error, retryable: false, message: subdirs.message } };
    }
    if (!(await rules.stillCurrent())) return changed;

    const page = paginateSortedItems(subdirs.dirs, (dir) => dir.name, { limit });
    const items = await Promise.all(
      page.items.map(async (dir) => {
        const path = join(opened.realPath, dir.name);
        return { ...dir, is_repo: await hasGitMarkerInVerifiedDir(path, opened.stat.dev, rules) };
      }),
    );
    const drives = rules.platform === "windows" && !parsed.data.path && parsed.data.after === undefined ? await browseDrives(rules, options.scheduler) : undefined;

    if (!(await rules.stillCurrent())) return changed;

    return {
      ok: true,
      result: {
        path: opened.realPath,
        items,
        ...(drives === undefined ? {} : { drives }),
        ...(page.next === undefined ? {} : { next: page.next }),
      },
    };
  } finally {
    await opened.handle.close().catch(() => undefined);
  }
}
