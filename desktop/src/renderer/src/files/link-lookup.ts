// Fallback suffix lookup for reply links written from below the session folder (design/files.md §6).
import { PAGE_LIMIT } from "../data/cove";
import { CoveError } from "../data/link";
import type { SessionFiles } from "../data/session-file";
import { type Disk, linkedFile, pickSuffixMatch, repoOf, search, suffixPath } from "../shared";
import type { FileOpenProblem } from "./panels";

export type ReadOutcome =
  | { kind: "ok"; path: string; result: Awaited<ReturnType<SessionFiles["read"]>> }
  | { kind: "problem"; problem: FileOpenProblem }
  | { kind: "error"; path: string; error: unknown }
  | null;

function resolveSuffixMatch(suffix: string, items: readonly { path: string; kind: string }[]): { path: string } | FileOpenProblem {
  const picked = pickSuffixMatch(suffix, items);
  if (picked.kind === "one") return { path: picked.path };
  return picked.kind === "several" ? "detail.fileAmbiguous" : "detail.fileNotFound";
}

async function lookupRemoteSuffix(ops: SessionFiles, suffix: string): Promise<{ path: string } | FileOpenProblem> {
  try {
    return resolveSuffixMatch(suffix, await ops.searchPaths(suffix, PAGE_LIMIT));
  } catch {
    return "detail.fileNotFound";
  }
}

/**
 * Reads `path` first; only when that read answers `not_found` and a reply `suffix` is present, looks it up
 * once via `fs/search` (limit `PAGE_LIMIT`) and reads the unique match if one exists.
 */
export async function readWithSuffix(ops: SessionFiles, path: string, suffix: string | undefined, current: () => boolean, progress: (percent: number) => boolean): Promise<ReadOutcome> {
  try {
    return { kind: "ok", path, result: await ops.read(path, undefined, progress) };
  } catch (error) {
    if (!current()) return null;
    if (!(suffix && error instanceof CoveError && error.name === "not_found")) return { kind: "error", path, error };
    const found = await lookupRemoteSuffix(ops, suffix);
    if (!current()) return null;
    if (typeof found === "string") return { kind: "problem", problem: found };
    try {
      return { kind: "ok", path: found.path, result: await ops.read(found.path, undefined, progress) };
    } catch (secondError) {
      return current() ? { kind: "error", path: found.path, error: secondError } : null;
    }
  }
}

export interface SampleLinkInput {
  disk: Disk;
  root: string;
  link: string;
  base: string | undefined;
  allowSuffix: boolean;
  open: (path: string, line: number, anchor?: string) => FileOpenProblem | null;
  onSearch: (query: string) => void;
}

/** Resolves and opens a link on the sample disk, falling back once to git suffix search on `not_found`. */
export function openSampleLink({ disk, root, link, base, allowSuffix, open, onSearch }: SampleLinkInput): FileOpenProblem | null {
  const target = linkedFile(link, root, disk.home, base);
  if (!target?.path) return "detail.fileUnavailable";
  const problem = open(target.path, target.line, target.anchor);
  if (problem !== "detail.fileNotFound") return problem;
  const suffix = allowSuffix ? suffixPath(link, base) : null;
  if (!suffix || !repoOf(disk, root)) return problem;
  onSearch(suffix);
  const found = resolveSuffixMatch(suffix, search(disk, root, suffix, PAGE_LIMIT));
  return typeof found === "string" ? found : open(found.path, target.line, target.anchor);
}
