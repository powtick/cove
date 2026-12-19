// Git marks attached to one directory listing: changed folders and deleted files no longer on disk.
import { basenameFor, dirnameFor, isPathWithinFor, samePathFor } from "../../shared/path-forms.js";
import type { RepoGitStatusSnapshot } from "./git.js";
import type { GitMark } from "./git-diff-parse.js";

export interface ListedItem {
  readonly name: string;
  readonly path: string;
  readonly kind: "file" | "dir" | "link";
  readonly size?: number;
  readonly mtime: string;
  readonly git?: GitMark;
  readonly has_changes?: boolean;
}

export function dirHasGitChanges(platform: string, dirPath: string, gitStatus: RepoGitStatusSnapshot | undefined): boolean {
  if (!gitStatus) return false;
  for (const item of gitStatus.items) {
    if (!samePathFor(platform, item.path, dirPath) && isPathWithinFor(platform, item.path, dirPath)) return true;
  }
  return false;
}

export function appendDeletedGitEntries(input: {
  readonly platform: string;
  readonly realDir: string;
  readonly existingNames: ReadonlySet<string>;
  readonly gitStatus: RepoGitStatusSnapshot | undefined;
  readonly fallbackMtime: string;
  readonly out: ListedItem[];
}): void {
  const { platform, realDir, existingNames, gitStatus, fallbackMtime, out } = input;
  if (!gitStatus) return;
  for (const item of gitStatus.items) {
    if (item.status !== "D") continue;
    if (!samePathFor(platform, dirnameFor(platform, item.path), realDir)) continue;
    const name = basenameFor(platform, item.path);
    if (existingNames.has(name)) continue;
    out.push({ name, path: item.path, kind: "file", mtime: fallbackMtime, git: "D" });
  }
}
