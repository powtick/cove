// What a link names when no file is at its path: a folder, or, for a reply written from below the session folder, the
// one file whose path ends the same way (design/files.md §6).
import { PAGE_LIMIT } from "../data/cove";
import { CoveError } from "../data/link";
import type { SessionFiles } from "../data/session-file";
import { type Disk, type Entry, FILE_LIMITS, isFolderLink, linkedFile, list, mayBeFolder, parentOf, pickSuffixMatch, read, repoOf, search, suffixPath } from "../shared";
import { type FileOpenProblem, folderProblem } from "./panels";

/** A folder a link names, by the path its device lists it under (a link may go through a symbolic link), and what is in it. */
export interface LinkedFolder {
  kind: "folder";
  path: string;
  entries: Entry[];
}

/** The file a link names, read. */
export interface LinkedFile {
  kind: "ok";
  path: string;
  result: Awaited<ReturnType<SessionFiles["read"]>>;
}

/** What to try when a link's path isn't a file: `suffix`, a reply's relative path looked up by its ending; `orFolder`, the path as a folder. */
export interface Otherwise {
  suffix?: string | undefined;
  orFolder?: boolean;
}

export type ReadOutcome = LinkedFile | LinkedFolder | { kind: "problem"; problem: FileOpenProblem } | { kind: "error"; path: string; error: unknown } | null;

function resolveSuffixMatch(suffix: string, items: readonly { path: string; kind: string }[], platform?: string): { path: string } | FileOpenProblem {
  const picked = pickSuffixMatch(suffix, items, platform);
  if (picked.kind === "one") return { path: picked.path };
  return picked.kind === "several" ? "detail.fileAmbiguous" : "detail.fileNotFound";
}

async function lookupRemoteSuffix(ops: SessionFiles, suffix: string): Promise<{ path: string } | FileOpenProblem> {
  try {
    return resolveSuffixMatch(suffix, await ops.searchPaths(suffix, PAGE_LIMIT), ops.platform);
  } catch {
    return "detail.fileNotFound";
  }
}

/** Lists the folder a link names. */
export async function linkedFolder(ops: SessionFiles, path: string): Promise<LinkedFolder> {
  const entries = await ops.list(path);
  const first = entries[0];
  return { kind: "folder", path: (first && parentOf(first.path, ops.platform)) ?? path, entries };
}

/** `path` as a folder, null when there is none either. */
async function folderInstead(ops: SessionFiles, path: string): Promise<LinkedFolder | { kind: "problem"; problem: FileOpenProblem } | null> {
  try {
    return await linkedFolder(ops, path);
  } catch (error) {
    const name = error instanceof CoveError ? error.name : undefined;
    return name === "not_found" ? null : { kind: "problem", problem: folderProblem(name) };
  }
}

/** The one file whose path ends in a reply's `suffix`, read. */
async function suffixInstead(ops: SessionFiles, suffix: string, current: () => boolean, progress: (percent: number) => boolean): Promise<ReadOutcome> {
  const found = await lookupRemoteSuffix(ops, suffix);
  if (!current()) return null;
  if (typeof found === "string") return { kind: "problem", problem: found };
  try {
    return { kind: "ok", path: found.path, result: await ops.read(found.path, undefined, progress) };
  } catch (error) {
    return { kind: "error", path: found.path, error };
  }
}

/**
 * Reads `path` first; only when that read answers `not_found`, tries it once as a folder (`orFolder`), then looks a
 * reply's `suffix` up once via `fs/search` (limit `PAGE_LIMIT`) and reads the unique match if one exists. Null once
 * the reader has moved on (`current`).
 */
export async function readLinked(ops: SessionFiles, path: string, { suffix, orFolder }: Otherwise, current: () => boolean, progress: (percent: number) => boolean): Promise<ReadOutcome> {
  try {
    return { kind: "ok", path, result: await ops.read(path, undefined, progress) };
  } catch (error) {
    if (!(error instanceof CoveError && error.name === "not_found")) return { kind: "error", path, error };
    const folder = orFolder && current() ? await folderInstead(ops, path) : null;
    if (folder) return folder;
    if (!current()) return null;
    return suffix ? await suffixInstead(ops, suffix, current, progress) : { kind: "error", path, error };
  }
}

export interface SampleLinkInput {
  disk: Disk;
  root: string;
  link: string;
  base: string | undefined;
  /** Written in a reply or a document; false for a tool row's path, which only ever is that file. */
  prose: boolean;
  open: (path: string, line: number, anchor?: string) => FileOpenProblem | null;
  openFolder: (path: string) => FileOpenProblem | null;
  onSearch: (query: string) => void;
}

/** Resolves and opens a link on the sample disk; on `not_found` tries it once as a folder, then by its ending. */
export function openSampleLink({ disk, root, link, base, prose, open, openFolder, onSearch }: SampleLinkInput): FileOpenProblem | null {
  const target = linkedFile(link, root, disk.home, base, disk.platform);
  if (!target?.path) return prose && isFolderLink(link, disk.platform) ? "detail.folderUnavailable" : "detail.fileUnavailable";
  if (prose && target.folder) return openFolder(target.path);
  const problem = open(target.path, target.line, target.anchor);
  if (problem !== "detail.fileNotFound") return problem;
  if (prose && mayBeFolder(target.path, disk.platform) && !("error" in list(disk, target.path))) return openFolder(target.path);
  const suffix = prose ? suffixPath(link, base, disk.platform) : null;
  if (!suffix || !repoOf(disk, root)) return problem;
  onSearch(suffix);
  const found = resolveSuffixMatch(suffix, search(disk, root, suffix, PAGE_LIMIT), disk.platform);
  return typeof found === "string" ? found : open(found.path, target.line, target.anchor);
}

/** Reads a document resource (CSS text or image data URL) from a live device within `FILE_LIMITS`. */
export async function readRemoteResource(ops: SessionFiles, path: string, as: "text" | "picture", toDataUrl: (blob: Blob) => Promise<string | null>): Promise<string | null> {
  try {
    const got = await ops.read(path, undefined, undefined, FILE_LIMITS.resourceBytes);
    if (as === "text") return got.binary || got.page?.next ? null : (got.page?.text ?? null);
    const blob = got.binary && "blob" in got.binary ? got.binary.blob : undefined;
    if (!blob?.type.startsWith("image/") || blob.size > FILE_LIMITS.resourceBytes) return null;
    return await toDataUrl(blob);
  } catch {
    return null;
  }
}

/** Reads a document resource from a sample disk. */
export function readSampleResource(disk: Disk, path: string, as: "text" | "picture"): string | null {
  const got = read(disk, path);
  if ("error" in got) return null;
  if (as === "text") return got.binary ? null : (got.text ?? []).join("\n");
  return got.binary?.mime.startsWith("image/") && got.binary.src ? got.binary.src : null;
}
